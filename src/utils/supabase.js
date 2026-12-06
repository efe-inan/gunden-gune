/**
 * supabase.js
 * Supabase İstemcisi ve Bulut Senkronizasyon Katmanı
 *
 * - Kullanıcı oturum açtığında yerel ve bulut yolculukları karşılaştırılır (decideSyncDirection).
 * - Ağ hatalarında veya farklı sahip kimliğinde (ownerUserId) bulut verisi asla ezilmez.
 * - Oturum açık olduğu sürece yerel değişiklikler kısa bir gecikmeyle buluta gönderilir.
 */

import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env?.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env?.VITE_SUPABASE_ANON_KEY || '';
const PUSH_DEBOUNCE_MS = 1500;

export const isSupabaseConfigured = Boolean(
  SUPABASE_URL &&
  SUPABASE_ANON_KEY &&
  !SUPABASE_URL.includes('your-project-id')
);

export const supabase = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        flowType: 'implicit',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;

const reconcileInFlightByUser = new Map();

function buildMinimalPendingOnboarding(state) {
  if (!state?.profile?.onboardingCompleted) return null;
  return {
    profile: {
      name: typeof state.profile.name === 'string' ? state.profile.name.slice(0, 40) : '',
      selectedAreaId: state.profile.selectedAreaId || 'finans',
      dailyTimePreference: state.profile.dailyTimePreference || 10,
      timeOfDayPreference: state.profile.timeOfDayPreference || 'sabah',
      readinessScore: state.profile.readinessScore || 3,
      answers: state.profile.answers || {},
      onboardingCompleted: true,
      startedAt: state.profile.startedAt || new Date().toISOString(),
    },
    journey: {
      currentDay: 1,
      adaptiveDifficultyModifier: state.journey?.adaptiveDifficultyModifier || 0,
      taskOrder: Array.isArray(state.journey?.taskOrder) ? state.journey.taskOrder : null,
      stage: state.journey?.stage || 'tohum',
    },
  };
}

/**
 * E-posta ile şifresiz Magic Link gönderir.
 * @param {string} email
 * @param {object} [options={}]
 */
export async function signInWithEmail(email, optionsOrHash = {}, metadataArg = {}) {
  const opts = typeof optionsOrHash === 'string' ? (metadataArg || {}) : (optionsOrHash || {});
  const client = opts.client || supabase;
  if (!client) {
    return { error: new Error('Bulut servisi henüz yapılandırılmamış.') };
  }

  const pendingState = opts.pending_state || null;
  const minimalPending = buildMinimalPendingOnboarding(pendingState);

  if (minimalPending && typeof client.rpc === 'function') {
    try {
      await client.rpc('stash_pending_onboarding', {
        p_email: email,
        p_state: minimalPending,
      });
    } catch {
      // RPC mevcut değilse veya ağ hatası olursa oturum açma akışını kesme
    }
  }

  const redirectTo = typeof window !== 'undefined' ? `${window.location.origin}/` : undefined;
  return await client.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
    },
  });
}

/**
 * Oturumu kapatır
 */
export async function signOut(clientOverride = null) {
  const client = clientOverride || supabase;
  if (!client) return { error: null };
  return await client.auth.signOut();
}

/**
 * Oturum açmış kullanıcının buluttaki yolculuk verisini ve varsa eski metadata kaydını siler
 */
export async function deleteCloudState(knownUser = null, clientOverride = null) {
  const client = clientOverride || supabase;
  if (!client) return false;
  const user = knownUser || (await getCurrentUser(client));
  if (!user) return false;

  const { error } = await client
    .from('user_journeys')
    .delete()
    .eq('user_id', user.id);

  if (user?.user_metadata?.pending_state && typeof client.auth?.updateUser === 'function') {
    try {
      await client.auth.updateUser({ data: { pending_state: null } });
    } catch {
      // Best-effort cleanup
    }
  }
  return !error;
}

function stripAuthParamsFromUrl() {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const target = `${window.location.pathname || '/'}#today`;
    window.history.replaceState(null, '', target);
  } catch {
    // Ignore history restrictions
  }
}

