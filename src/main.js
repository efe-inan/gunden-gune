/**
 * main.js
 * "Günden Güne" Uygulama Giriş Noktası, Yönlendirme Korumaları ve Rota Tabanlı Yükleme
 */

import { storage } from './utils/storage.js';
import { initPwaInstallListener, registerServiceWorker } from './utils/pwa.js';
import { renderHeader } from './components/Header.js';
import { renderFooter } from './components/Footer.js';
import { renderLanding } from './components/Landing.js';
import { SunIcon, MoonIcon, BrandMark } from './components/Icons.js';

const ROUTE_TITLES = {
  '#landing': 'Günden Güne – Küçük adımlar, gerçek değişim',
  '#nasil-calisir': 'Nasıl çalışır? – Günden Güne',
  '#onboarding': 'Yolculuğunu Kişiselleştir – Günden Güne',
  '#today': 'Bugünün Adımı – Günden Güne',
  '#progress': 'İlerleme ve Notlar – Günden Güne',
  '#settings': 'Ayarlar – Günden Güne',
  '#completed': '30 Gün Tamamlandı – Günden Güne',
};

function getScrollBehavior() {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return 'auto';
  }
  return 'smooth';
}

/**
 * Ham URL hash değerini ve kullanıcı durumunu değerlendirerek güvenli hedef rotayı çözer.
 */
export function resolveRoute(rawHash, state) {
  const cleanHash = (rawHash || '').split('?')[0];
  const isOnboarded = Boolean(state?.profile?.onboardingCompleted);
  const isAuthenticated = Boolean(state?.auth?.isAuthenticated);
  const completedDays = state?.journey?.completedDays || [];
  const isDay30Completed = completedDays.includes(30);
  const isGraduatedAfterRollover =
    (state?.journey?.currentDay || 1) >= 30 &&
    isDay30Completed &&
    !state?.journey?.todayActionTaken;

  if (!cleanHash || cleanHash === '#' || cleanHash === '#landing') {
    return '#landing';
  }

  if (cleanHash === '#nasil-calisir' || cleanHash === '#onboarding' || cleanHash === '#settings') {
    return cleanHash;
  }

  // İlerlemenin kaydedilmesi için hesap açma zorunludur: Onboarding tamamlanmamışsa
  // veya oturum açılmamışsa #today, #progress ve #completed sayfalarına izin verilmez.
  if (cleanHash === '#today' || cleanHash === '#progress' || cleanHash === '#completed') {
    if (!isOnboarded || !isAuthenticated) return '#onboarding';
  }

  if (cleanHash === '#today' && isGraduatedAfterRollover) {
    return '#completed';
  }

  if (cleanHash === '#completed' && !isDay30Completed) {
    return '#today';
  }

  if (['#today', '#progress', '#completed'].includes(cleanHash)) {
    return cleanHash;
  }

  return '#landing';
}

export class App {
  constructor() {
    this.appEl = document.getElementById('app');
    this.currentController = null;
    this.routeToken = 0;
    this.cloudSyncInitPromise = null;
    this.isInitializingAuth = false;
    this.pendingAuthError = null;
    if (this.appEl) {
      this.init();
    }
  }

  ensureCloudSync() {
    if (this.cloudSyncInitPromise) return this.cloudSyncInitPromise;
    this.cloudSyncInitPromise = import('./utils/supabase.js').then((mod) => {
      mod.initCloudSync({
        storage,
        onAuthChange: (user) => {
          window.dispatchEvent(new CustomEvent('authchange', { detail: { user } }));
          if (this.isInitializingAuth) return;
          const s = storage.getState();
          if (user && s?.profile?.onboardingCompleted && window.location.hash === '#onboarding') {
            window.location.hash = '#today';
          }
        },
        onCloudApplied: () => {
          if (this.isInitializingAuth) return;
          const s = storage.getState();
          if (s?.auth?.isAuthenticated && s?.profile?.onboardingCompleted && window.location.hash === '#onboarding') {
            window.location.hash = '#today';
            return;
          }
          this.handleRouting({ moveFocus: false });
        },
      });
      return mod;
    });
    return this.cloudSyncInitPromise;
  }

