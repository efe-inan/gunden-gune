/**
 * storage.js
 * "Günden Güne" Veri & Depolama Servis Katmanı
 */

import tasksData from '../data/tasks.json' with { type: 'json' };
import { computeStageBounds, buildTaskSequence } from './planEngine.js';

const VALID_AREA_IDS = [
  'finans',
  'odak',
  'wellness',
  'iliskiler',
  'mukemmeliyetcilik',
  'disiplin',
  'ozguven',
  'uyku',
];
const VALID_DAILY_TIMES = [5, 10, 15, 20];
const VALID_TIME_OF_DAY = ['sabah', 'ogle', 'aksam', 'fark_etmez'];
const VALID_THEMES = ['system', 'light', 'dark'];
const VALID_FEEDBACK = ['cok_kolay', 'tam_kivaminda', 'zorlandim'];
const VALID_DAY_STATUS = ['completed', 'postponed'];
const STORAGE_KEY = 'gunden_gune_app_state_v1';

/**
 * Yerel saat dilimine göre YYYY-MM-DD takvim anahtarı üretir (gece yarısı UTC kaymasını önler).
 */
export function getLocalDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * İki tarih arasındaki yerel takvim günü farkını (yaz/kış saati geçişlerinden bağımsız) hesaplar.
 */
export function getCalendarDayDiff(fromDate, toDate) {
  const from = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const to = toDate instanceof Date ? toDate : new Date(toDate);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return 0;
  }
  const fromUtcMidnight = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const toUtcMidnight = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.max(0, Math.round((toUtcMidnight - fromUtcMidnight) / 86400000));
}

const DEFAULT_STATE = {
  auth: {
    isAuthenticated: false,
    user: null,
    ownerUserId: null,
  },
  profile: {
    name: '',
    selectedAreaId: 'finans',
    dailyTimePreference: 10, // 5, 10, 15, 20 dk
    timeOfDayPreference: 'sabah',
    readinessScore: 3,
    answers: {},
    onboardingCompleted: false,
    startedAt: null,
  },
  journey: {
    currentDay: 1, // 1 - 30
    stage: 'tohum', // tohum (1-7), filiz (8-15), govde (16-23), yaprak (24-30)
    adaptiveDifficultyModifier: 0, // -1, 0, +1
    completedDays: [], // [1, 2, ...]
    dayStatusMap: {}, // { "1": { status: 'completed'|'postponed', completedAt: '...', feedback: '...', note: '...' } }
    consecutiveFeedback: {
      type: null, // 'cok_kolay' | 'zorlandim' | 'tam_kivaminda'
      count: 0
    },
    reflectionNotes: [], // [ { day: 1, text: '...', date: '...' } ]
    badges: ['ilk_adim'],
    lastActionDate: null, // ISO string
    todayActionTaken: false, // O gün işlem yapıldı mı (aynı gün 2. görev engeli)
    todayActionDate: null, // YYYY-MM-DD
    taskOrder: null, // Kişiselleştirilmiş 30 günlük görev ID dizisi
    inactivityDismissedDate: null, // 3+ gün ara karşılama kutusunun o gün için kapatıldığı tarih
  },
  archivedJourneys: [], // Geçmiş tamamlanan veya arşivlenen yolculuklar
  settings: {
    reducedMotion: false,
    theme: 'system', // 'system' | 'light' | 'dark'
  }
};

