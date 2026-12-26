import { icon } from './icons.js';
import {
  api,
  escapeHtml,
  formatBytes,
  formatCount,
  formatDuration,
} from './util.js';
import {
  emptyLibraryMarkup,
  errorPanelMarkup,
  getConfig,
  getCurrentSettings,
  heroTitleMarkup,
  renderSkeletons,
  safeWatchUrl,
  scrollBehavior,
  setPageMeta,
  thumbMarkup,
  videoCard,
} from './shared.js';
import { FALLBACK_CATEGORIES } from './util.js';
import { getContinueEntries } from './continue-watching.js';

function heroMarkup(settings) {
  const consoleBrand = settings.siteName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'vidnest';
  return `<section class="hero container" aria-labelledby="hero-title">
    <div class="hero__copy">
      <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> ${escapeHtml(settings.tagline)}</p>
      <h1 class="hero__title" id="hero-title">${heroTitleMarkup(settings.heroTitle)}</h1>
      <p class="hero__lead">${escapeHtml(settings.heroLead)}</p>
      <div class="hero__actions">
        <button class="btn btn-primary btn--lg" type="button" id="browse-btn">${icon('play')} Browse the library</button>
        <a class="btn btn-ghost btn--lg" href="/?sort=popular" data-link>${icon('trending')} Trending now</a>
      </div>
      <ul class="hero__points" aria-label="Why watch on ${escapeHtml(settings.siteName)}">
        <li>${icon('zap')} Instant playback</li>
        <li>${icon('play')} Resume-friendly streaming</li>
        <li>${icon('check')} No account needed</li>
      </ul>
    </div>
    <aside class="hero-console" aria-label="Live library statistics">
      <div class="console-bar">
        <span class="console-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="console-title"><span data-console-brand>${escapeHtml(consoleBrand)}</span> <span class="console-slash">/</span> live library</span>
        <span class="console-live"><span class="pulse-dot pulse-dot--green" aria-hidden="true"></span> LIVE</span>
      </div>
      <div class="console-stage" aria-hidden="true">
        <span class="stage-orb stage-orb--one"></span>
        <span class="stage-orb stage-orb--two"></span>
        <div class="stage-frame stage-frame--back"></div>
        <div class="stage-frame stage-frame--mid"></div>
        <div class="stage-frame stage-frame--front">
          <span class="stage-kicker">NOW STREAMING</span>
          <span class="stage-play">${icon('play')}</span>
          <span class="stage-meta"><span>edge · near you</span><span>16:9</span></span>
        </div>
      </div>
      <dl class="console-stats">
        <div class="console-stat"><dt>Videos</dt><dd id="stat-videos">—</dd></div>
        <div class="console-stat"><dt>Total views</dt><dd id="stat-views">—</dd></div>
        <div class="console-stat"><dt>Catalog size</dt><dd id="stat-bytes">—</dd></div>
      </dl>
      <div class="console-pipe" aria-hidden="true">
        <span>${icon('film')} Watch</span><i></i><span>${icon('database')} D1</span><i></i><span>${icon('globe')} Edge</span>
      </div>
    </aside>
  </section>`;
}

function feedMarkup(settings) {
  return `<section class="feed container" id="library" aria-labelledby="feed-title">
    <div class="feed-head">
      <div class="feed-head__copy">
        <p class="eyebrow">The library</p>
        <h2 id="feed-title">Fresh on ${escapeHtml(settings.siteName)}</h2>
        <p class="feed-sub" id="feed-sub">The newest videos in the library.</p>
      </div>
      <div class="sort-control">
        <label for="sort-select">Sort by</label>
        <div class="select-wrap">
          <select id="sort-select">
            <option value="newest">Newest first</option>
            <option value="popular">Most viewed</option>
          </select>
          ${icon('arrowDown', 'select-chevron')}
        </div>
      </div>
    </div>
    <div class="chips" id="category-chips" role="group" aria-label="Filter videos by category"></div>
    <div class="video-grid" id="feed-grid" aria-live="polite" aria-busy="true"></div>
    <div class="feed-footer" id="feed-footer"></div>
  </section>`;
}