  async init() {
    initPwaInstallListener(window);
    if (Boolean(import.meta.env?.PROD) && typeof navigator !== 'undefined') {
      registerServiceWorker(navigator, '/sw.js');
    }

    const hasAuthCallback = typeof window !== 'undefined' && (
      window.location.search.includes('code=') ||
      window.location.hash.includes('access_token=') ||
      window.location.search.includes('token_hash=') ||
      window.location.hash.includes('error=') ||
      window.location.search.includes('error=')
    );

    if (hasAuthCallback) {
      this.renderAuthPendingView();
    }

    this.isInitializingAuth = hasAuthCallback;
    const savedState = storage.getState();

    if (hasAuthCallback || savedState?.auth?.isAuthenticated || ['#onboarding', '#settings'].includes(window.location.hash.split('?')[0])) {
      const supabaseMod = await this.ensureCloudSync();
      if (hasAuthCallback || !savedState?.auth?.isAuthenticated) {
        const res = await supabaseMod.handleInitialAuth(storage);
        this.isInitializingAuth = false;
        if (res?.error) {
          this.pendingAuthError = 'Giriş bağlantısının süresi dolmuş veya zaten kullanılmış. Yeniden bağlantı isteyebilirsin.';
        }
        if (typeof window !== 'undefined' && (hasAuthCallback || (res?.user && window.location.hash === '#onboarding'))) {
          const cleanHash = res?.user ? '#today' : '#onboarding';
          if (window.history?.replaceState) {
            window.history.replaceState(null, '', `${window.location.pathname}${cleanHash}`);
          }
          window.location.hash = cleanHash;
        }
      } else {
        this.isInitializingAuth = false;
      }
    }

    window.addEventListener('hashchange', () => this.handleRouting({ moveFocus: true }));

    await this.handleRouting({ moveFocus: false });
    this.bindEvents();
  }

  renderAuthPendingView() {
    if (!this.appEl) return;
    document.title = 'Girişin Doğrulanıyor – Günden Güne';
    this.appEl.innerHTML = `
      ${renderHeader()}
      <main class="page-shell fade-in" id="main-content" role="status" aria-busy="true">
        <div class="auth-pending-box">
          <div class="auth-pending-brand">
            ${BrandMark({ size: 32 })}
          </div>
          <h1 class="auth-pending-title">
            Girişin doğrulanıyor
          </h1>
          <p class="auth-pending-desc">
            Hesabın bağlanıyor ve sana özel hazırlanan 30 günlük planın yükleniyor…
          </p>
        </div>
      </main>
      ${renderFooter()}
    `;
  }

  focusViewTarget() {
    if (typeof document === 'undefined') return;
    const h1 = this.appEl?.querySelector('h1');
    const main = document.getElementById('main-content');
    const target = h1 || main;
    if (target) {
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }
  }

