import { icon } from '/js/icons.js';
import {
  FALLBACK_CATEGORIES,
  debounce,
  escapeHtml,
  formatBytes,
  formatCount,
  formatDuration,
  showToast,
  timeAgo,
  viewLabel,
} from '/js/util.js';
import { getCurrentSettings, safeWatchUrl, scrollBehavior, setPageMeta, studioThumb } from '/js/shared.js';
import { studioUrl } from './base.js';

const PAGE_SIZE = 8;
const SORTS = ['newest', 'oldest', 'popular', 'title'];
const STATUSES = ['all', 'ready', 'uploading'];

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

function videosMarkup({ categories, q, category, status, sort }) {
  const options = (items, selected) =>
    items
      .map(
        ([value, label]) =>
          `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`
      )
      .join('');

  return `<header class="studio-head">
    <div class="studio-head__copy">
      <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> Library</p>
      <h1 class="studio-title">Every video, <em>under one roof.</em></h1>
      <p class="studio-lead">Edit details, remove videos or check how they’re doing. Published videos appear on the public site straight away — drafts stay hidden until their upload finishes.</p>
    </div>
    <div class="studio-head__actions">
      <a class="btn btn-primary" href="${studioUrl('/upload')}">${icon('upload')} Upload a video</a>
    </div>
  </header>

  <div class="studio-toolbar panel" role="search" aria-label="Filter videos">
    <label class="studio-search" for="videos-search">
      <span class="studio-search__icon" aria-hidden="true">${icon('search')}</span>
      <input id="videos-search" type="search" placeholder="Search title, creator, tag…" aria-label="Search videos" maxlength="100" autocomplete="off" value="${escapeHtml(q)}">
    </label>
    <div class="studio-toolbar__filters">
      <div class="select-wrap">
        <select id="videos-category" aria-label="Filter by category">${options(
          [['', 'All categories'], ...categories.map((item) => [item, item])],
          category
        )}</select>
        ${icon('arrowDown', 'select-chevron')}
      </div>
      <div class="select-wrap">
        <select id="videos-status" aria-label="Filter by status">${options(
          [
            ['all', 'All statuses'],
            ['ready', 'Published'],
            ['uploading', 'Drafts'],
          ],
          status
        )}</select>
        ${icon('arrowDown', 'select-chevron')}
      </div>
      <div class="select-wrap">
        <select id="videos-sort" aria-label="Sort videos">${options(
          [
            ['newest', 'Newest first'],
            ['oldest', 'Oldest first'],
            ['popular', 'Most viewed'],
            ['title', 'Title A–Z'],
          ],
          sort
        )}</select>
        ${icon('arrowDown', 'select-chevron')}
      </div>
    </div>
  </div>

  <p class="studio-count" id="videos-count" role="status" aria-live="polite"></p>
  <div class="studio-video-list" id="videos-list" aria-busy="true"></div>
  <nav class="studio-pager" id="videos-pager" aria-label="Video list pages"></nav>`;
}

function skeletonRows(count) {
  return Array.from({ length: count })
    .map(
      () => `<div class="studio-video studio-video--skeleton" aria-hidden="true">
        <div class="skeleton studio-video__thumb-skeleton"></div>
        <div class="studio-video__info">
          <div class="skeleton skeleton--line skeleton--title"></div>
          <div class="skeleton skeleton--line skeleton--short"></div>
        </div>
        <div class="studio-video__actions">
          <div class="skeleton studio-video__pill-skeleton"></div>
        </div>
      </div>`
    )
    .join('');
}

