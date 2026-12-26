import { STUDIO_BASE, studioUrl } from './base.js';
import { icon } from '/js/icons.js';
import { applySiteSettings, getCurrentSettings, getSettings, setPageMeta, statePageMarkup } from '/js/shared.js';
import { getCurrentUser, loadSession } from '/js/auth.js';
import { renderAdmin } from './admin.js';

/**
 * Creator Studio entry point.
 *
 * The Worker only ever serves this module (and the studio shell) from the
 * secret ADMIN_PATH to a valid admin session. Everything internal is relative
 * to STUDIO_BASE, so the secret path never appears in the source. Links to the
 * public site are left to the browser as normal full-page navigations.
 */

const VIEWS = {
  '/': 'overview',
  '/videos': 'videos',
  '/upload': 'upload',
  '/settings': 'settings',
};

const root = document.getElementById('main');

let renderToken = 0;
let routeCleanup = null;
let activeUpload = null;

function setRouteCleanup(fn) {
  routeCleanup = typeof fn === 'function' ? fn : null;
}

/**
 * The upload view registers an active upload handle while bytes are flying.
 * `owner` prevents a stale async callback from clearing a newer upload.
 */
function handleUploadActive(handle, owner) {
  if (handle) {
    activeUpload = { ...handle, owner, url: studioUrl('/upload') };
  } else if (owner === undefined || activeUpload?.owner === owner) {
    activeUpload = null;
  }
}

function canLeaveUpload() {
  if (!activeUpload?.isUploading()) return true;
  return window.confirm('An upload is in progress. Leaving this page will cancel it. Leave anyway?');
}

function parseView() {
  let path = window.location.pathname;
  if (path === STUDIO_BASE) path = '/';
  else if (path.startsWith(`${STUDIO_BASE}/`)) path = path.slice(STUDIO_BASE.length);
  else return 'notfound';
  const clean = path.replace(/\/+$/, '') || '/';
  return VIEWS[clean] || 'notfound';
}

function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', url);
  else history.pushState({}, '', url);
  renderRoute({ scroll: true });
}

function renderStudioNotFound(token) {
  const siteName = getCurrentSettings().siteName;
  setPageMeta(`Page not found — Creator Studio — ${siteName}`);
  root.innerHTML = `<div class="studio">${statePageMarkup({
    eyebrow: '404 · Studio page not found',
    titleHtml: 'This studio page took a wrong <em>turn.</em>',
    message: 'The panel page you asked for doesn’t exist. Head back to the overview and pick up from there.',
    iconName: 'film',
    actions: `<a class="btn btn-primary" href="${studioUrl('')}">${icon('arrowLeft')} Back to overview</a>
      <a class="btn btn-ghost" href="/">${icon('globe')} View public site</a>`,
  })}</div>`;
  void token;
}

function renderRoute({ scroll = true } = {}) {
  const token = ++renderToken;
  const cleanup = routeCleanup;
  routeCleanup = null;
  if (cleanup) {
    try {
      cleanup();
    } catch (error) {
      console.error('Studio route cleanup failed:', error);
    }
  }

  const view = parseView();
  if (view === 'notfound') {
    renderStudioNotFound(token);
  } else {
    void renderAdmin({
      root,
      view,
      isActive: () => token === renderToken,
      setCleanup: setRouteCleanup,
      navigate,
      setUploadActive: handleUploadActive,
      rerender: () => renderRoute({ scroll: false }),
    });
  }

  if (scroll) window.scrollTo({ top: 0, behavior: 'auto' });
}

// ---------------------------------------------------------------------------
// Global events
// ---------------------------------------------------------------------------

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link) return;
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  if (link.target && link.target !== '_self') return;
  const href = link.getAttribute('href') || '';
  if (!href || href.startsWith('#')) return;

  const target = new URL(href, window.location.href);
  if (target.origin !== window.location.origin) return;

  const internal = target.pathname === STUDIO_BASE || target.pathname.startsWith(`${STUDIO_BASE}/`);
  // Links to the public site stay ordinary full-page navigations.
  if (!internal) return;

  if (!canLeaveUpload()) {
    event.preventDefault();
    return;
  }
  event.preventDefault();

  const next = target.pathname + target.search;
  const current = window.location.pathname + window.location.search;
  if (next === current) {
    window.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }
  navigate(next);
});

window.addEventListener('popstate', () => {
  if (activeUpload?.isUploading()) {
    const leave = window.confirm('An upload is in progress. Leaving this page will cancel it. Leave anyway?');
    if (!leave) {
      history.pushState({}, '', activeUpload.url || studioUrl('/upload'));
      return;
    }
  }
  renderRoute({ scroll: false });
});

window.addEventListener('beforeunload', (event) => {
  if (activeUpload?.isUploading()) {
    event.preventDefault();
    event.returnValue = '';
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  try {
    const settings = await getSettings();
    applySiteSettings(settings);
  } catch {
    /* keep the defaults already present in the markup */
  }

  // The shell is only served to an admin session, but re-check so a session
  // that ended between the HTML load and this module running is caught.
  await loadSession({ force: true });
  const user = getCurrentUser();
  if (!user || user.role !== 'admin') {
    window.location.replace('/signin');
    return;
  }

  renderRoute({ scroll: false });
}

void boot();