  async handleRouting({ moveFocus = false } = {}) {
    const token = ++this.routeToken;

    if (this.currentController && typeof this.currentController.destroy === 'function') {
      this.currentController.destroy();
    }
    this.currentController = null;

    const state = storage.syncDailyRollover();
    const rawHash = window.location.hash || '';
    const cleanRaw = rawHash.split('?')[0];
    const querySuffix = rawHash.includes('?') ? `?${rawHash.split('?')[1]}` : '';
    const targetRoute = resolveRoute(rawHash, state);

    if (cleanRaw && targetRoute !== cleanRaw) {
      window.location.hash = `${targetRoute}${querySuffix}`;
      return;
    }

    if (typeof document !== 'undefined') {
      document.title = ROUTE_TITLES[targetRoute] || ROUTE_TITLES['#landing'];
    }

    let applyDomUpdate;
    let shouldScrollToSection = false;

    if (targetRoute === '#onboarding') {
      this.ensureCloudSync();
      const { OnboardingController } = await import('./components/Onboarding.js');
      if (token !== this.routeToken) return;
      applyDomUpdate = () => {
        this.appEl.innerHTML = `
          ${renderHeader()}
          <div id="router-view-container"></div>
          ${renderFooter()}
        `;
        const viewContainer = document.getElementById('router-view-container');
        this.currentController = new OnboardingController(viewContainer);
        if (this.pendingAuthError) {
          this.currentController.authNoticeMessage = this.pendingAuthError;
          this.pendingAuthError = null;
        }
        this.currentController.render();
        window.scrollTo(0, 0);
      };
    } else if (targetRoute === '#today') {
      const { TodayController } = await import('./components/Today.js');
      if (token !== this.routeToken) return;
      applyDomUpdate = () => {
        this.appEl.innerHTML = `
          ${renderHeader()}
          <div id="router-view-container"></div>
          ${renderFooter()}
        `;
        const viewContainer = document.getElementById('router-view-container');
        this.currentController = new TodayController(viewContainer);
        this.currentController.render();
        window.scrollTo(0, 0);
      };
    } else if (targetRoute === '#progress') {
      const { ProgressController } = await import('./components/Progress.js');
      if (token !== this.routeToken) return;
      applyDomUpdate = () => {
        this.appEl.innerHTML = `
          ${renderHeader()}
          <div id="router-view-container"></div>
          ${renderFooter()}
        `;
        const viewContainer = document.getElementById('router-view-container');
        this.currentController = new ProgressController(viewContainer);
        this.currentController.render();
        window.scrollTo(0, 0);
      };
    } else if (targetRoute === '#settings') {
      this.ensureCloudSync();
      const { SettingsController } = await import('./components/Settings.js');
      if (token !== this.routeToken) return;
      applyDomUpdate = () => {
        this.appEl.innerHTML = `
          ${renderHeader()}
          <div id="router-view-container"></div>
          ${renderFooter()}
        `;
        const viewContainer = document.getElementById('router-view-container');
        this.currentController = new SettingsController(viewContainer);
        this.currentController.render();
        window.scrollTo(0, 0);
      };
    } else if (targetRoute === '#completed') {
      const { CompletionController } = await import('./components/Completion.js');
      if (token !== this.routeToken) return;
      applyDomUpdate = () => {
        this.appEl.innerHTML = `
          ${renderHeader()}
          <div id="router-view-container"></div>
          ${renderFooter()}
        `;
        const viewContainer = document.getElementById('router-view-container');
        this.currentController = new CompletionController(viewContainer);
        this.currentController.render();
        window.scrollTo(0, 0);
      };
    } else {
      // Varsayılan: Landing (#landing veya #nasil-calisir)
      shouldScrollToSection = targetRoute === '#nasil-calisir';
      applyDomUpdate = () => {
        this.appEl.innerHTML = `
          ${renderHeader()}
          ${renderLanding()}
          ${renderFooter()}
        `;
      };
    }

    const afterRender = () => {
      if (shouldScrollToSection) {
        setTimeout(() => {
          const el = document.getElementById('nasil-calisir');
          if (el) el.scrollIntoView({ behavior: getScrollBehavior() });
        }, 50);
      } else if (moveFocus) {
        this.focusViewTarget();
      }
    };

    const prefersReduced = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const canViewTransition =
      moveFocus &&
      !shouldScrollToSection &&
      typeof document.startViewTransition === 'function' &&
      !prefersReduced;

    if (canViewTransition) {
      const root = document.documentElement;
      root.setAttribute('data-vt', 'route');
      try {
        const vt = document.startViewTransition(() => {
          applyDomUpdate();
        });
        const finalizeRoute = () => {
          if (root.getAttribute?.('data-vt') === 'route') {
            root.removeAttribute?.('data-vt');
          }
          if (token === this.routeToken) {
            afterRender();
          }
        };
        Promise.resolve(vt?.finished).then(finalizeRoute, finalizeRoute);
        return;
      } catch {
        if (root.getAttribute?.('data-vt') === 'route') {
          root.removeAttribute?.('data-vt');
        }
      }
    }

    applyDomUpdate();
    afterRender();
  }

  bindEvents() {
    document.addEventListener('click', (e) => {
      const skipLink = e.target.closest('.skip-link');
      if (skipLink) {
        e.preventDefault();
        const main = document.getElementById('main-content');
        if (main) {
          main.setAttribute('tabindex', '-1');
          main.focus();
          main.scrollIntoView({ behavior: getScrollBehavior() });
        }
        return;
      }

      const themeToggle = e.target.closest('#btn-theme-toggle');
      if (themeToggle) {
        const currentResolved = storage.getResolvedTheme();
        const nextTheme = currentResolved === 'dark' ? 'light' : 'dark';
        storage.setTheme(nextTheme);
        return;
      }

      const anchor = e.target.closest('a[href="#nasil-calisir"]');
      if (anchor) {
        const landingEl = document.getElementById('nasil-calisir');
        if (landingEl) {
          e.preventDefault();
          landingEl.scrollIntoView({ behavior: getScrollBehavior() });
          history.pushState(null, '', '#nasil-calisir');
        } else {
          window.location.hash = '#nasil-calisir';
        }
      }
    });

    window.addEventListener('themechange', (e) => {
      const isDark = e.detail.resolved === 'dark';
      const btn = document.getElementById('btn-theme-toggle');
      if (btn) {
        btn.classList.remove('is-swapping');
        btn.innerHTML = isDark ? SunIcon({ size: 16 }) : MoonIcon({ size: 16 });
        btn.setAttribute('aria-label', isDark ? 'Açık temaya geç' : 'Koyu temaya geç');
        btn.setAttribute('title', isDark ? 'Açık temaya geç' : 'Koyu temaya geç');
        void btn.offsetWidth;
        btn.classList.add('is-swapping');
        clearTimeout(this._themeSwapTimer);
        this._themeSwapTimer = setTimeout(() => btn.classList.remove('is-swapping'), 280);
        this._themeSwapTimer.unref?.();
      }
    });
  }
}

if (typeof document !== 'undefined' && document.getElementById('app')) {
  new App();
}
