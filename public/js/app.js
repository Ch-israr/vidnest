import { icon } from './icons.js';
import { showToast } from './util.js';
import {
  applySiteSettings,
  getCurrentSettings,
  getSettings,
  statePageMarkup,
} from './shared.js';
import { renderHome } from './home.js';
import { renderWatch } from './watch.js';
import { renderAuthPage } from './auth-page.js';
import {
  loadSession,
  renderHeaderAuth,
  safeNextPath,
  setAuthNotice,
  signOut,
} from './auth.js';

const main = document.getElementById('main');
const searchForm = document.getElementById('header-search');
const searchInput = document.getElementById('search-input');

let renderToken = 0;
let route = { name: 'home' };
let routeCleanup = null;
let homeSearch = null;
let searchDebounceTimer = null;
let signingOut = false;

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

function setActiveNav(active) {
  document.querySelectorAll('[data-nav]').forEach((element) => {
    const isActive = element.dataset.nav === active;
    element.classList.toggle('is-active', isActive);
    if (isActive) element.setAttribute('aria-current', 'page');
    else element.removeAttribute('aria-current');
  });
}

function setRouteCleanup(fn) {
  routeCleanup = typeof fn === 'function' ? fn : null;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

function parseRoute() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/' || path === '/index.html') return { name: 'home' };
  if (path === '/signin') return { name: 'auth', mode: 'signin' };
  if (path === '/signup') return { name: 'auth', mode: 'signup' };
  const match = /^\/watch\/([A-Za-z0-9]{8,32})$/.exec(path);
  if (match) return { name: 'watch', id: match[1] };
  return { name: 'notfound' };
}

function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', url);
  else history.pushState({}, '', url);
  renderRoute({ scroll: true });
}

function renderNotFound(root, token) {
  const brand = getCurrentSettings().siteName;
  root.innerHTML = statePageMarkup({
    eyebrow: '404 · Page not found',
    titleHtml: 'This page took a wrong <em>turn.</em>',
    message: 'The link may be broken, or the page may have moved. Head back to the library and keep watching.',
    iconName: 'film',
    actions: `<a class="btn btn-primary" href="/" data-link>${icon('arrowLeft')} Back to library</a>
      <a class="btn btn-ghost" href="/?sort=popular" data-link>${icon('trending')} Trending now</a>`,
  });
  document.title = `Page not found — ${brand}`;
  void token;
}

/** Account pages need the freshest session so "already signed in" stays accurate. */
async function openAuth({ route: routeInfo, token, isActive }) {
  main.innerHTML = `<div class="upload-loading" aria-hidden="true"><span class="spinner"></span></div>`;
  await loadSession({ force: true });
  if (!isActive()) return;
  renderHeaderAuth();
  renderAuthPage({ root: main, mode: routeInfo.mode, isActive, navigate });
}

function renderRoute({ scroll = true } = {}) {
  const token = ++renderToken;
  const cleanup = routeCleanup;
  routeCleanup = null;
  if (cleanup) {
    try {
      cleanup();
    } catch (error) {
      console.error('Route cleanup failed:', error);
    }
  }

  homeSearch = null;
  window.clearTimeout(searchDebounceTimer);
  route = parseRoute();

  const isActive = () => token === renderToken;
  const params = new URLSearchParams(window.location.search);

  if (route.name === 'home') {
    searchInput.value = (params.get('q') || '').replace(/\s+/g, ' ').trim();
    setActiveNav(params.get('sort') === 'popular' ? 'trending' : 'home');
    renderHome({
      root: main,
      token,
      isActive,
      setActiveNav,
      setHomeSearch: (fn) => {
        if (isActive()) homeSearch = fn;
      },
    });
  } else if (route.name === 'watch') {
    searchInput.value = '';
    setActiveNav(null);
    renderWatch({
      root: main,
      id: route.id,
      token,
      isActive,
      setCleanup: setRouteCleanup,
      navigate,
    });
  } else if (route.name === 'auth') {
    searchInput.value = '';
    setActiveNav(null);
    void openAuth({ route, token, isActive });
  } else {
    searchInput.value = '';
    setActiveNav(null);
    renderNotFound(main, token);
  }

  if (scroll) window.scrollTo({ top: 0, behavior: 'auto' });
}