// ---------------------------------------------------------------------------
// Continue Watching (saved locally, resolved against the live library)
// ---------------------------------------------------------------------------

function continueCardMarkup(video, entry) {
  const href = escapeHtml(safeWatchUrl(video));
  const percent = Math.max(1, Math.min(100, Math.round((entry.position / entry.duration) * 100)));
  const remaining = Math.max(0, entry.duration - entry.position);
  return `<a class="continue-card" href="${href}" data-link aria-label="Continue watching ${escapeHtml(video.title)} from ${escapeHtml(formatDuration(entry.position))}">
    <div class="continue-card__thumb">
      ${thumbMarkup(video)}
      <span class="continue-card__progress" aria-hidden="true"><span style="width:${percent}%"></span></span>
    </div>
    <div class="continue-card__body">
      <h3 class="continue-card__title">${escapeHtml(video.title)}</h3>
      <p class="continue-card__meta">${icon('play')} Resume at ${escapeHtml(formatDuration(entry.position))} <span class="dot" aria-hidden="true">·</span> ${escapeHtml(formatDuration(remaining))} left</p>
    </div>
  </a>`;
}

function renderContinueWatching(section, isActive) {
  if (!section) return;
  const entries = getContinueEntries();
  if (!entries.length) return;
  const ids = entries.map((entry) => entry.id).join(',');

  api(`/api/videos?ids=${encodeURIComponent(ids)}`)
    .then((data) => {
      if (!isActive()) return;
      const videos = Array.isArray(data?.videos) ? data.videos : [];
      const byId = new Map(videos.map((video) => [video.id, video]));
      const items = entries
        .map((entry) => (byId.has(entry.id) ? continueCardMarkup(byId.get(entry.id), entry) : ''))
        .filter(Boolean);
      if (!items.length) return;
      section.innerHTML = `<div class="continue__head">
          <div>
            <p class="eyebrow">Pick up where you left off</p>
            <h2 id="continue-title">Continue watching</h2>
          </div>
          <span class="continue__hint">${icon('play')} Saved on this device</span>
        </div>
        <div class="continue-grid">${items.join('')}</div>`;
      section.hidden = false;
    })
    .catch(() => {
      /* progress is a convenience; ignore failures */
    });
}