function videoRowMarkup(video) {
  const ready = video.status !== 'uploading';
  const href = escapeHtml(safeWatchUrl(video));
  const title = escapeHtml(video.title);

  const metaBits = [
    video.creator || 'Anonymous',
    video.category || 'Other',
    video.durationSeconds ? formatDuration(video.durationSeconds) : '',
    formatBytes(video.sizeBytes),
  ]
    .filter(Boolean)
    .map((bit) => escapeHtml(bit))
    .join(' · ');

  const statsBits = ready
    ? `${viewLabel(video.views)} · ${formatCount(video.likes)} ${Number(video.likes) === 1 ? 'like' : 'likes'} · ${timeAgo(video.createdAt) || 'just now'}`
    : `Upload started ${timeAgo(video.uploadedAt || video.createdAt) || 'just now'} — not visible to visitors yet`;

  const tags =
    Array.isArray(video.tags) && video.tags.length
      ? `<span class="studio-video__tags">${video.tags
          .slice(0, 4)
          .map((tag) => `#${escapeHtml(tag)}`)
          .join(' ')}</span>`
      : '';

  return `<article class="studio-video${ready ? '' : ' is-draft'}" data-video-id="${escapeHtml(video.id)}">
    <div class="studio-video__thumb">${studioThumb(video)}</div>
    <div class="studio-video__info">
      <div class="studio-video__title-row">
        <h3 class="studio-video__title">${title}</h3>
        ${ready ? '<span class="studio-pill studio-pill--live">Published</span>' : '<span class="studio-pill studio-pill--draft">Draft</span>'}
      </div>
      <p class="studio-video__meta">${metaBits}</p>
      <p class="studio-video__sub">${escapeHtml(statsBits)}</p>
      ${tags}
    </div>
    <div class="studio-video__actions">
      ${ready ? `<a class="btn btn-ghost btn--sm" href="${href}" data-link title="Watch on the public site">${icon('play')} <span>Watch</span></a>` : ''}
      <button class="btn btn-ghost btn--sm" type="button" data-edit-video="${escapeHtml(video.id)}">${icon('edit')} <span>Edit</span></button>
      <button class="studio-icon-btn studio-icon-btn--danger" type="button" data-delete-video="${escapeHtml(video.id)}" aria-label="Delete ${title}" title="Delete video">${icon('trash')}</button>
    </div>
  </article>`;
}

// ---------------------------------------------------------------------------
// Dialogs: shared helpers
// ---------------------------------------------------------------------------

function createDialog(html) {
  const holder = document.createElement('div');
  holder.innerHTML = html.trim();
  const dialog = holder.firstElementChild;
  document.body.appendChild(dialog);
  return dialog;
}

function mountDialog(dialog, state) {
  document.body.classList.add('studio-modal-open');
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (!document.querySelector('dialog.studio-dialog')) {
      document.body.classList.remove('studio-modal-open');
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (state.busy) event.preventDefault();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && !state.busy) dialog.close('cancel');
  });
  dialog.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!state.busy) dialog.close('cancel');
    });
  });
  dialog.showModal();
}

function showDialogError(errorEl, message) {
  errorEl.innerHTML = `${icon('alert')}<span></span>`;
  errorEl.querySelector('span').textContent = message;
  errorEl.hidden = false;
}

function hideDialogError(errorEl) {
  errorEl.hidden = true;
  errorEl.replaceChildren();
}

function isAuthError(error) {
  return error?.status === 401 || error?.status === 403 || error?.code === 'ADMIN_DISABLED';
}

function plainText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Edit dialog
// ---------------------------------------------------------------------------

export function openEditVideo(video, { adminFetch, config, onSaved }) {
  const categories = Array.isArray(config.categories) && config.categories.length ? config.categories : FALLBACK_CATEGORIES;
  const categoryOptions = categories
    .map(
      (category) =>
        `<option value="${escapeHtml(category)}"${category === (video.category || 'Other') ? ' selected' : ''}>${escapeHtml(category)}</option>`
    )
    .join('');
  const tagsValue = Array.isArray(video.tags) ? video.tags.join(', ') : '';

  const dialog = createDialog(`<dialog class="studio-dialog" aria-labelledby="edit-dialog-title">
    <form class="studio-dialog__form" id="edit-video-form" novalidate>
      <header class="studio-dialog__head">
        <div>
          <p class="eyebrow">Edit video</p>
          <h2 id="edit-dialog-title">Update the details</h2>
        </div>
        <button class="studio-icon-btn" type="button" data-close-dialog aria-label="Close dialog">${icon('x')}</button>
      </header>

      <div class="studio-dialog__body">
        <div class="studio-dialog__preview">
          <div class="studio-dialog__thumb">${studioThumb(video)}</div>
          <div class="studio-dialog__file">
            <strong>${escapeHtml(video.filename || 'video')}</strong>
            <span>${escapeHtml(formatBytes(video.sizeBytes))}${video.durationSeconds ? ` · ${escapeHtml(formatDuration(video.durationSeconds))}` : ''}${video.width && video.height ? ` · ${video.width} × ${video.height}` : ''}</span>
          </div>
        </div>

        <div class="form-grid studio-dialog__grid">
          <div class="field field--full">
            <label for="edit-title">Title <span class="req" aria-hidden="true">*</span></label>
            <input id="edit-title" name="title" type="text" maxlength="${config.maxTitleLength}" value="${escapeHtml(video.title)}" autocomplete="off" required>
            <div class="field-meta"><span>Shown on the library card and the watch page.</span><span><span data-edit-count="title">0</span>/${config.maxTitleLength}</span></div>
          </div>

          <div class="field">
            <label for="edit-creator">Creator</label>
            <input id="edit-creator" name="creator" type="text" maxlength="${config.maxCreatorLength}" value="${escapeHtml(video.creator || '')}" placeholder="Anonymous" autocomplete="off">
          </div>

          <div class="field">
            <label for="edit-category">Category</label>
            <div class="select-wrap">
              <select id="edit-category" name="category">${categoryOptions}</select>
              ${icon('arrowDown', 'select-chevron')}
            </div>
          </div>

          <div class="field field--full">
            <label for="edit-description">Description</label>
            <textarea id="edit-description" name="description" rows="4" maxlength="${config.maxDescriptionLength}" placeholder="Tell viewers what this video is about…">${escapeHtml(video.description || '')}</textarea>
            <div class="field-meta"><span>Optional — shown below the player.</span><span><span data-edit-count="description">0</span>/${config.maxDescriptionLength}</span></div>
          </div>

          <div class="field field--full">
            <label for="edit-tags">Tags</label>
            <input id="edit-tags" name="tags" type="text" maxlength="200" value="${escapeHtml(tagsValue)}" placeholder="travel, sunset, timelapse" autocomplete="off">
            <div class="field-meta"><span>Comma separated, up to ${config.maxTags} tags — they power search.</span></div>
          </div>
        </div>

        <div class="form-error" id="edit-error" role="alert" hidden></div>
      </div>

      <footer class="studio-dialog__foot">
        <button class="btn btn-ghost" type="button" data-close-dialog>Cancel</button>
        <button class="btn btn-primary" type="submit" id="edit-save">${icon('check')} <span>Save changes</span></button>
      </footer>
    </form>
  </dialog>`);

  const form = dialog.querySelector('#edit-video-form');
  const titleInput = dialog.querySelector('#edit-title');
  const creatorInput = dialog.querySelector('#edit-creator');
  const categorySelect = dialog.querySelector('#edit-category');
  const descriptionInput = dialog.querySelector('#edit-description');
  const tagsInput = dialog.querySelector('#edit-tags');
  const errorEl = dialog.querySelector('#edit-error');
  const saveBtn = dialog.querySelector('#edit-save');
  const state = { busy: false };

  const syncCounters = () => {
    const titleCount = dialog.querySelector('[data-edit-count="title"]');
    const descCount = dialog.querySelector('[data-edit-count="description"]');
    if (titleCount) titleCount.textContent = String(titleInput.value.length);
    if (descCount) descCount.textContent = String(descriptionInput.value.length);
  };
  syncCounters();

  [titleInput, creatorInput, descriptionInput, tagsInput].forEach((input) => {
    input.addEventListener('input', () => {
      if (!errorEl.hidden) hideDialogError(errorEl);
      syncCounters();
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.busy) return;
    hideDialogError(errorEl);

    const title = plainText(titleInput.value);
    if (!title) {
      showDialogError(errorEl, 'Give this video a title before saving.');
      titleInput.focus();
      return;
    }
    const description = descriptionInput.value.replace(/\r\n?/g, '\n').trim();
    const creator = plainText(creatorInput.value);
    const category = categories.includes(categorySelect.value) ? categorySelect.value : 'Other';
    const tags = tagsInput.value;

    state.busy = true;
    saveBtn.disabled = true;
    const original = saveBtn.innerHTML;
    saveBtn.innerHTML = `<span class="spinner spinner--sm" aria-hidden="true"></span><span>Saving…</span>`;

    try {
      const result = await adminFetch(`/api/admin/videos/${encodeURIComponent(video.id)}`, {
        method: 'PATCH',
        body: { title, description, creator, category, tags },
      });
      const updated = result?.video;
      if (!updated) throw new Error('The worker didn’t return the updated video.');
      state.busy = false;
      showToast('Video details saved.', 'success');
      dialog.close();
      if (typeof onSaved === 'function') onSaved(updated);
    } catch (error) {
      if (isAuthError(error)) {
        state.busy = false;
        if (dialog.isConnected) dialog.close();
        return;
      }
      state.busy = false;
      saveBtn.disabled = false;
      saveBtn.innerHTML = original;
      showDialogError(errorEl, error?.message || 'Could not save the changes. Please try again.');
    }
  });

  mountDialog(dialog, state);
  titleInput.focus({ preventScroll: true });
  titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
}

// ---------------------------------------------------------------------------
// Delete dialog
// ---------------------------------------------------------------------------

export function openDeleteVideo(video, { adminFetch, onDeleted }) {
  const ready = video.status !== 'uploading';
  const facts = [
    video.creator || 'Anonymous',
    formatBytes(video.sizeBytes),
    ready ? viewLabel(video.views) : 'Draft — not visible to visitors',
  ]
    .map((fact) => escapeHtml(fact))
    .join(' · ');

  const dialog = createDialog(`<dialog class="studio-dialog studio-dialog--danger" aria-labelledby="delete-dialog-title">
    <div class="studio-dialog__form">
      <header class="studio-dialog__head">
        <div class="studio-dialog__danger-head">
          <span class="studio-dialog__danger-icon" aria-hidden="true">${icon('trash')}</span>
          <div>
            <p class="eyebrow">Delete video</p>
            <h2 id="delete-dialog-title">Remove this video permanently?</h2>
          </div>
        </div>
        <button class="studio-icon-btn" type="button" data-close-dialog aria-label="Close dialog">${icon('x')}</button>
      </header>

      <div class="studio-dialog__body">
        <div class="studio-confirm-video">
          <div class="studio-confirm-video__thumb">${studioThumb(video)}</div>
          <div class="studio-confirm-video__text">
            <strong>${escapeHtml(video.title)}</strong>
            <span>${facts}</span>
          </div>
        </div>
        <p class="studio-confirm-text">“${escapeHtml(video.title)}” disappears from the public site straight away. The file in Cloudflare R2${video.thumbnailUrl ? ' and its cover image are' : ' is'} deleted for good — <strong>this can’t be undone.</strong></p>
        <div class="form-error" id="delete-error" role="alert" hidden></div>
      </div>

      <footer class="studio-dialog__foot">
        <button class="btn btn-ghost" type="button" data-close-dialog>Keep video</button>
        <button class="btn btn-danger" type="button" id="confirm-delete-btn">${icon('trash')} <span>Delete forever</span></button>
      </footer>
    </div>
  </dialog>`);

  const errorEl = dialog.querySelector('#delete-error');
  const confirmBtn = dialog.querySelector('#confirm-delete-btn');
  const state = { busy: false };

  confirmBtn.addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true;
    hideDialogError(errorEl);
    confirmBtn.disabled = true;
    dialog.querySelectorAll('[data-close-dialog]').forEach((button) => {
      button.disabled = true;
    });
    const original = confirmBtn.innerHTML;
    confirmBtn.innerHTML = `<span class="spinner spinner--sm" aria-hidden="true"></span><span>Deleting…</span>`;

    try {
      await adminFetch(`/api/admin/videos/${encodeURIComponent(video.id)}`, { method: 'DELETE' });
      state.busy = false;
      showToast(ready ? 'Video deleted — it’s off the site.' : 'Draft removed.', 'success');
      dialog.close();
      if (typeof onDeleted === 'function') onDeleted(video);
    } catch (error) {
      if (isAuthError(error)) {
        state.busy = false;
        if (dialog.isConnected) dialog.close();
        return;
      }
      state.busy = false;
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = original;
      dialog.querySelectorAll('[data-close-dialog]').forEach((button) => {
        button.disabled = false;
      });
      showDialogError(errorEl, error?.message || 'Could not delete this video. Please try again.');
    }
  });

  mountDialog(dialog, state);
  dialog.querySelector('[data-close-dialog]')?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Videos view
// ---------------------------------------------------------------------------

export function renderAdminVideos(ctx) {
  const { outlet, isActive, adminFetch, addCleanup, config } = ctx;
  setPageMeta(`Videos — Creator Studio — ${getCurrentSettings().siteName}`);

  const categories =
    Array.isArray(config.categories) && config.categories.length ? config.categories.slice() : FALLBACK_CATEGORIES.slice();

  const params = new URLSearchParams(window.location.search);
  const qParam = (params.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const categoryParam = params.get('category') || '';
  const statusParam = params.get('status') || 'all';
  const sortParam = params.get('sort') || 'newest';

  outlet.innerHTML = videosMarkup({
    categories,
    q: qParam,
    category: categories.includes(categoryParam) ? categoryParam : '',
    status: STATUSES.includes(statusParam) ? statusParam : 'all',
    sort: SORTS.includes(sortParam) ? sortParam : 'newest',
  });

  const list = outlet.querySelector('#videos-list');
  const countEl = outlet.querySelector('#videos-count');
  const pager = outlet.querySelector('#videos-pager');
  const searchInput = outlet.querySelector('#videos-search');
  const categorySelect = outlet.querySelector('#videos-category');
  const statusSelect = outlet.querySelector('#videos-status');
  const sortSelect = outlet.querySelector('#videos-sort');

  const state = {
    q: searchInput.value.replace(/\s+/g, ' ').trim(),
    category: categorySelect.value || '',
    status: statusSelect.value || 'all',
    sort: sortSelect.value || 'newest',
    offset: 0,
    total: 0,
    limit: PAGE_SIZE,
    videos: [],
    requestId: 0,
    disposed: false,
  };

  addCleanup(() => {
    state.disposed = true;
    state.requestId += 1;
    liveSearch.cancel();
  });

  const hasFilters = () => Boolean(state.q || state.category || state.status !== 'all');

  function syncUrl() {
    const next = new URLSearchParams();
    if (state.q) next.set('q', state.q);
    if (state.category) next.set('category', state.category);
    if (state.status !== 'all') next.set('status', state.status);
    if (state.sort !== 'newest') next.set('sort', state.sort);
    const query = next.toString();
    history.replaceState({}, '', query ? `${studioUrl('/videos')}?${query}` : studioUrl('/videos'));
  }

  function updateCount() {
    if (!state.total) {
      countEl.textContent = hasFilters() ? 'No videos match the current filters.' : 'No videos in the library yet.';
      return;
    }
    const start = state.offset + 1;
    const end = state.offset + state.videos.length;
    countEl.textContent = `Showing ${start}–${end} of ${state.total} ${state.total === 1 ? 'video' : 'videos'}`;
  }

  function renderPager() {
    const pageCount = Math.max(1, Math.ceil(state.total / state.limit));
    const page = Math.floor(state.offset / state.limit) + 1;
    if (pageCount <= 1) {
      pager.innerHTML = '';
      return;
    }
    pager.innerHTML = `<button class="btn btn-ghost btn--sm" type="button" data-page-prev${page <= 1 ? ' disabled' : ''}>${icon('arrowLeft')} <span>Previous</span></button>
      <span class="studio-pager__label">Page ${page} of ${pageCount}</span>
      <button class="btn btn-ghost btn--sm" type="button" data-page-next${page >= pageCount ? ' disabled' : ''}><span>Next</span> ${icon('arrowRight')}</button>`;
  }

  function renderList() {
    list.setAttribute('aria-busy', 'false');
    updateCount();

    if (!state.videos.length) {
      if (hasFilters()) {
        list.innerHTML = `<div class="empty-state">
          <span class="empty-state__icon">${icon('search')}</span>
          <h3>No videos match those filters</h3>
          <p>Try a different keyword, category or status — or clear the filters to see the whole library again.</p>
          <div class="empty-actions">
            <button class="btn btn-ghost" type="button" data-clear-video-filters>${icon('x')} Clear filters</button>
          </div>
        </div>`;
        list.querySelector('[data-clear-video-filters]')?.addEventListener('click', clearFilters);
      } else {
        list.innerHTML = `<div class="empty-state">
          <span class="empty-state__icon">${icon('film')}</span>
          <h3>Your library is waiting for its first video</h3>
          <p>Upload an MP4, WebM or MOV file and it appears here — and on the public site — the moment it finishes.</p>
          <div class="empty-actions">
            <a class="btn btn-primary" href="${studioUrl('/upload')}">${icon('upload')} Upload your first video</a>
          </div>
        </div>`;
      }
      pager.innerHTML = '';
      return;
    }

    list.innerHTML = state.videos.map(videoRowMarkup).join('');
    renderPager();
  }

  async function loadList() {
    const requestId = ++state.requestId;
    list.setAttribute('aria-busy', 'true');
    list.innerHTML = skeletonRows(4);
    countEl.textContent = 'Loading videos…';
    pager.innerHTML = '';

    const query = new URLSearchParams();
    if (state.q) query.set('q', state.q);
    if (state.category) query.set('category', state.category);
    if (state.status !== 'all') query.set('status', state.status);
    if (state.sort !== 'newest') query.set('sort', state.sort);
    query.set('limit', String(state.limit));
    query.set('offset', String(state.offset));

    try {
      const data = await adminFetch(`/api/admin/videos?${query.toString()}`);
      if (!isActive() || state.disposed || requestId !== state.requestId) return;

      state.videos = Array.isArray(data?.videos) ? data.videos : [];
      state.total = Number(data?.total) || 0;

      // The current page can end up past the last page after deletions.
      if (!state.videos.length && state.total > 0 && state.offset > 0) {
        state.offset = Math.max(0, Math.floor((state.total - 1) / state.limit) * state.limit);
        await loadList();
        return;
      }
      renderList();
    } catch (error) {
      if (!isActive() || state.disposed || requestId !== state.requestId) return;
      if (isAuthError(error)) return;
      list.setAttribute('aria-busy', 'false');
      countEl.textContent = '';
      pager.innerHTML = '';
      list.innerHTML = `<div class="empty-state empty-state--error" role="alert">
        <span class="empty-state__icon">${icon('alert')}</span>
        <h3>We couldn’t load the library.</h3>
        <p>${escapeHtml(error?.message || 'Please check your connection and try again.')}</p>
        <button class="btn btn-primary" type="button" data-retry-videos>${icon('retry')} Try again</button>
      </div>`;
      list.querySelector('[data-retry-videos]')?.addEventListener('click', loadList);
    }
  }

  function clearFilters() {
    state.q = '';
    state.category = '';
    state.status = 'all';
    state.sort = 'newest';
    state.offset = 0;
    searchInput.value = '';
    categorySelect.value = '';
    statusSelect.value = 'all';
    sortSelect.value = 'newest';
    liveSearch.cancel();
    syncUrl();
    loadList();
  }

  const liveSearch = debounce(() => {
    const next = searchInput.value.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (next === state.q) return;
    state.q = next;
    state.offset = 0;
    syncUrl();
    loadList();
  }, 320);

  searchInput.addEventListener('input', liveSearch);
  searchInput.addEventListener('search', () => {
    if (searchInput.value === '' && state.q !== '') {
      liveSearch.cancel();
      state.q = '';
      state.offset = 0;
      syncUrl();
      loadList();
    }
  });

  categorySelect.addEventListener('change', () => {
    const next = categories.includes(categorySelect.value) ? categorySelect.value : '';
    if (next === state.category) return;
    state.category = next;
    state.offset = 0;
    syncUrl();
    loadList();
  });

  statusSelect.addEventListener('change', () => {
    const next = STATUSES.includes(statusSelect.value) ? statusSelect.value : 'all';
    if (next === state.status) return;
    state.status = next;
    state.offset = 0;
    syncUrl();
    loadList();
  });

  sortSelect.addEventListener('change', () => {
    const next = SORTS.includes(sortSelect.value) ? sortSelect.value : 'newest';
    if (next === state.sort) return;
    state.sort = next;
    state.offset = 0;
    syncUrl();
    loadList();
  });

  pager.addEventListener('click', (event) => {
    const prev = event.target.closest('[data-page-prev]');
    const next = event.target.closest('[data-page-next]');
    if (!prev && !next) return;
    const pageCount = Math.max(1, Math.ceil(state.total / state.limit));
    const page = Math.floor(state.offset / state.limit) + 1;
    const targetPage = prev ? page - 1 : page + 1;
    if (targetPage < 1 || targetPage > pageCount) return;
    state.offset = (targetPage - 1) * state.limit;
    loadList();
    list.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  });

  list.addEventListener('click', (event) => {
    const editBtn = event.target.closest('[data-edit-video]');
    if (editBtn) {
      const video = state.videos.find((item) => item.id === editBtn.dataset.editVideo);
      if (!video) return;
      openEditVideo(video, {
        adminFetch,
        config,
        onSaved: (updated) => {
          if (!isActive() || state.disposed) return;
          const index = state.videos.findIndex((item) => item.id === updated.id);
          if (index !== -1) state.videos[index] = updated;
          renderList();
        },
      });
      return;
    }

    const deleteBtn = event.target.closest('[data-delete-video]');
    if (deleteBtn) {
      const video = state.videos.find((item) => item.id === deleteBtn.dataset.deleteVideo);
      if (!video) return;
      openDeleteVideo(video, {
        adminFetch,
        onDeleted: (deleted) => {
          if (!isActive() || state.disposed) return;
          state.videos = state.videos.filter((item) => item.id !== deleted.id);
          state.total = Math.max(0, state.total - 1);
          // Re-fetch so the page fills up from the next page if one exists.
          loadList();
        },
      });
    }
  });

  loadList();
}
