import { icon } from '/js/icons.js';
import {
  api,
  escapeHtml,
  formatBytes,
  formatCount,
  initials,
  showToast,
  timeAgo,
} from '/js/util.js';
import {
  brandWordMarkup,
  getConfig,
  getCurrentSettings,
  safeWatchUrl,
  setPageMeta,
  studioThumb,
} from '/js/shared.js';
import { studioUrl } from './base.js';
import { renderAdminVideos } from './admin-videos.js';
import { renderAdminSettings } from './admin-settings.js';
import { renderAdminUpload } from './upload-view.js';
import {
  getCurrentUser,
  renderHeaderAuth,
  setAuthNotice,
  setCurrentUser,
  signOut,
} from '/js/auth.js';

/**
 * Creator Studio (CMS) for VidNest.
 *
 * Owner-only panel served by the Worker from the secret ADMIN_PATH. The shell
 * and every studio module are only ever returned to a valid admin session;
 * every studio request rides on the same HttpOnly session cookie and the
 * Worker re-checks the role server-side (guests get 401, normal viewer
 * accounts get 403, disabled studio gets 403 ADMIN_DISABLED).
 *
 * Internal links are built with studioUrl() from ./base.js so this file never
 * knows or hardcodes the secret path.
 */

const BRAND_MARK = `<svg viewBox="0 0 24 24" width="20" height="20"><path d="M9 6.2v11.6a.7.7 0 0 0 1.1.6l8.6-5.8a.7.7 0 0 0 0-1.2L10.1 5.6A.7.7 0 0 0 9 6.2Z" fill="currentColor"/></svg>`;