// ---------------------------------------------------------------------------
// Global events
// ---------------------------------------------------------------------------

document.addEventListener('click', async (event) => {
  const signoutBtn = event.target.closest('[data-header-signout]');
  if (signoutBtn) {
    event.preventDefault();
    if (signingOut) return;
    signingOut = true;
    try {
      await signOut();
      renderHeaderAuth();
      showToast('Signed out.', 'info');
      if (route.name === 'auth') navigate('/');
    } catch (error) {
      showToast(error?.message || 'Could not sign out. Please try again.', 'error');
    } finally {
      signingOut = false;
    }
    return;
  }

  const switchBtn = event.target.closest('[data-switch-account], [data-auth-switch]');
  if (switchBtn) {
    event.preventDefault();
    if (signingOut) return;
    signingOut = true;
    try {
      await signOut();
      renderHeaderAuth();
      const next = safeNextPath(switchBtn.dataset.next || '');
      const dest = next ? `/signin?next=${encodeURIComponent(next)}` : '/signin';
      setAuthNotice('Signed out. Sign in with the account you want to use.');
      const same = window.location.pathname + window.location.search === dest;
      navigate(dest, { replace: same });
      showToast('Signed out.', 'info');
    } catch (error) {
      showToast(error?.message || 'Could not sign out. Please try again.', 'error');
    } finally {
      signingOut = false;
    }
    return;
  }

  const link = event.target.closest('a[data-link]');
  if (!link) return;
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  const href = link.getAttribute('href');
  if (!href || href.startsWith('#')) return;
  if (link.target && link.target !== '_self') return;

  event.preventDefault();

  const targetUrl = new URL(href, window.location.href);
  const next = targetUrl.pathname + targetUrl.search;
  const current = window.location.pathname + window.location.search;
  if (next === current) {
    if (route.name === 'home') window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  navigate(next);
});

window.addEventListener('popstate', () => {
  renderRoute({ scroll: false });
});

// Header search: filters the library live on the home page, navigates elsewhere.
searchInput.addEventListener('input', () => {
  if (route.name !== 'home' || typeof homeSearch !== 'function') return;
  window.clearTimeout(searchDebounceTimer);
  const value = searchInput.value;
  searchDebounceTimer = window.setTimeout(() => {
    if (route.name === 'home' && typeof homeSearch === 'function') {
      homeSearch(value, { syncInput: false });
    }
  }, 320);
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  window.clearTimeout(searchDebounceTimer);
  const value = searchInput.value.trim();

  if (route.name === 'home' && typeof homeSearch === 'function') {
    homeSearch(value, { syncInput: false });
    searchInput.blur();
    return;
  }

  const next = value ? `/?q=${encodeURIComponent(value)}` : '/';
  const current = window.location.pathname + window.location.search;
  if (next === current) return;
  navigate(next);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
  event.preventDefault();
  searchInput.focus();
  searchInput.select();
});

// If a thumbnail image is missing from storage, reveal the gradient fallback.
document.addEventListener(
  'error',
  (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement && target.classList.contains('thumb-img')) {
      target.classList.add('is-broken');
      target.closest('.thumb')?.classList.add('no-thumb');
    }
  },
  true
);

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

const yearEl = document.getElementById('footer-year');
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('Service worker registration failed:', error?.message || error);
    });
  });
}

async function boot() {
  // Load the editable site copy and the signed-in session once; failures fall
  // back to the built-in text / guest state.
  try {
    const [settings] = await Promise.all([getSettings(), loadSession()]);
    applySiteSettings(settings);
  } catch {
    /* keep the defaults already present in the markup */
  }
  renderHeaderAuth();
  renderRoute({ scroll: false });
}

registerServiceWorker();
void boot();