class StorageService {
  constructor() {
    if (typeof window !== 'undefined' && window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (this.getThemePreference() === 'system') {
          this.applyTheme('system', true);
          window.dispatchEvent(new CustomEvent('themechange', {
            detail: { theme: 'system', resolved: this.getResolvedTheme() }
          }));
        }
      });
    }
  }
  getState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return this.initDefaultState();
      }
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_STATE,
        ...parsed,
        profile: { ...DEFAULT_STATE.profile, ...(parsed.profile || {}) },
        journey: { ...DEFAULT_STATE.journey, ...(parsed.journey || {}) },
        settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
        auth: { ...DEFAULT_STATE.auth, ...(parsed.auth || {}) }
      };
    } catch (err) {
      console.warn('[StorageService] Veri okunamadı:', err);
      return this.initDefaultState();
    }
  }

  saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (err) {
      console.error('[StorageService] Veri kaydedilemedi:', err);
      return false;
    }
  }

  updateState(updater) {
    const currentState = this.getState();
    const updated = typeof updater === 'function' ? updater(currentState) : { ...currentState, ...updater };
    this.saveState(updated);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('appstateupdated', { detail: { state: updated } }));
    }
    return updated;
  }

  initDefaultState() {
    this.saveState(DEFAULT_STATE);
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }

  resetAll() {
    localStorage.removeItem(STORAGE_KEY);
    return this.initDefaultState();
  }

  exportDataJSON() {
    return JSON.stringify(this.getState(), null, 2);
  }

  /**
   * Dışa aktarılmış JSON yedeğini doğrular, güvenli sınırlar içinde birleştirir ve geri yükler (PROJE.md 4.5)
   */
  importDataJSON(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim()) {
      return { ok: false, error: 'Geçerli bir JSON yedek dosyası seçilmedi.' };
    }
    if (rawJson.length > 512 * 1024) {
      return { ok: false, error: 'Yedek dosyası boyut sınırı (512 KB) aşıldı.' };
    }

    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ok: false, error: 'Dosya okunamadı. Lütfen geçerli bir Günden Güne JSON yedeği seç.' };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Yedek dosyasının veri yapısı tanınmadı.' };
    }

    if (!parsed.profile || typeof parsed.profile !== 'object' || !parsed.journey || typeof parsed.journey !== 'object') {
      return { ok: false, error: 'Yedek dosyasında profil veya yolculuk bilgileri eksik.' };
    }

    const areaId = parsed.profile.selectedAreaId;
    if (!VALID_AREA_IDS.includes(areaId)) {
      return { ok: false, error: 'Yedek dosyasındaki gelişim alanı geçersiz.' };
    }

    const currentDay = Number(parsed.journey.currentDay);
    if (!Number.isInteger(currentDay) || currentDay < 1 || currentDay > 30) {
      return { ok: false, error: 'Yedek dosyasındaki gün bilgisi (1–30) geçersiz.' };
    }

    const rawCompleted = parsed.journey.completedDays ?? [];
    if (!Array.isArray(rawCompleted) || !rawCompleted.every(d => Number.isInteger(d) && d >= 1 && d <= 30)) {
      return { ok: false, error: 'Tamamlanan günler listesi bozuk görünüyor.' };
    }

    const safeName = typeof parsed.profile.name === 'string' ? parsed.profile.name.trim().slice(0, 40) : '';
    const dailyTime = VALID_DAILY_TIMES.includes(Number(parsed.profile.dailyTimePreference))
      ? Number(parsed.profile.dailyTimePreference)
      : 10;
    const timeOfDay = VALID_TIME_OF_DAY.includes(parsed.profile.timeOfDayPreference)
      ? parsed.profile.timeOfDayPreference
      : 'sabah';
    const rawReadiness = Number(parsed.profile.readinessScore);
    const readiness = Number.isFinite(rawReadiness) ? Math.max(1, Math.min(5, Math.round(rawReadiness))) : 3;
    const theme = VALID_THEMES.includes(parsed.settings?.theme) ? parsed.settings.theme : 'system';

    const clampDate = (val) => (typeof val === 'string' && val.trim() ? val.trim().slice(0, 40) : null);

    const rawNotes = Array.isArray(parsed.journey.reflectionNotes) ? parsed.journey.reflectionNotes : [];
    const safeNotes = rawNotes
      .filter(n => n && Number.isInteger(n.day) && n.day >= 1 && n.day <= 30 && typeof n.text === 'string')
      .slice(0, 30)
      .map(n => ({
        day: n.day,
        text: n.text.trim().slice(0, 280),
        date: clampDate(n.date) || new Date().toISOString(),
      }));

    const safeAnswers = {};
    if (parsed.profile.answers && typeof parsed.profile.answers === 'object' && !Array.isArray(parsed.profile.answers)) {
      for (const [qKey, qVal] of Object.entries(parsed.profile.answers)) {
        if (qKey === '__proto__' || qKey === 'constructor' || qKey === 'prototype') continue;
        if (!/^[a-z0-9_]{1,40}$/.test(qKey)) continue;
        if (typeof qVal !== 'string' || qVal.length > 64) continue;
        safeAnswers[qKey] = qVal;
      }
    }

    const taskOrder =
      Array.isArray(parsed.journey.taskOrder) &&
      parsed.journey.taskOrder.length === 30 &&
      parsed.journey.taskOrder.every(id => typeof id === 'string' && id.startsWith(`${areaId}-`))
        ? parsed.journey.taskOrder
        : buildTaskSequence(tasksData.gorevler, { areaId, answers: safeAnswers, readinessScore: readiness });

    const safeDayStatusMap = {};
    const rawStatusMap =
      parsed.journey.dayStatusMap && typeof parsed.journey.dayStatusMap === 'object' && !Array.isArray(parsed.journey.dayStatusMap)
        ? parsed.journey.dayStatusMap
        : {};
    for (const [k, entry] of Object.entries(rawStatusMap)) {
      const dayNum = Number(k);
      if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 30 || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
        continue;
      }
      safeDayStatusMap[String(dayNum)] = {
        status: VALID_DAY_STATUS.includes(entry.status) ? entry.status : 'completed',
        completedAt: clampDate(entry.completedAt),
        postponedAt: clampDate(entry.postponedAt),
        wasPostponed: Boolean(entry.wasPostponed || entry.postponedAt),
        feedback: VALID_FEEDBACK.includes(entry.feedback) ? entry.feedback : null,
        note: typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim().slice(0, 280) : null,
      };
    }

    const rawConsecutive = parsed.journey.consecutiveFeedback;
    const safeConsecutive =
      rawConsecutive && typeof rawConsecutive === 'object' && !Array.isArray(rawConsecutive)
        ? {
            type: VALID_FEEDBACK.includes(rawConsecutive.type) ? rawConsecutive.type : null,
            count: Math.max(0, Math.min(2, Number(rawConsecutive.count) || 0)),
          }
        : { type: null, count: 0 };

    const safeArchived = (Array.isArray(parsed.archivedJourneys) ? parsed.archivedJourneys : [])
      .filter(item => item && typeof item === 'object' && !Array.isArray(item) && VALID_AREA_IDS.includes(item.areaId))
      .slice(0, 50)
      .map(item => ({
        areaId: item.areaId,
        completedDaysCount: Math.max(0, Math.min(30, Number(item.completedDaysCount) || 0)),
        completedDays: Array.isArray(item.completedDays)
          ? [...new Set(item.completedDays.filter(d => Number.isInteger(d) && d >= 1 && d <= 30))].sort((a, b) => a - b)
          : [],
        reflectionNotes: (Array.isArray(item.reflectionNotes) ? item.reflectionNotes : [])
          .filter(n => n && Number.isInteger(n.day) && n.day >= 1 && n.day <= 30 && typeof n.text === 'string')
          .slice(0, 30)
          .map(n => ({
            day: n.day,
            text: n.text.trim().slice(0, 280),
            date: clampDate(n.date) || new Date().toISOString(),
          })),
        archivedAt: clampDate(item.archivedAt),
        completedAt: clampDate(item.completedAt),
        isCompleted30: Boolean(item.isCompleted30),
      }));

    const currentAuth = this.getState()?.auth || DEFAULT_STATE.auth;
    const rawModifier = Number(parsed.journey.adaptiveDifficultyModifier);
    const safeModifier = Number.isFinite(rawModifier) ? Math.max(-1, Math.min(1, Math.round(rawModifier))) : 0;
    const nextState = {
      auth: { ...currentAuth },
      profile: {
        ...DEFAULT_STATE.profile,
        name: safeName,
        selectedAreaId: areaId,
        dailyTimePreference: dailyTime,
        timeOfDayPreference: timeOfDay,
        readinessScore: readiness,
        answers: safeAnswers,
        onboardingCompleted: Boolean(parsed.profile.onboardingCompleted),
        startedAt: clampDate(parsed.profile.startedAt),
      },
      journey: {
        ...DEFAULT_STATE.journey,
        currentDay,
        adaptiveDifficultyModifier: safeModifier,
        completedDays: [...new Set(rawCompleted)].sort((a, b) => a - b),
        dayStatusMap: safeDayStatusMap,
        consecutiveFeedback: safeConsecutive,
        reflectionNotes: safeNotes,
        lastActionDate: clampDate(parsed.journey.lastActionDate),
        todayActionTaken: Boolean(parsed.journey.todayActionTaken),
        todayActionDate: clampDate(parsed.journey.todayActionDate),
        taskOrder,
        inactivityDismissedDate: clampDate(parsed.journey.inactivityDismissedDate),
      },
      archivedJourneys: safeArchived,
      settings: {
        ...DEFAULT_STATE.settings,
        reducedMotion: Boolean(parsed.settings?.reducedMotion),
        theme,
      },
    };

    nextState.journey.stage = this.getStageInfo(currentDay, nextState).key;
    const saved = this.saveState(nextState);
    if (!saved) {
      return { ok: false, error: 'Tarayıcı depolama alanı dolu olduğu için yedek kaydedilemedi.' };
    }
    this.applyTheme(theme, false);

    return { ok: true, state: nextState };
  }

  // --- Yardımcı Mantık Fonksiyonları (PROJE.md 4.3 & 5-6) ---

  /**
   * Günün saatine göre nazik selamlama
   */
  getGreeting() {
    const state = this.getState();
    const trimmed = state.profile.name ? state.profile.name.trim() : '';
    const suffix = trimmed ? `, ${trimmed}` : '';
    const hour = new Date().getHours();

    if (hour >= 5 && hour < 12) {
      return `Günaydın${suffix}`;
    } else if (hour >= 12 && hour < 18) {
      return `İyi günler${suffix}`;
    } else {
      return `İyi akşamlar${suffix}`;
    }
  }

  /**
   * Günün aşamasını hesaplar (hazırlık ve zorluk durumuna duyarlı sınırlar ile)
   */
  getStageInfo(day, stateOverride = null) {
    const activeState = stateOverride || this.getState();
    const bounds = computeStageBounds(activeState?.profile, activeState?.journey);
    const isLightDay = day === 7 || day === 14 || day === 21;

    if (day <= bounds.tohumEnd) {
      return {
        key: 'tohum',
        title: 'Tohum',
        desc: 'Farkındalık ve çok küçük başlangıç adımları (1–3 dk)',
        isLightDay,
        bounds
      };
    } else if (day <= bounds.filizEnd) {
      return {
        key: 'filiz',
        title: 'Filiz',
        desc: 'Küçük tekrarlayan davranışlar ve alan düzeni (5–7 dk)',
        isLightDay,
        bounds
      };
    } else if (day <= bounds.govdeEnd) {
      return {
        key: 'govde',
        title: 'Gövde',
        desc: 'Gerçek hayatta uygulama ve hafif direnç eşiği (7–12 dk)',
        isLightDay,
        bounds
      };
    } else {
      return {
        key: 'yaprak',
        title: 'Yaprak',
        desc: 'Kalıcı entegrasyon ve bağımsız uygulama (10–15 dk)',
        isLightDay,
        bounds
      };
    }
  }

  /**
   * 3 veya daha fazla gün ara verilip verilmediğini kontrol eder
   */
  checkInactivity(now = new Date()) {
    const state = this.getState();
    if (!state.journey.lastActionDate) return { hasInactivity: false, daysInactive: 0 };

    const refNow = now instanceof Date ? now : new Date(now);
    const last = new Date(state.journey.lastActionDate);
    if (Number.isNaN(last.getTime()) || Number.isNaN(refNow.getTime())) {
      return { hasInactivity: false, daysInactive: 0 };
    }

    if (state.journey.inactivityDismissedDate === getLocalDateKey(refNow)) {
      return { hasInactivity: false, daysInactive: 0 };
    }

    const diffDays = getCalendarDayDiff(last, refNow);

    return {
      hasInactivity: diffDays >= 3,
      daysInactive: diffDays
    };
  }

  /**
   * 3+ gün ara sonrası bir önceki görevi tekrar etmek için sayacı bir adım geri çeker (PROJE.md Bölüm 6)
   */
  repeatPreviousDay(now = new Date()) {
    const todayStr = getLocalDateKey(now);
    return this.updateState(state => {
      const prevDay = Math.max(1, (state.journey.currentDay || 1) - 1);
      const stageInfo = this.getStageInfo(prevDay, state);
      return {
        ...state,
        journey: {
          ...state.journey,
          currentDay: prevDay,
          stage: stageInfo.key,
          todayActionTaken: false,
          todayActionDate: null,
          inactivityDismissedDate: todayStr
        }
      };
    });
  }

  /**
   * 3+ gün ara sonrası zorluk eşiğini bir kademe yumuşatır (PROJE.md Bölüm 6)
   */
  easeDifficulty(now = new Date()) {
    const todayStr = getLocalDateKey(now);
    return this.updateState(state => {
      const nextJourney = {
        ...state.journey,
        adaptiveDifficultyModifier: -1,
        inactivityDismissedDate: todayStr
      };
      const stageInfo = this.getStageInfo(state.journey.currentDay || 1, {
        ...state,
        journey: nextJourney
      });
      return {
        ...state,
        journey: {
          ...nextJourney,
          stage: stageInfo.key
        }
      };
    });
  }

  /**
   * Yeni bir yerel takvim gününe girildiğinde günlük görev sayacını senkronize eder.
   * Tamamlanan günlerde bir sonraki güne geçer; ertelenen günlerde aynı günde kalır.
   */
  syncDailyRollover(now = new Date()) {
    const todayStr = getLocalDateKey(now);
    const state = this.getState();

    if (!state.journey.todayActionTaken || !state.journey.todayActionDate) {
      return state;
    }

    if (state.journey.todayActionDate === todayStr) {
      return state;
    }

    return this.updateState(current => {
      const currentDay = current.journey.currentDay || 1;
      const statusEntry = current.journey.dayStatusMap?.[currentDay];
      const wasPostponed = statusEntry?.status === 'postponed';
      const wasCompleted =
        !wasPostponed &&
        (statusEntry?.status === 'completed' ||
          (current.journey.completedDays || []).includes(currentDay));

      const nextDay = wasCompleted && currentDay < 30 ? currentDay + 1 : currentDay;
      const stageInfo = this.getStageInfo(nextDay, current);

      return {
        ...current,
        journey: {
          ...current.journey,
          currentDay: nextDay,
          stage: stageInfo.key,
          todayActionTaken: false,
          todayActionDate: null
        }
      };
    });
  }

  /**
   * Bugün bir işlem yapılıp yapılmadığını kontrol eder
   */
  isTodayActionCompleted(now = new Date()) {
    const state = this.getState();
    const todayStr = getLocalDateKey(now);
    return state.journey.todayActionDate === todayStr && Boolean(state.journey.todayActionTaken);
  }

  /**
   * Görevi tamamla
   */
  completeTask({ feedback = null, reflectionNote = '' } = {}, now = new Date()) {
    const refNow = now instanceof Date ? now : new Date(now);
    const todayStr = getLocalDateKey(refNow);
    const nowIso = refNow.toISOString();

    return this.updateState(state => {
      const currentDay = state.journey.currentDay;
      const completedDays = [...state.journey.completedDays];
      if (!completedDays.includes(currentDay)) {
        completedDays.push(currentDay);
      }

      // Uyarlanabilir zorluk hesabı (PROJE.md Bölüm 6 — aynı gün mükerrer tıklamalarda idempotent)
      const prevStatus = state.journey.dayStatusMap[currentDay] || {};
      const currentModifier = state.journey.adaptiveDifficultyModifier || 0;
      const currentConsecutive = { ...(state.journey.consecutiveFeedback || { type: null, count: 0 }) };
      const preFeedbackBase =
        prevStatus.feedbackDate === todayStr && prevStatus.preFeedbackBase
          ? prevStatus.preFeedbackBase
          : { modifier: currentModifier, consecutive: currentConsecutive };

      let modifier = currentModifier;
      let consecutive = currentConsecutive;

      if (feedback !== null) {
        modifier = preFeedbackBase.modifier;
        consecutive = { ...preFeedbackBase.consecutive };

        if (feedback === 'cok_kolay') {
          if (consecutive.type === 'cok_kolay') {
            consecutive.count += 1;
            if (consecutive.count >= 2) {
              modifier = Math.min(modifier + 1, 1);
              consecutive = { type: null, count: 0 };
            }
          } else {
            consecutive = { type: 'cok_kolay', count: 1 };
          }
        } else if (feedback === 'zorlandim') {
          if (consecutive.type === 'zorlandim') {
            consecutive.count += 1;
            if (consecutive.count >= 2) {
              modifier = Math.max(modifier - 1, -1);
              consecutive = { type: null, count: 0 };
            }
          } else {
            consecutive = { type: 'zorlandim', count: 1 };
          }
        } else if (feedback === 'tam_kivaminda') {
          consecutive = { type: 'tam_kivaminda', count: 0 };
        }
      }

      // Yansıma notu (aynı gün için güncelle veya yeni ekle)
      const notes = [...state.journey.reflectionNotes];
      if (reflectionNote && reflectionNote.trim()) {
        const noteIdx = notes.findIndex(n => n.day === currentDay);
        if (noteIdx >= 0) {
          notes[noteIdx] = {
            day: currentDay,
            text: reflectionNote.trim(),
            date: nowIso
          };
        } else {
          notes.push({
            day: currentDay,
            text: reflectionNote.trim(),
            date: nowIso
          });
        }
      }

      const dayStatusMap = {
        ...state.journey.dayStatusMap,
        [currentDay]: {
          status: 'completed',
          completedAt: prevStatus.completedAt || nowIso,
          wasPostponed: Boolean(prevStatus.postponedAt || prevStatus.wasPostponed),
          feedback: feedback !== null ? feedback : (prevStatus.feedback || null),
          feedbackDate: feedback !== null ? todayStr : (prevStatus.feedbackDate || null),
          preFeedbackBase: feedback !== null ? preFeedbackBase : (prevStatus.preFeedbackBase || null),
          note: reflectionNote ? reflectionNote.trim() : (prevStatus.note || null)
        }
      };

      return {
        ...state,
        journey: {
          ...state.journey,
          completedDays,
          dayStatusMap,
          adaptiveDifficultyModifier: modifier,
          consecutiveFeedback: consecutive,
          reflectionNotes: notes,
          lastActionDate: nowIso,
          todayActionTaken: true,
          todayActionDate: todayStr
        }
      };
    });
  }

  /**
   * "Bugün olmadı" butonu: erteleme (suçluluksuz)
   */
  postponeTask(now = new Date()) {
    const refNow = now instanceof Date ? now : new Date(now);
    const todayStr = getLocalDateKey(refNow);
    const nowIso = refNow.toISOString();

    return this.updateState(state => {
      const currentDay = state.journey.currentDay;
      const dayStatusMap = {
        ...state.journey.dayStatusMap,
        [currentDay]: {
          status: 'postponed',
          postponedAt: nowIso
        }
      };

      return {
        ...state,
        journey: {
          ...state.journey,
          dayStatusMap,
          lastActionDate: nowIso,
          todayActionTaken: true,
          todayActionDate: todayStr
        }
      };
    });
  }

  /**
   * Aktif günün durumunu (completed / postponed) değiştirmeden yansıma notunu kaydeder.
   */
  saveReflectionNote(reflectionNote = '', now = new Date()) {
    const refNow = now instanceof Date ? now : new Date(now);
    const nowIso = refNow.toISOString();
    const trimmed = typeof reflectionNote === 'string' ? reflectionNote.trim().slice(0, 280) : '';

    return this.updateState(state => {
      const currentDay = state.journey.currentDay;
      const notes = [...state.journey.reflectionNotes];
      const noteIdx = notes.findIndex(n => n.day === currentDay);

      if (trimmed) {
        const entry = { day: currentDay, text: trimmed, date: nowIso };
        if (noteIdx >= 0) {
          notes[noteIdx] = entry;
        } else {
          notes.push(entry);
        }
      } else if (noteIdx >= 0) {
        notes.splice(noteIdx, 1);
      }

      const prevStatus = state.journey.dayStatusMap[currentDay] || {};
      const dayStatusMap = {
        ...state.journey.dayStatusMap,
        [currentDay]: {
          ...prevStatus,
          note: trimmed || null,
        }
      };

      return {
        ...state,
        journey: {
          ...state.journey,
          reflectionNotes: notes,
          dayStatusMap,
        }
      };
    });
  }

  /**
   * Bir sonraki güne manuel geçiş (test veya ertesi gün simülasyonu için)
   */
  advanceToNextDay() {
    return this.updateState(state => {
      const nextDay = Math.min(state.journey.currentDay + 1, 30);
      const stageInfo = this.getStageInfo(nextDay);
      return {
        ...state,
        journey: {
          ...state.journey,
          currentDay: nextDay,
          stage: stageInfo.key,
          todayActionTaken: false,
          todayActionDate: null
        }
      };
    });
  }

  /**
   * İlerleme istatistikleri, rozetler ve haftalık özeti hesaplar (PROJE.md 4.4)
   */
  getProgressStats() {
    const state = this.getState();
    const completedDays = state.journey.completedDays || [];
    const dayStatusMap = state.journey.dayStatusMap || {};
    const totalCompleted = completedDays.length;

    // Seri hesabı (ardışık tamamlanan günler)
    let currentStreak = 0;
    let maxStreak = 0;
    let tempStreak = 0;

    for (let day = 1; day <= 30; day++) {
      if (completedDays.includes(day)) {
        tempStreak++;
        if (tempStreak > maxStreak) maxStreak = tempStreak;
      } else {
        tempStreak = 0;
      }
    }

    // Mevcut aktif seri
    for (let day = state.journey.currentDay; day >= 1; day--) {
      if (completedDays.includes(day) && dayStatusMap[day]?.status !== 'postponed') {
        currentStreak++;
      } else if (
        day === state.journey.currentDay &&
        (!state.journey.todayActionTaken || dayStatusMap[day]?.status === 'postponed')
      ) {
        // Bugün henüz yapılmadıysa veya ceza olmadan ertelendiyse dünden saymaya devam et
        continue;
      } else {
        break;
      }
    }

    // Rozet değerlendirmesi (PROJE.md 4.4: İlk Adım, 3 Gün, İlk Hafta, Zor Güne Rağmen, 15. Gün, Yolculuğun Sonu)
    const statusDays = Object.keys(dayStatusMap)
      .map(d => parseInt(d, 10))
      .filter(d => !Number.isNaN(d))
      .sort((a, b) => a - b);

    const recoveredSamePostponedDay = statusDays.some(
      d => dayStatusMap[d]?.status === 'completed' && dayStatusMap[d]?.wasPostponed
    );

    const recoveredOnLaterDay = statusDays.some(d => {
      const entry = dayStatusMap[d];
      const wasHardOrPostponed = entry?.feedback === 'zorlandim' || entry?.status === 'postponed' || entry?.wasPostponed;
      if (!wasHardOrPostponed) return false;
      return completedDays.some(laterDay => laterDay > d);
    });

    const hasZorlandimOrPostponedSuccess = recoveredSamePostponedDay || recoveredOnLaterDay;
    const stageBounds = computeStageBounds(state.profile, state.journey);

    const badges = [
      {
        id: 'ilk_adim',
        title: 'İlk adım',
        desc: 'Yolculuğa başladın ve ilk görevini tamamladın',
        isUnlocked: totalCompleted >= 1,
        icon: 'sprout'
      },
      {
        id: '3_gun',
        title: '3 gün',
        desc: '3 gün boyunca kendine vakit ayırdın',
        isUnlocked: totalCompleted >= 3,
        icon: 'flame'
      },
      {
        id: 'ilk_hafta',
        title: 'İlk hafta',
        desc: 'Tohum aşamasının ilk 7 gününü geride bıraktın',
        isUnlocked: totalCompleted >= 7,
        icon: 'calendar'
      },
      {
        id: 'zor_gune_ragmen',
        title: 'Zor güne rağmen',
        desc: 'Zorlandığın ya da ertelediğin bir günün ardından yeniden adım attın',
        isUnlocked: hasZorlandimOrPostponedSuccess,
        icon: 'shield'
      },
      {
        id: '15_gun',
        title: '15. gün',
        desc: 'Yolculuğun yarısını kendi hızında tamamladın',
        isUnlocked: totalCompleted >= 15,
        icon: 'mountain'
      },
      {
        id: 'yolculugun_sonu',
        title: 'Yolculuğun sonu',
        desc: '30 günlük tohumdan yaprağa dönüşümü tamamladın',
        isUnlocked: totalCompleted >= 30,
        icon: 'award'
      }
    ];

    // Haftalık Özet (Hafta 1: 1-7, Hafta 2: 8-14, Hafta 3: 15-21, Hafta 4: 22-28, Hafta 5: 29-30)
    const currentWeekNum = Math.ceil(state.journey.currentDay / 7);
    const weekStartDay = (currentWeekNum - 1) * 7 + 1;
    const weekEndDay = Math.min(currentWeekNum * 7, 30);

    let weekCompletedCount = 0;
    let weekStruggledCount = 0;
    let weekPostponedCount = 0;
    let weekEasyCount = 0;

    for (let d = weekStartDay; d <= weekEndDay; d++) {
      if (completedDays.includes(d)) weekCompletedCount++;
      const st = dayStatusMap[d];
      if (st?.feedback === 'zorlandim') weekStruggledCount++;
      if (st?.feedback === 'cok_kolay') weekEasyCount++;
      if (st?.status === 'postponed' || st?.wasPostponed) weekPostponedCount++;
    }

    let weeklyMessage = 'Bu hafta henüz yeni başlıyor. Küçük bir adımla başlamak her zaman yeterli.';
    if (weekCompletedCount > 0 && weekStruggledCount > 0) {
      weeklyMessage = `Bu hafta ${weekCompletedCount} görevi tamamladın. Zorlandığın ${weekStruggledCount} adıma rağmen vazgeçmeyip ritmini korudun.`;
    } else if (weekCompletedCount > 0 && weekPostponedCount > 0) {
      weeklyMessage = `Bu hafta ${weekCompletedCount} görevi tamamladın. Ara verdiğin günün ardından sakin bir şekilde akışa döndün.`;
    } else if (weekCompletedCount > 0 && weekEasyCount >= 2) {
      weeklyMessage = `Bu hafta ${weekCompletedCount} görevi rahatlıkla tamamladın. Adımlar artık doğal ritminin bir parçası oluyor.`;
    } else if (weekCompletedCount > 0) {
      weeklyMessage = `Bu hafta ${weekCompletedCount} görevi tamamladın. Kendini zorlamadan attığın her adım zihninde yeni bir yer açıyor.`;
    } else if (weekPostponedCount > 0) {
      weeklyMessage = 'Bu hafta kendine nefes alanı bıraktın. Hazır olduğunda kaldığın yerden tek bir küçük adımla devam edebilirsin.';
    }

    return {
      totalCompleted,
      currentStreak,
      maxStreak,
      badges,
      stageBounds,
      archivedJourneys: state.archivedJourneys || [],
      weeklySummary: {
        weekNum: currentWeekNum,
        weekCompletedCount,
        weekTotalDays: weekEndDay - weekStartDay + 1,
        message: weeklyMessage
      },
      reflectionNotes: state.journey.reflectionNotes || []
    };
  }

  /**
   * Profil ayarlarını günceller (PROJE.md 4.5)
   */
  updateProfileSettings({ name, dailyTimePreference, timeOfDayPreference }) {
    return this.updateState(state => ({
      ...state,
      profile: {
        ...state.profile,
        name: typeof name === 'string' ? name.trim().slice(0, 40) : state.profile.name,
        dailyTimePreference: VALID_DAILY_TIMES.includes(Number(dailyTimePreference))
          ? Number(dailyTimePreference)
          : state.profile.dailyTimePreference,
        timeOfDayPreference: VALID_TIME_OF_DAY.includes(timeOfDayPreference)
          ? timeOfDayPreference
          : state.profile.timeOfDayPreference
      }
    }));
  }

  /**
   * Alan değiştirme: mevcut ilerlemeyi arşivler veya sıfırlar (PROJE.md 4.5)
   */
  changeArea({ newAreaId, action = 'archive' }) {
    return this.updateState(state => {
      const archived = [...(state.archivedJourneys || [])];

      if (action === 'archive') {
        archived.push({
          areaId: state.profile.selectedAreaId,
          completedDaysCount: state.journey.completedDays.length,
          completedDays: state.journey.completedDays,
          reflectionNotes: state.journey.reflectionNotes,
          archivedAt: new Date().toISOString()
        });
      }

      const nextTaskOrder = buildTaskSequence(tasksData.gorevler, {
        areaId: newAreaId,
        answers: state.profile.answers || {},
        readinessScore: state.profile.readinessScore || 3
      });

      return {
        ...state,
        profile: {
          ...state.profile,
          selectedAreaId: newAreaId
        },
        archivedJourneys: archived,
        journey: {
          currentDay: 1,
          stage: 'tohum',
          adaptiveDifficultyModifier: 0,
          completedDays: [],
          dayStatusMap: {},
          consecutiveFeedback: { type: null, count: 0 },
          reflectionNotes: [],
          badges: ['ilk_adim'],
          lastActionDate: null,
          todayActionTaken: false,
          todayActionDate: null,
          taskOrder: nextTaskOrder,
          inactivityDismissedDate: null
        }
      };
    });
  }

  /**
   * 30 gün bitişi sonrası yeniden başlama / ileri seviye (PROJE.md 4.6)
   */
  restartJourney({ isAdvanced = false, newAreaId = null } = {}) {
    return this.updateState(state => {
      const archived = [...(state.archivedJourneys || [])];
      archived.push({
        areaId: state.profile.selectedAreaId,
        completedDaysCount: state.journey.completedDays.length,
        completedAt: new Date().toISOString(),
        isCompleted30: true
      });

      const targetAreaId = newAreaId || state.profile.selectedAreaId;
      const nextTaskOrder = buildTaskSequence(tasksData.gorevler, {
        areaId: targetAreaId,
        answers: state.profile.answers || {},
        readinessScore: isAdvanced ? 5 : (state.profile.readinessScore || 3)
      });

      return {
        ...state,
        profile: {
          ...state.profile,
          selectedAreaId: targetAreaId
        },
        archivedJourneys: archived,
        journey: {
          currentDay: 1,
          stage: 'tohum',
          adaptiveDifficultyModifier: isAdvanced ? 1 : 0,
          completedDays: [],
          dayStatusMap: {},
          consecutiveFeedback: { type: null, count: 0 },
          reflectionNotes: [],
          badges: ['ilk_adim'],
          lastActionDate: null,
          todayActionTaken: false,
          todayActionDate: null,
          taskOrder: nextTaskOrder,
          inactivityDismissedDate: null
        }
      };
    });
  }

  /**
   * Kullanıcının tema tercihini döner ('system' | 'light' | 'dark')
   */
  getThemePreference() {
    const state = this.getState();
    return state.settings?.theme || 'system';
  }

  /**
   * Sistemin aktif renk şemasını kontrol ederek çözümlenmiş temayı döner ('light' | 'dark')
   */
  getResolvedTheme() {
    const pref = this.getThemePreference();
    if (pref === 'system') {
      return (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    return pref === 'dark' ? 'dark' : 'light';
  }

  /**
   * HTML kök öğesine tema niteliğini uygular; View Transitions API destekleyen tarayıcılarda
   * çapraz geçiş, diğerlerinde ise yumuşak CSS renk geçişi başlatır.
   */
  applyTheme(themeChoice = null, smooth = false, onCommit = null) {
    if (typeof document === 'undefined') return 'light';
    const root = document.documentElement;
    const pref = themeChoice || this.getThemePreference();
    let resolved = pref;
    if (pref === 'system') {
      resolved = (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    const target = resolved === 'dark' ? 'dark' : 'light';
    const prevTheme = root.getAttribute?.('data-theme');
    const prefersReduced = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    const commit = () => {
      root.setAttribute('data-theme', target);
      if (typeof onCommit === 'function') onCommit(target);
    };

    if (smooth && prevTheme && prevTheme !== target && !prefersReduced) {
      if (typeof document.startViewTransition === 'function') {
        try {
          root.classList.remove('theme-fading');
          root.setAttribute('data-vt', 'theme');
          const vt = document.startViewTransition(() => {
            root.classList.add('theme-switching');
            commit();
          });
          const clearSwitching = () => root.classList.remove('theme-switching');
          const cleanupVt = () => {
            clearSwitching();
            if (root.getAttribute?.('data-vt') === 'theme') {
              root.removeAttribute?.('data-vt');
            }
          };
          Promise.resolve(vt?.ready).then(clearSwitching, clearSwitching);
          Promise.resolve(vt?.finished).then(cleanupVt, cleanupVt);
          return target;
        } catch {
          root.classList.remove('theme-switching');
          if (root.getAttribute?.('data-vt') === 'theme') {
            root.removeAttribute?.('data-vt');
          }
        }
      }

      if (this._themeFadeTimer) {
        clearTimeout(this._themeFadeTimer);
        this._themeFadeTimer = null;
      }
      root.classList.add('theme-fading');
      commit();
      this._themeFadeTimer = setTimeout(() => {
        root.classList.remove('theme-fading');
        this._themeFadeTimer = null;
      }, 360);
      this._themeFadeTimer.unref?.();
      return target;
    }

    commit();
    return target;
  }

  /**
   * Tema tercihini kaydeder ve uygular ('system' | 'light' | 'dark')
   */
  setTheme(theme) {
    if (!['system', 'light', 'dark'].includes(theme)) {
      theme = 'system';
    }

    this.updateState(state => ({
      ...state,
      settings: {
        ...state.settings,
        theme
      }
    }));

    return this.applyTheme(theme, true, (resolved) => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('themechange', {
          detail: { theme, resolved }
        }));
      }
    });
  }
}

export const storage = new StorageService();
export default storage;