/**
 * URL içinde bulunan #access_token, ?token_hash veya ?code parametrelerini çözerek oturumu kurar.
 */
async function resolveSessionFromUrl(client = supabase) {
  if (!client || typeof window === 'undefined') {
    return { session: null, authError: null };
  }

  let authError = null;
  const rawHash = window.location.hash || '';
  const rawSearch = window.location.search || '';
  const hasUrlTokens =
    rawHash.includes('access_token=') ||
    rawHash.includes('error=') ||
    rawSearch.includes('token_hash=') ||
    rawSearch.includes('code=') ||
    rawSearch.includes('error=');

  try {
    if (rawHash.includes('error=') || rawSearch.includes('error=')) {
      const errParams = new URLSearchParams(
        rawHash.includes('error=')
          ? rawHash.replace(/^#/, '')
          : rawSearch
      );
      authError =
        errParams.get('error_description') ||
        errParams.get('error') ||
        'Giriş bağlantısının süresi dolmuş veya geçersiz.';
    }

    if (rawHash.includes('access_token=')) {
      const tokenPart = rawHash.slice(rawHash.indexOf('access_token='));
      const hashParams = new URLSearchParams(tokenPart);
      const access_token = hashParams.get('access_token');
      const refresh_token = hashParams.get('refresh_token');
      stripAuthParamsFromUrl();
      if (access_token && refresh_token) {
        const { data, error } = await client.auth.setSession({ access_token, refresh_token });
        if (error) return { session: null, authError: error.message };
        if (data?.session) return { session: data.session, authError: null };
      }
    }

    const searchParams = new URLSearchParams(rawSearch);
    const token_hash = searchParams.get('token_hash');
    const type = searchParams.get('type');
    if (token_hash && type && typeof client.auth.verifyOtp === 'function') {
      stripAuthParamsFromUrl();
      const { data, error } = await client.auth.verifyOtp({ token_hash, type });
      if (error) return { session: null, authError: error.message };
      if (data?.session) return { session: data.session, authError: null };
    }

    const code = searchParams.get('code');
    if (code && typeof client.auth.exchangeCodeForSession === 'function') {
      stripAuthParamsFromUrl();
      const { data, error } = await client.auth.exchangeCodeForSession(code);
      if (error) return { session: null, authError: error.message };
      if (data?.session) return { session: data.session, authError: null };
    }

    if (hasUrlTokens) {
      stripAuthParamsFromUrl();
    }
  } catch (err) {
    authError = authError || err?.message || 'Oturum doğrulanamadı.';
  }

  const sessionPromise = client.auth.getSession();
  const timeoutPromise = new Promise(resolve => setTimeout(() => resolve({ data: { session: null } }), 4500));
  const { data } = await Promise.race([sessionPromise, timeoutPromise]);
  return { session: data?.session || null, authError: data?.session ? null : authError };
}

/**
 * Buluttaki yolculuk durumunu hata bilgisiyle birlikte çeker.
 */
async function fetchCloudStateResult(knownUser = null, clientOverride = null) {
  const client = clientOverride || supabase;
  if (!client) return { ok: false, data: null, error: new Error('Not configured') };
  const user = knownUser || (await getCurrentUser(client));
  if (!user) return { ok: false, data: null, error: new Error('Not authenticated') };

  const { data, error } = await client
    .from('user_journeys')
    .select('state, updated_at')
    .eq('user_id', user.id)
    .maybeSingle();

  if (error) {
    return { ok: false, data: null, error };
  }
  return { ok: true, data: data || null, error: null };
}

/**
 * Doğrulanmış kullanıcı için yerel durum ile bulut tablosunu (veya bekleyen onboarding kaydını) uzlaştırır.
 * Aynı kullanıcı için eşzamanlı çağrıları tekilleştirir; ağ hatasında bulutu asla ezmez.
 */
export async function reconcileUserState(user, storage, onCloudApplied, options = {}) {
  if (!user || !storage) return { ok: false };
  const client = options.client || supabase;
  const setSyncGate = options.setSyncGate || (() => {});

  const existing = reconcileInFlightByUser.get(user.id);
  if (existing) {
    return await existing;
  }

  const runPromise = (async () => {
    setSyncGate(true);
    try {
      const prevState = storage.getState();
      const prevOwner = prevState?.auth?.ownerUserId;
      const isForeignLocal = Boolean(prevOwner && prevOwner !== user.id);

      const setAuthenticatedFlag = (ownerId = user.id) => {
        storage.updateState(currentState => ({
          ...currentState,
          auth: {
            isAuthenticated: true,
            user: { id: user.id, email: user.email },
            ownerUserId: ownerId,
          },
        }));
      };

      setAuthenticatedFlag(user.id);

      const cloudRes = await fetchCloudStateResult(user, client);
      if (!cloudRes.ok) {
        // Ağ veya sunucu hatası durumunda buluta yazmayı önlemek için eşitlemeyi durdur
        return { ok: false, error: cloudRes.error };
      }

      let cloudRow = cloudRes.data;

      if (!cloudRow?.state?.profile?.onboardingCompleted && typeof client?.rpc === 'function') {
        try {
          const { data: claimedState } = await client.rpc('claim_pending_onboarding');
          if (claimedState?.profile?.onboardingCompleted) {
            cloudRow = { state: claimedState, updated_at: new Date().toISOString() };
          }
        } catch {
          // RPC hatası olursa normal akışla devam et
        }
      }

      // Farklı kullanıcının yerel verisini yeni kullanıcının hesabına asla itme
      if (isForeignLocal) {
        if (cloudRow?.state?.profile?.onboardingCompleted) {
          const result = storage.importDataJSON(JSON.stringify(cloudRow.state));
          setAuthenticatedFlag(user.id);
          if (result?.ok && typeof onCloudApplied === 'function') {
            onCloudApplied();
          }
        } else {
          storage.resetAll();
          setAuthenticatedFlag(user.id);
          if (typeof onCloudApplied === 'function') {
            onCloudApplied();
          }
        }
        return { ok: true, direction: 'foreign-isolated' };
      }

      const currentState = storage.getState();
      const direction = decideSyncDirection(currentState, cloudRow);

      if (direction === 'pull') {
        const result = storage.importDataJSON(JSON.stringify(cloudRow.state));
        setAuthenticatedFlag(user.id);
        if (result?.ok && typeof onCloudApplied === 'function') {
          onCloudApplied();
        }
      } else if (direction === 'push') {
        setAuthenticatedFlag(user.id);
        await syncLocalStateToCloud(storage.getState(), user, client);
        if (typeof onCloudApplied === 'function') {
          onCloudApplied();
        }
      }

      return { ok: true, direction };
    } finally {
      setSyncGate(false);
      reconcileInFlightByUser.delete(user.id);
    }
  })();

  reconcileInFlightByUser.set(user.id, runPromise);
  return await runPromise;
}

/**
 * İlk sayfa yüklemesinde auth oturumunu doğrular ve gerekirse bulut eşitlemesini tamamlar.
 */
export async function handleInitialAuth(storage, options = {}) {
  const client = options.client || supabase;
  if (!client || !storage || typeof window === 'undefined') return null;

  try {
    const { session, authError } = await resolveSessionFromUrl(client);
    if (session?.user) {
      await reconcileUserState(session.user, storage, options.onCloudApplied, { client });
      return { user: session.user, error: null };
    }
    if (authError) {
      return { user: null, error: authError };
    }
  } catch (err) {
    console.warn('handleInitialAuth sırasında beklenmeyen hata:', err);
  }
  return null;
}

/**
 * Mevcut kullanıcı oturumunu döner
 */
export async function getCurrentUser(clientOverride = null) {
  const client = clientOverride || supabase;
  if (!client) return null;
  const { data: { user } } = await client.auth.getUser();
  return user || null;
}

/**
 * Buluttaki yolculuk durumunu çeker
 */
export async function fetchCloudState(knownUser = null, clientOverride = null) {
  const res = await fetchCloudStateResult(knownUser, clientOverride);
  return res.ok ? res.data : null;
}

/**
 * Yerel durumu buluta kaydeder (Upsert)
 */
export async function syncLocalStateToCloud(localState, knownUser = null, clientOverride = null) {
  const client = clientOverride || supabase;
  if (!client || !localState) return false;
  if (!localState?.profile?.onboardingCompleted) return false;
  const user = knownUser || (await getCurrentUser(client));
  if (!user) return false;
  if (localState?.auth?.ownerUserId && localState.auth.ownerUserId !== user.id) {
    return false;
  }

  const { error } = await client
    .from('user_journeys')
    .upsert({
      user_id: user.id,
      state: localState,
    }, { onConflict: 'user_id' });

  return !error;
}

function progressOf(state) {
  const onboarded = Boolean(state?.profile?.onboardingCompleted);
  const completed = Array.isArray(state?.journey?.completedDays) ? state.journey.completedDays.length : 0;
  const lastActionTime = Date.parse(state?.journey?.lastActionDate || '') || 0;
  return { onboarded, completed, lastActionTime };
}

/**
 * Oturum açıldığında hangi yönde eşitleme yapılacağına karar verir.
 * @returns {'push'|'pull'|'none'} push: yereli buluta yaz, pull: bulutu yerele al
 */
export function decideSyncDirection(localState, cloudRow) {
  const local = progressOf(localState);
  const cloud = progressOf(cloudRow?.state);

  if (!cloud.onboarded) {
    return local.onboarded ? 'push' : 'none';
  }
  if (!local.onboarded) {
    return 'pull';
  }
  if (cloud.completed !== local.completed) {
    return cloud.completed > local.completed ? 'pull' : 'push';
  }
  return cloud.lastActionTime > local.lastActionTime ? 'pull' : 'push';
}

/**
 * Oturum değişikliklerini dinleyip yerel durum ile bulutu eşitler.
 */
export function initCloudSync({ storage, onAuthChange, onCloudApplied, client: clientOverride } = {}) {
  const client = clientOverride || supabase;
  if (!client || !storage || typeof window === 'undefined') {
    return () => {};
  }

  let currentUserId = null;
  let pushTimer = null;
  let isReconciling = false;

  const setSyncGate = (active) => {
    isReconciling = Boolean(active);
    if (isReconciling && pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
  };

  const reconcile = async () => {
    const user = await getCurrentUser(client);
    if (!user) return;
    await reconcileUserState(user, storage, onCloudApplied, { client, setSyncGate });
  };

  const { data } = client.auth.onAuthStateChange((_event, session) => {
    const user = session?.user || null;
    const previousUserId = currentUserId;
    currentUserId = user?.id || null;

    if (typeof onAuthChange === 'function') {
      onAuthChange(user);
    }

    setSyncGate(Boolean(user && currentUserId !== previousUserId));

    if (user) {
      storage.updateState(currentState => ({
        ...currentState,
        auth: {
          ...currentState.auth,
          isAuthenticated: true,
          user: { id: user.id, email: user.email },
          ownerUserId: currentState.auth?.ownerUserId || user.id,
        },
      }));
    } else {
      storage.updateState(currentState => ({
        ...currentState,
        auth: {
          ...currentState.auth,
          isAuthenticated: false,
          user: null,
        },
      }));
    }

    if (currentUserId && currentUserId !== previousUserId) {
      setTimeout(() => {
        reconcile().catch(() => {
          setSyncGate(false);
        });
      }, 0);
    }
  });

  const onStateUpdated = () => {
    if (!currentUserId || isReconciling) return;
    const snapshot = storage.getState();
    if (!snapshot?.profile?.onboardingCompleted || !snapshot?.auth?.isAuthenticated) return;
    if (snapshot?.auth?.ownerUserId && snapshot.auth.ownerUserId !== currentUserId) return;

    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      syncLocalStateToCloud(storage.getState(), null, client).catch(() => {});
    }, PUSH_DEBOUNCE_MS);
  };
  window.addEventListener('appstateupdated', onStateUpdated);

  return () => {
    clearTimeout(pushTimer);
    window.removeEventListener('appstateupdated', onStateUpdated);
    data?.subscription?.unsubscribe();
  };
}