const NAV_ITEMS = [
  { view: 'overview', href: studioUrl(''), label: 'Overview', icon: 'dashboard' },
  { view: 'videos', href: studioUrl('/videos'), label: 'Videos', icon: 'film' },
  { view: 'upload', href: studioUrl('/upload'), label: 'Upload', icon: 'upload' },
  { view: 'settings', href: studioUrl('/settings'), label: 'Site content', icon: 'settings' },
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function closeStrayDialogs() {
  document.querySelectorAll('dialog.studio-dialog').forEach((dialog) => {
    try {
      dialog.close();
    } catch {
      /* ignore */
    }
    dialog.remove();
  });
  document.body.classList.remove('studio-modal-open');
}

function isSessionError(error) {
  return error?.status === 401 || error?.status === 403 || error?.code === 'ADMIN_DISABLED';
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function renderAdmin({ root, view, isActive, setCleanup, navigate, setUploadActive, rerender }) {
  closeStrayDialogs();

  const cleanups = [];
  const addCleanup = (fn) => {
    if (typeof fn === 'function') cleanups.push(fn);
  };
  const dispose = () => {
    while (cleanups.length) {
      try {
        cleanups.pop()();
      } catch (error) {
        console.error('Studio cleanup failed:', error);
      }
    }
    closeStrayDialogs();
  };
  setCleanup(dispose);

  const settings = getCurrentSettings();

  let config;
  try {
    config = await getConfig();
  } catch (error) {
    if (!isActive()) return;
    renderStudioError({ root, rerender, message: error?.message || 'Could not reach the VidNest API.' });
    return;
  }
  if (!isActive()) return;

  if (!config.adminEnabled) {
    renderLocked({ root });
    return;
  }

  const user = getCurrentUser();
  if (!user || user.role !== 'admin') {
    // Defensive: app.js re-checks the session before mounting the studio.
    rerender();
    return;
  }

  // --- Studio shell ---------------------------------------------------------

  setPageMeta(`Creator Studio — ${settings.siteName}`);
  root.innerHTML = shellMarkup(view, settings, user);

  const outlet = root.querySelector('#studio-outlet');
  const signOutBtn = root.querySelector('[data-signout]');
  let authHandled = false;

  const handleSessionLost = (error) => {
    if (authHandled || !isActive()) return;
    authHandled = true;
    setCurrentUser(null);
    renderHeaderAuth();

    // The owner removed a studio secret or invalidated the door: the panel no
    // longer exists for anyone, so simply go back to the public site.
    if (error?.code === 'ADMIN_DISABLED') {
      setAuthNotice('The Creator Studio was switched off. Sign in again once the owner secrets are restored.');
      window.location.assign('/signin');
      return;
    }

    // Signed in, but the session is no longer an admin session (expired,
    // revoked, or a viewer account): ask for a fresh sign-in. We never put the
    // studio URL in `next`, so the secret path stays out of public history.
    setAuthNotice('Your session ended. Sign in again to continue.');
    window.location.assign('/signin');
  };

  const adminFetch = async (path, options = {}) => {
    try {
      return await api(path, options);
    } catch (error) {
      if (isSessionError(error)) handleSessionLost(error);
      throw error;
    }
  };

  signOutBtn?.addEventListener('click', async () => {
    if (signOutBtn.disabled) return;
    signOutBtn.disabled = true;
    try {
      await signOut();
    } catch (error) {
      signOutBtn.disabled = false;
      showToast(error?.message || 'Could not sign out. Please try again.', 'error');
      return;
    }
    if (!isActive()) return;
    renderHeaderAuth();
    showToast('Signed out.', 'info');
    window.location.assign('/');
  });

  const ctx = {
    outlet,
    isActive,
    adminFetch,
    navigate,
    rerender,
    addCleanup,
    setUploadActive,
    config,
    onAuthRequired: (error) => handleSessionLost(error),
    onUploaded: (video) => {
      if (!isActive()) return;
      void video;
      navigate(studioUrl('/videos'));
    },
  };

  if (view === 'videos') {
    renderAdminVideos(ctx);
  } else if (view === 'upload') {
    renderAdminUpload(ctx);
  } else if (view === 'settings') {
    renderAdminSettings(ctx);
  } else {
    renderOverview(ctx);
  }
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function shellMarkup(view, settings, user) {
  const nav = NAV_ITEMS.map((item) => {
    const active = item.view === view;
    return `<a class="studio-nav__link${active ? ' is-active' : ''}" href="${item.href}" data-link data-studio-nav="${item.view}"${active ? ' aria-current="page"' : ''}>${icon(item.icon)}<span>${item.label}</span></a>`;
  }).join('');
  const ownerName = String(user?.name || 'Site Owner');
  const ownerEmail = String(user?.email || '');

  return `<div class="studio">
    <header class="studio-topbar">
      <div class="studio-topbar__inner">
        <a class="brand studio-brand" href="/" data-link data-brand-link aria-label="${escapeHtml(settings.siteName)} — public site">
          <span class="brand-mark" aria-hidden="true">${BRAND_MARK}</span>
          <span class="brand-word" data-brand-word>${brandWordMarkup(settings.siteName)}</span>
        </a>
        <span class="studio-badge">${icon('sparkles')} <span>Creator Studio</span></span>
        <div class="studio-topbar__actions">
          <span class="studio-owner" title="${escapeHtml(ownerEmail)}">
            <span class="studio-owner__avatar" aria-hidden="true">${escapeHtml(initials(ownerName))}</span>
            <span class="studio-owner__name">${escapeHtml(ownerName)}</span>
          </span>
          <a class="btn btn-ghost btn--sm" href="/" data-link>${icon('globe')} <span>View site</span></a>
          <button class="btn btn-ghost btn--sm" type="button" data-signout>${icon('logOut')} <span>Sign out</span></button>
        </div>
      </div>
    </header>

    <div class="studio-layout">
      <aside class="studio-sidebar">
        <nav class="studio-nav" aria-label="Creator Studio">${nav}</nav>
        <div class="studio-side-card">
          <span class="studio-side-card__icon" aria-hidden="true">${icon('eye')}</span>
          <h2>Visitors only watch</h2>
          <p>The public site is read-only. Everything you publish or change here goes live for viewers straight away.</p>
        </div>
      </aside>
      <section class="studio-main" id="studio-outlet" tabindex="-1" aria-live="off"></section>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Locked / error states
// ---------------------------------------------------------------------------

function renderLocked({ root }) {
  setPageMeta('Creator Studio — Locked');
  root.innerHTML = `<div class="container studio-locked">
    <div class="panel studio-locked__card">
      <span class="studio-locked__icon" aria-hidden="true">${icon('lock')}</span>
      <p class="eyebrow">Creator Studio · Switched off</p>
      <h1 class="page-head__title">The studio is <em>switched off.</em></h1>
      <p class="page-lead">This copy of VidNest is in viewer-only mode. People can browse, watch, sign up and sign in, but nothing can be uploaded or changed until <code>ADMIN_KEY</code>, <code>ADMIN_EMAIL</code> and a valid <code>ADMIN_PATH</code> are all set on the Worker. The hidden panel address stays closed (404) and owner sign-in is refused while any of them is missing.</p>

      <div class="studio-code" aria-label="How to set the owner credentials and secret studio address">
        <div class="studio-code__bar"><span>Terminal</span></div>
<pre><code># Local development — add these lines to .dev.vars
ADMIN_KEY=choose-a-long-private-passphrase
ADMIN_EMAIL=you@example.com
ADMIN_PATH=quiet-harbor-copper-fern

# Production — store them as encrypted Worker secrets
npx wrangler secret put ADMIN_KEY
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_PATH

# Then apply database migrations if you haven’t yet
npm run db:migrate:remote</code></pre>
      </div>

      <ul class="studio-locked__tips">
        <li>${icon('check')} <span><code>ADMIN_EMAIL</code> is the owner sign-in email and <code>ADMIN_KEY</code> is the owner password. Use a long, random passphrase and keep both private.</span></li>
        <li>${icon('check')} <span><code>ADMIN_PATH</code> is the hidden studio address — three to eight lowercase words joined by hyphens (for example <code>quiet-harbor-copper-fern</code>). Only a signed-in admin who knows it can open the panel at <code>/&lt;ADMIN_PATH&gt;</code>; everyone else gets the normal 404 page.</span></li>
        <li>${icon('check')} <span>Sign in through the normal <code>/signin</code> page. When the backend recognises the admin role it reveals and opens the studio automatically; viewer accounts never see the panel link.</span></li>
        <li>${icon('check')} <span>Wrangler does not hot-reload <code>.dev.vars</code> — restart the dev server after editing it.</span></li>
      </ul>

      <div class="studio-locked__actions">
        <button class="btn btn-primary" type="button" data-retry-locked>${icon('retry')} I’ve set it — check again</button>
        <a class="btn btn-ghost" href="/" data-link>${icon('arrowLeft')} Back to the public site</a>
      </div>
    </div>
  </div>`;

  root.querySelector('[data-retry-locked]')?.addEventListener('click', () => window.location.reload());
}

function renderStudioError({ root, rerender, message }) {
  setPageMeta('Creator Studio — Unavailable');
  root.innerHTML = `<div class="container studio-locked">
    <div class="panel studio-locked__card">
      <span class="studio-locked__icon studio-locked__icon--alert" aria-hidden="true">${icon('alert')}</span>
      <p class="eyebrow">Creator Studio</p>
      <h1 class="page-head__title">Something interrupted the <em>signal.</em></h1>
      <p class="page-lead">${escapeHtml(message)}</p>
      <div class="studio-locked__actions">
        <button class="btn btn-primary" type="button" data-retry-studio>${icon('retry')} Try again</button>
        <a class="btn btn-ghost" href="/" data-link>${icon('arrowLeft')} Back to the public site</a>
      </div>
    </div>
  </div>`;
  root.querySelector('[data-retry-studio]')?.addEventListener('click', () => rerender());
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function overviewSkeleton() {
  const stat = `<div class="studio-stat studio-stat--loading" aria-hidden="true">
    <div class="skeleton skeleton--line skeleton--short"></div>
    <div class="skeleton skeleton--line skeleton--title"></div>
    <div class="skeleton skeleton--line skeleton--short"></div>
  </div>`;
  const row = `<div class="studio-mini-row studio-mini-row--skeleton" aria-hidden="true">
    <div class="skeleton studio-mini-row__thumb-skeleton"></div>
    <div class="studio-mini-row__main">
      <div class="skeleton skeleton--line skeleton--title"></div>
      <div class="skeleton skeleton--line skeleton--short"></div>
    </div>
  </div>`;
  const panel = `<section class="panel studio-panel" aria-hidden="true">
    <div class="studio-panel__head">
      <div class="studio-panel__head-skeleton">
        <div class="skeleton skeleton--line skeleton--short"></div>
        <div class="skeleton skeleton--line skeleton--title"></div>
      </div>
    </div>
    <div class="studio-mini-list">${row.repeat(4)}</div>
  </section>`;
  return `<div class="studio-stats">${stat.repeat(4)}</div>
    <div class="studio-overview-grid">${panel.repeat(2)}</div>`;
}

function statsMarkup(stats) {
  const drafts = Number(stats.drafts) || 0;
  const cards = [
    {
      label: 'Published videos',
      value: formatCount(stats.videos),
      note: drafts ? `+ ${drafts} unfinished draft${drafts === 1 ? '' : 's'} in the library` : 'Live on the public site right now',
      icon: 'film',
      tone: 'accent',
    },
    {
      label: 'Total views',
      value: formatCount(stats.views),
      note: 'Counted once per viewing session',
      icon: 'play',
      tone: 'lime',
    },
    {
      label: 'Likes',
      value: formatCount(stats.likes),
      note: 'Hearts from visitors',
      icon: 'heart',
      tone: 'rose',
    },
    {
      label: 'Stored on R2',
      value: stats.bytes ? formatBytes(stats.bytes) : '0 B',
      note: 'Original video files',
      icon: 'database',
      tone: 'blue',
    },
  ];
  return cards
    .map(
      (card) => `<article class="studio-stat studio-stat--${card.tone}">
        <span class="studio-stat__icon" aria-hidden="true">${icon(card.icon)}</span>
        <p class="studio-stat__label">${escapeHtml(card.label)}</p>
        <p class="studio-stat__value">${escapeHtml(card.value)}</p>
        <p class="studio-stat__note">${escapeHtml(card.note)}</p>
      </article>`
    )
    .join('');
}

function overviewRows(videos, emptyText) {
  if (!videos.length) {
    return `<div class="studio-empty studio-empty--compact">${icon('film')}<p>${escapeHtml(emptyText)}</p></div>`;
  }
  return videos
    .map((video) => {
      const href = escapeHtml(safeWatchUrl(video));
      const when = timeAgo(video.createdAt) || 'just now';
      return `<a class="studio-mini-row" href="${href}" data-link aria-label="Watch ${escapeHtml(video.title)}">
        <div class="studio-mini-row__thumb">${studioThumb(video)}</div>
        <div class="studio-mini-row__main">
          <strong>${escapeHtml(video.title)}</strong>
          <span>${escapeHtml(video.category || 'Other')} · ${escapeHtml(when)}</span>
        </div>
        <div class="studio-mini-row__meta">
          <span class="studio-mini-row__views">${icon('play')} ${escapeHtml(formatCount(video.views))}</span>
          ${icon('arrowUpRight', 'studio-mini-row__go')}
        </div>
      </a>`;
    })
    .join('');
}

function overviewBodyMarkup(data) {
  const recent = Array.isArray(data.recent) ? data.recent : [];
  const top = Array.isArray(data.top) ? data.top : [];
  return `<div class="studio-stats">${statsMarkup(data.stats || {})}</div>
    <div class="studio-overview-grid">
      <section class="panel studio-panel" aria-labelledby="recent-heading">
        <header class="studio-panel__head">
          <div>
            <p class="eyebrow">Fresh off the press</p>
            <h2 id="recent-heading">Recently published</h2>
          </div>
          <a class="studio-link" href="${studioUrl('/videos')}">All videos ${icon('arrowRight')}</a>
        </header>
        <div class="studio-mini-list">${overviewRows(recent, 'Nothing published yet. Upload your first video and it will show up here.')}</div>
      </section>

      <section class="panel studio-panel" aria-labelledby="top-heading">
        <header class="studio-panel__head">
          <div>
            <p class="eyebrow">Audience favourites</p>
            <h2 id="top-heading">Most watched</h2>
          </div>
          <a class="studio-link" href="${studioUrl('/videos')}?sort=popular">Full ranking ${icon('arrowRight')}</a>
        </header>
        <div class="studio-mini-list">${overviewRows(top, 'Once visitors start watching, your most-viewed videos will appear here.')}</div>
      </section>
    </div>`;
}

function overviewMarkup(settings) {
  return `<header class="studio-head">
    <div class="studio-head__copy">
      <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> Overview</p>
      <h1 class="studio-title">Here’s how <em>${escapeHtml(settings.siteName)}</em> is doing.</h1>
      <p class="studio-lead">Publish new videos, keep the library tidy and fine-tune the site’s words — all from one place.</p>
    </div>
    <div class="studio-head__actions">
      <button class="btn btn-ghost" type="button" data-refresh-overview>${icon('retry')} <span>Refresh</span></button>
      <a class="btn btn-primary" href="${studioUrl('/upload')}">${icon('upload')} Upload a video</a>
    </div>
  </header>
  <div class="studio-overview" id="overview-body" aria-busy="true">${overviewSkeleton()}</div>`;
}

function renderOverview(ctx) {
  const { outlet, isActive, adminFetch, addCleanup } = ctx;
  const settings = getCurrentSettings();
  outlet.innerHTML = overviewMarkup(settings);

  const state = { disposed: false, loading: false };
  addCleanup(() => {
    state.disposed = true;
  });

  const refreshBtn = outlet.querySelector('[data-refresh-overview]');
  const getBody = () => outlet.querySelector('#overview-body');

  async function load() {
    if (state.loading) return;
    state.loading = true;
    if (refreshBtn) refreshBtn.disabled = true;
    const body = getBody();
    body?.setAttribute('aria-busy', 'true');
    try {
      const data = await adminFetch('/api/admin/overview');
      if (!isActive() || state.disposed) return;
      const current = getBody();
      if (current) {
        current.innerHTML = overviewBodyMarkup(data || {});
        current.setAttribute('aria-busy', 'false');
      }
    } catch (error) {
      if (!isActive() || state.disposed) return;
      if (isSessionError(error)) return;
      const current = getBody();
      if (!current) return;
      current.setAttribute('aria-busy', 'false');
      current.innerHTML = `<div class="empty-state empty-state--error" role="alert">
        <span class="empty-state__icon">${icon('alert')}</span>
        <h3>We couldn’t load your studio overview.</h3>
        <p>${escapeHtml(error?.message || 'Please check your connection and try again.')}</p>
        <button class="btn btn-primary" type="button" data-retry-overview>${icon('retry')} Try again</button>
      </div>`;
      current.querySelector('[data-retry-overview]')?.addEventListener('click', () => {
        const again = getBody();
        if (again) again.innerHTML = overviewSkeleton();
        load();
      });
    } finally {
      state.loading = false;
      if (!state.disposed) {
        if (refreshBtn) refreshBtn.disabled = false;
      }
    }
  }

  refreshBtn?.addEventListener('click', load);
  load();
}