export function renderHome({ root, token, isActive, setActiveNav, setHomeSearch }) {
  const settings = getCurrentSettings();
  const params = new URLSearchParams(window.location.search);
  const initialQ = (params.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const categoryParam = params.get('category') || '';
  const initialCategory = FALLBACK_CATEGORIES.includes(categoryParam) ? categoryParam : '';
  const initialSort = params.get('sort') === 'popular' ? 'popular' : 'newest';

  root.innerHTML = `${heroMarkup(settings)}
    <section class="continue container" id="continue-watching" aria-labelledby="continue-title" hidden></section>
    ${feedMarkup(settings)}`;

  const searchInput = document.getElementById('search-input');
  searchInput.value = initialQ;

  const grid = document.getElementById('feed-grid');
  const footer = document.getElementById('feed-footer');
  const chips = document.getElementById('category-chips');
  const titleEl = document.getElementById('feed-title');
  const subEl = document.getElementById('feed-sub');
  const sortSelect = document.getElementById('sort-select');
  const browseBtn = document.getElementById('browse-btn');

  const view = {
    q: initialQ,
    category: initialCategory,
    sort: initialSort,
    limit: 12,
    offset: 0,
    total: 0,
    requestId: 0,
    categories: FALLBACK_CATEGORIES.slice(),
  };

  sortSelect.value = view.sort;

  function syncActiveNav() {
    setActiveNav(view.sort === 'popular' ? 'trending' : 'home');
  }

  function syncUrl() {
    const next = new URLSearchParams();
    if (view.q) next.set('q', view.q);
    if (view.category) next.set('category', view.category);
    if (view.sort === 'popular') next.set('sort', 'popular');
    const query = next.toString();
    history.replaceState({}, '', query ? `/?${query}` : '/');
  }

  function syncHeading() {
    const brand = getCurrentSettings().siteName;
    if (view.q) {
      titleEl.textContent = `Results for “${view.q}”`;
      subEl.textContent = view.category
        ? `Searching inside ${view.category}.`
        : 'Search results from across the library.';
    } else if (view.category) {
      titleEl.textContent = view.category;
      subEl.textContent = `Every ${view.category} video in the library.`;
    } else if (view.sort === 'popular') {
      titleEl.textContent = 'Trending now';
      subEl.textContent = `The most-watched videos on ${brand} right now.`;
    } else {
      titleEl.textContent = `Fresh on ${brand}`;
      subEl.textContent = 'The newest videos in the library.';
    }

    let pageTitle = `${brand} — ${getCurrentSettings().tagline}`;
    if (view.q) pageTitle = `Search: ${view.q} — ${brand}`;
    else if (view.category) pageTitle = `${view.category} videos — ${brand}`;
    else if (view.sort === 'popular') pageTitle = `Trending videos — ${brand}`;
    setPageMeta(pageTitle);

    document.querySelectorAll('.chip[data-category]').forEach((chip) => {
      const active = (chip.dataset.category || '') === view.category;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
  }

  function renderChips() {
    const categoryButtons = view.categories
      .map((category) => {
        const active = view.category === category;
        return `<button type="button" class="chip${active ? ' is-active' : ''}" data-category="${escapeHtml(category)}" aria-pressed="${active}">${escapeHtml(category)}</button>`;
      })
      .join('');
    const allActive = view.category === '';
    const queryChip = view.q
      ? `<button type="button" class="chip chip--query" data-clear-query aria-label="Clear search ${escapeHtml(view.q)}">${icon('search')} ${escapeHtml(view.q)} ${icon('x')}</button>`
      : '';
    chips.innerHTML = `<button type="button" class="chip${allActive ? ' is-active' : ''}" data-category="" aria-pressed="${allActive}">All</button>${categoryButtons}${queryChip}`;
  }

  function renderFooter() {
    if (view.offset < view.total) {
      footer.innerHTML = `<p class="feed-progress">Showing <strong>${view.offset}</strong> of <strong>${view.total}</strong> videos</p>
        <button type="button" class="btn btn-ghost btn--load" data-load-more>${icon('arrowDown')} Load more</button>`;
      footer.querySelector('[data-load-more]')?.addEventListener('click', () => loadFeed(false));
      return;
    }
    footer.innerHTML =
      view.total > view.limit
        ? `<p class="feed-progress feed-progress--end">${icon('check')} You’re all caught up — ${view.total} videos</p>`
        : '';
  }

  function bindEmptyActions() {
    grid.querySelector('[data-clear-filters]')?.addEventListener('click', () => {
      view.q = '';
      view.category = '';
      searchInput.value = '';
      syncUrl();
      syncHeading();
      renderChips();
      syncActiveNav();
      loadFeed(true);
    });
  }

  async function loadFeed(reset) {
    const requestId = ++view.requestId;
    if (reset) {
      view.offset = 0;
      view.total = 0;
      grid.classList.remove('is-empty');
      grid.setAttribute('aria-busy', 'true');
      grid.innerHTML = renderSkeletons(8);
      footer.innerHTML = '';
    } else {
      const button = footer.querySelector('[data-load-more]');
      if (button) {
        button.disabled = true;
        button.innerHTML = `${icon('retry', 'spin')} Loading…`;
      }
    }

    const query = new URLSearchParams();
    if (view.q) query.set('q', view.q);
    if (view.category) query.set('category', view.category);
    if (view.sort === 'popular') query.set('sort', 'popular');
    query.set('limit', String(view.limit));
    query.set('offset', String(reset ? 0 : view.offset));

    try {
      const data = await api(`/api/videos?${query.toString()}`);
      if (!isActive() || requestId !== view.requestId) return;

      const videos = data.videos || [];
      view.total = Number(data.total) || 0;
      view.offset = (reset ? 0 : view.offset) + videos.length;
      grid.setAttribute('aria-busy', 'false');

      if (reset) {
        if (!videos.length) {
          grid.classList.add('is-empty');
          grid.innerHTML = emptyLibraryMarkup(view);
          bindEmptyActions();
          footer.innerHTML = '';
          return;
        }
        grid.classList.remove('is-empty');
        grid.innerHTML = videos.map(videoCard).join('');
      } else if (videos.length) {
        grid.insertAdjacentHTML('beforeend', videos.map(videoCard).join(''));
      }
      renderFooter();
    } catch (error) {
      if (!isActive() || requestId !== view.requestId) return;
      grid.setAttribute('aria-busy', 'false');
      if (reset) {
        grid.classList.add('is-empty');
        grid.innerHTML = errorPanelMarkup('We couldn’t load the library.', error.message || 'Please check your connection and try again.');
        grid.querySelector('[data-retry-feed]')?.addEventListener('click', () => loadFeed(true));
        footer.innerHTML = '';
      } else {
        footer.innerHTML = `<p class="feed-error">${icon('alert')} ${escapeHtml(error.message || 'Could not load more videos.')}</p>
          <button type="button" class="btn btn-ghost btn--load" data-load-more>${icon('retry')} Try again</button>`;
        footer.querySelector('[data-load-more]')?.addEventListener('click', () => loadFeed(false));
      }
    }
  }

  function applyQuery(value, { syncInput = true } = {}) {
    const next = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (syncInput) searchInput.value = next;
    if (next === view.q) {
      if (syncInput) syncHeading();
      return;
    }
    view.q = next;
    syncUrl();
    syncHeading();
    renderChips();
    loadFeed(true);
  }

  chips.addEventListener('click', (event) => {
    const clear = event.target.closest('[data-clear-query]');
    if (clear) {
      applyQuery('', { syncInput: true });
      searchInput.focus();
      return;
    }
    const chip = event.target.closest('[data-category]');
    if (!chip) return;
    const category = chip.dataset.category || '';
    if (category === view.category) return;
    view.category = category;
    syncUrl();
    syncHeading();
    renderChips();
    loadFeed(true);
  });

  sortSelect.addEventListener('change', () => {
    const nextSort = sortSelect.value === 'popular' ? 'popular' : 'newest';
    if (nextSort === view.sort) return;
    view.sort = nextSort;
    syncUrl();
    syncHeading();
    syncActiveNav();
    loadFeed(true);
  });

  browseBtn.addEventListener('click', () => {
    document.getElementById('library')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  });

  syncHeading();
  renderChips();
  syncActiveNav();
  setHomeSearch(applyQuery);
  renderContinueWatching(document.getElementById('continue-watching'), isActive);
  loadFeed(true);

  // Categories come from the Worker config; keep chips in sync if it differs.
  getConfig()
    .then((config) => {
      if (!isActive() || !Array.isArray(config.categories) || !config.categories.length) return;
      view.categories = config.categories.slice();
      if (view.category && !view.categories.includes(view.category)) {
        view.category = '';
        syncUrl();
        syncHeading();
      }
      renderChips();
    })
    .catch(() => {});

  // Live library stats for the hero console.
  api('/api/stats')
    .then((stats) => {
      if (!isActive()) return;
      const setStat = (id, text, title) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = text;
        el.title = title;
      };
      setStat('stat-videos', formatCount(stats.videos), `${stats.videos} published videos`);
      setStat('stat-views', formatCount(stats.views), `${stats.views} total views`);
      setStat('stat-bytes', stats.bytes ? formatBytes(stats.bytes) : '0 B', `${stats.bytes} bytes stored on R2`);
    })
    .catch(() => {});

  // Keep the token referenced for clarity when debugging in the console.
  void token;
}
