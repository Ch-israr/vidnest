import { icon } from './icons.js';
import {
  api,
  copyText,
  escapeHtml,
  formatBytes,
  formatCount,
  formatDate,
  formatDuration,
  gradientClass,
  initials,
  showToast,
  storageGet,
  storageRemove,
  storageSet,
  viewLabel,
} from './util.js';
import {
  compactCard,
  compactSkeletons,
  getCurrentSettings,
  safeWatchUrl,
  setPageMeta,
  statePageMarkup,
} from './shared.js';
import {
  clearContinueProgress,
  getContinueProgress,
  saveContinueProgress,
} from './continue-watching.js';

const brandName = () => getCurrentSettings().siteName;

function watchSkeletonMarkup() {
  return `<div class="container watch-page">
    <div class="skeleton skeleton--crumb"></div>
    <div class="watch-layout">
      <div class="watch-main">
        <div class="skeleton skeleton--player"></div>
        <div class="skeleton skeleton--line skeleton--watch-title"></div>
        <div class="skeleton skeleton--line skeleton--short"></div>
        <div class="skeleton skeleton--block"></div>
      </div>
      <aside class="watch-aside" aria-hidden="true">
        <div class="aside-head"><h2>Up next</h2></div>
        ${compactSkeletons(4)}
      </aside>
    </div>
  </div>`;
}

function renderWatchState({ root, id, token, isActive, setCleanup, navigate, eyebrow, titleHtml, message, pageTitle, actions = '', iconName = '' }) {
  root.innerHTML = statePageMarkup({ eyebrow, titleHtml, message, actions, iconName });
  setPageMeta(pageTitle);
  setCleanup(null);
  root.querySelector('#watch-retry')?.addEventListener('click', () => {
    renderWatch({ root, id, token, isActive, setCleanup, navigate });
  });
}

function watchMarkup(video, related) {
  const id = encodeURIComponent(video.id);
  const streamUrl = video.streamUrl || `/api/videos/${id}/stream`;
  const categoryHref = `/?category=${encodeURIComponent(video.category || 'Other')}`;
  const hasTags = Array.isArray(video.tags) && video.tags.length > 0;
  const hasDescription = Boolean(video.description && video.description.trim());

  const tagsMarkup = hasTags
    ? `<div class="tag-list" aria-label="Tags">${video.tags
        .map(
          (tag) =>
            `<a class="tag-chip" href="/?q=${encodeURIComponent(tag)}" data-link>#${escapeHtml(tag)}</a>`
        )
        .join('')}</div>`
    : '';

  const descriptionMarkup = hasDescription
    ? `<div class="description-body is-collapsed" id="description-body">${escapeHtml(video.description)}</div>
       <button class="text-btn" type="button" id="desc-toggle" aria-expanded="false" hidden>Show more ${icon('arrowDown')}</button>`
    : `<p class="description-empty">No description was added for this video.</p>`;

  const relatedMarkup = related.length
    ? related.map(compactCard).join('')
    : `<div class="aside-empty">${icon('film')}<p>More videos will show up here as the library grows.</p></div>`;

  const resolution = video.width && video.height ? `${video.width} × ${video.height}` : '—';

  return `<div class="container watch-page">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a class="back-link" href="/" data-link>${icon('arrowLeft')} Library</a>
      <span class="crumb-sep" aria-hidden="true">/</span>
      <span class="crumb-current">${escapeHtml(video.category || 'Other')}</span>
    </nav>

    <div class="watch-layout">
      <div class="watch-main">
        <div class="player-card" id="player-card">
          <video
            id="player"
            class="player"
            controls
            playsinline
            preload="metadata"
            ${video.thumbnailUrl ? `poster="${escapeHtml(video.thumbnailUrl)}"` : ''}
            src="${escapeHtml(streamUrl)}"
          >
            Your browser doesn’t support HTML video. <a href="${escapeHtml(streamUrl)}">Open the video file</a> instead.
          </video>
          <div class="player-loader" id="player-loader" aria-hidden="true">
            <span class="spinner"></span>
            <span>Loading video…</span>
          </div>
          <div class="player-error" id="player-error" hidden>
            ${icon('alert')}
            <strong>This video couldn’t be played here.</strong>
            <p>Your browser may not support this file’s codec. Try another browser, or open the original file directly.</p>
            <a class="btn btn-ghost btn--sm" href="${escapeHtml(streamUrl)}" target="_blank" rel="noopener">Open video file ${icon('arrowUpRight')}</a>
          </div>
        </div>

        <header class="watch-header">
          <div class="watch-kicker">
            <a class="category-badge" href="${categoryHref}" data-link>${escapeHtml(video.category || 'Other')}</a>
            <span class="watch-date">Published ${escapeHtml(formatDate(video.createdAt))}</span>
          </div>
          <h1 class="watch-title">${escapeHtml(video.title)}</h1>
          <div class="watch-bar">
            <div class="creator-chip">
              <span class="avatar ${gradientClass(video.creator)}" aria-hidden="true">${escapeHtml(initials(video.creator))}</span>
              <div class="creator-chip__text">
                <strong>${escapeHtml(video.creator || 'Anonymous')}</strong>
                <span id="watch-views">${escapeHtml(viewLabel(video.views))}</span>
              </div>
            </div>
            <div class="watch-actions">
              <button class="action-btn" type="button" id="like-btn" aria-pressed="false" aria-label="Like this video">
                ${icon('heart')}<span id="like-label">Like</span><span class="action-count" id="like-count">${escapeHtml(formatCount(video.likes))}</span>
              </button>
              <button class="action-btn" type="button" id="share-btn" aria-label="Share this video">
                ${icon('share')}<span>Share</span>
              </button>
            </div>
          </div>
        </header>

        <section class="panel description-card" aria-label="About this video">
          <div class="description-top">
            <h2>Description</h2>
            ${tagsMarkup}
          </div>
          ${descriptionMarkup}
        </section>

        <details class="tech-details">
          <summary>${icon('info')} <span>File &amp; stream details</span> ${icon('arrowDown', 'details-chevron')}</summary>
          <dl class="tech-grid">
            <div><dt>File</dt><dd>${escapeHtml(video.filename || 'video')}</dd></div>
            <div><dt>Type</dt><dd>${escapeHtml(video.mimeType || '—')}</dd></div>
            <div><dt>Size</dt><dd>${escapeHtml(formatBytes(video.sizeBytes))}</dd></div>
            <div><dt>Duration</dt><dd>${video.durationSeconds ? escapeHtml(formatDuration(video.durationSeconds)) : '—'}</dd></div>
            <div><dt>Resolution</dt><dd>${escapeHtml(resolution)}</dd></div>
            <div><dt>Storage</dt><dd>Cloudflare R2 · range streaming</dd></div>
          </dl>
        </details>
      </div>

      <aside class="watch-aside" aria-label="More videos">
        <div class="aside-head">
          <h2>Up next</h2>
          <span>${related.length ? `${related.length} ${related.length === 1 ? 'pick' : 'picks'}` : 'Nothing yet'}</span>
        </div>
        <div class="aside-list">${relatedMarkup}</div>
      </aside>
    </div>
  </div>`;
}

export async function renderWatch({ root, id, token, isActive, setCleanup, navigate }) {
  root.innerHTML = watchSkeletonMarkup();
  setPageMeta(`Loading video… — ${brandName()}`);
  setCleanup(null);

  let data;
  try {
    data = await api(`/api/videos/${encodeURIComponent(id)}`);
  } catch (error) {
    if (!isActive()) return;
    if (error.status === 404) {
      renderWatchState({
        root,
        id,
        token,
        isActive,
        setCleanup,
        navigate,
        eyebrow: '404 · Video not found',
        titleHtml: 'This reel rolled off the <em>edge.</em>',
        message: 'The video you’re looking for doesn’t exist, was removed, or the link is incomplete.',
        pageTitle: `Video not found — ${brandName()}`,
        iconName: 'film',
        actions: `<a class="btn btn-primary" href="/" data-link>${icon('arrowLeft')} Back to library</a>
          <a class="btn btn-ghost" href="/?sort=popular" data-link>${icon('trending')} Trending now</a>`,
      });
      return;
    }
    renderWatchState({
      root,
      id,
      token,
      isActive,
      setCleanup,
      navigate,
      eyebrow: 'Couldn’t load this video',
      titleHtml: 'Something interrupted the <em>signal.</em>',
      message: error.message || 'Please check your connection and try again.',
      pageTitle: `Couldn’t load video — ${brandName()}`,
      iconName: 'alert',
      actions: `<button class="btn btn-primary" type="button" id="watch-retry">${icon('retry')} Try again</button>
        <a class="btn btn-ghost" href="/" data-link>${icon('arrowLeft')} Back to library</a>`,
    });
    return;
  }

  if (!isActive()) return;

  const { video, related = [] } = data;
  root.innerHTML = watchMarkup(video, related);
  const hasPoster = Boolean(video.thumbnailUrl);
  setPageMeta(
    `${video.title} — ${brandName()}`,
    video.description ? video.description.slice(0, 160) : undefined,
    {
      type: 'video.other',
      url: safeWatchUrl(video),
      image: video.thumbnailUrl || '/og-default.png',
      imageWidth: hasPoster ? 640 : 1200,
      imageHeight: hasPoster ? 360 : 630,
    }
  );

  const player = root.querySelector('#player');
  const loader = root.querySelector('#player-loader');
  const playerError = root.querySelector('#player-error');

  // --- Continue Watching: save progress + resume where the viewer left off ---
  let lastProgressSave = 0;
  let lastProgressPosition = -1;
  let restoredProgress = false;

  const persistProgress = (force = false) => {
    const duration = Number(player.duration);
    const position = Number(player.currentTime);
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return null;
    const now = Date.now();
    if (!force && (now - lastProgressSave < 1500 || Math.abs(position - lastProgressPosition) < 1)) {
      return null;
    }
    const entry = saveContinueProgress({ id, position, duration });
    lastProgressSave = now;
    lastProgressPosition = position;
    return entry;
  };

  const restoreProgress = () => {
    if (restoredProgress) return;
    restoredProgress = true;
    const entry = getContinueProgress(id);
    if (!entry) return;
    const duration = Number(player.duration) || entry.duration;
    const position = Number(entry.position) || 0;
    if (!Number.isFinite(duration) || duration <= 0) return;
    if (position >= duration * 0.97 || duration - position <= 5) {
      clearContinueProgress(id);
      return;
    }
    if (position < 3) return;
    try {
      player.currentTime = Math.min(position, Math.max(0, duration - 1));
      showToast(`Resumed at ${formatDuration(position)} — pick up where you left off.`, 'info');
    } catch {
      /* seeking can fail before the media is seekable; just start from the top */
    }
  };

  setCleanup(() => {
    try {
      persistProgress(true);
    } catch {
      /* ignore */
    }
    try {
      player.pause();
      player.removeAttribute('src');
      player.load();
    } catch {
      /* ignore */
    }
  });

  // --- Player loading states ------------------------------------------------
  const hideLoader = () => {
    loader.hidden = true;
  };
  if (player.readyState >= 1) {
    hideLoader();
    restoreProgress();
  } else {
    player.addEventListener(
      'loadedmetadata',
      () => {
        hideLoader();
        restoreProgress();
      },
      { once: true }
    );
  }
  player.addEventListener('canplay', hideLoader, { once: true });
  player.addEventListener('error', () => {
    loader.hidden = true;
    playerError.hidden = false;
  });
  player.addEventListener('timeupdate', () => persistProgress(false));
  player.addEventListener('pause', () => {
    if (!player.ended) persistProgress(true);
  });
  player.addEventListener('ended', () => {
    clearContinueProgress(id);
    lastProgressPosition = -1;
  });

  // --- Views: count once per session, when playback actually starts --------
  const viewedKey = `vidnest:viewed:${id}`;
  let viewCounted = storageGet(viewedKey, 'session') === '1';
  player.addEventListener('play', async () => {
    if (viewCounted) return;
    viewCounted = true;
    storageSet(viewedKey, '1', 'session');
    try {
      const result = await api(`/api/videos/${encodeURIComponent(id)}/view`, { method: 'POST' });
      if (!isActive()) return;
      const viewsEl = root.querySelector('#watch-views');
      if (viewsEl && result && Number.isFinite(Number(result.views))) {
        viewsEl.textContent = viewLabel(Number(result.views));
      }
    } catch {
      viewCounted = false;
      storageRemove(viewedKey, 'session');
    }
  });

  // --- Likes ----------------------------------------------------------------
  const likeBtn = root.querySelector('#like-btn');
  const likeLabel = root.querySelector('#like-label');
  const likeCount = root.querySelector('#like-count');
  const likedKey = `vidnest:liked:${id}`;
  let liked = storageGet(likedKey) === '1';
  let likes = Number(video.likes) || 0;
  let likeBusy = false;

  const paintLike = () => {
    likeBtn.classList.toggle('is-liked', liked);
    likeBtn.setAttribute('aria-pressed', String(liked));
    likeBtn.setAttribute('aria-label', liked ? 'Unlike this video' : 'Like this video');
    likeLabel.textContent = liked ? 'Liked' : 'Like';
    likeCount.textContent = formatCount(likes);
  };
  paintLike();

  likeBtn.addEventListener('click', async () => {
    if (likeBusy) return;
    likeBusy = true;
    const previousLiked = liked;
    const previousLikes = likes;
    liked = !liked;
    likes = Math.max(0, likes + (liked ? 1 : -1));
    paintLike();

    try {
      const result = await api(`/api/videos/${encodeURIComponent(id)}/like`, {
        method: 'POST',
        body: { action: liked ? 'like' : 'unlike' },
      });
      if (result && Number.isFinite(Number(result.likes))) likes = Number(result.likes);
      if (liked) storageSet(likedKey, '1');
      else storageRemove(likedKey);
      if (isActive()) paintLike();
    } catch (error) {
      liked = previousLiked;
      likes = previousLikes;
      if (isActive()) paintLike();
      showToast(error.message || 'Could not update your like. Please try again.', 'error');
    } finally {
      likeBusy = false;
    }
  });

  // --- Share ----------------------------------------------------------------
  const shareBtn = root.querySelector('#share-btn');
  shareBtn.addEventListener('click', async () => {
    const url = window.location.origin + safeWatchUrl(video);
    const isMobile = window.matchMedia('(pointer: coarse)').matches;
    if (isMobile && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: video.title, text: `Watch “${video.title}” on ${brandName()}`, url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    const copied = await copyText(url);
    showToast(copied ? 'Link copied to clipboard.' : 'Could not copy the link.', copied ? 'success' : 'error');
  });

  // --- Description expand/collapse -----------------------------------------
  const descBody = root.querySelector('#description-body');
  const descToggle = root.querySelector('#desc-toggle');
  if (descBody && descToggle) {
    let expanded = false;
    const checkOverflow = () => {
      if (expanded || !isActive()) return;
      descToggle.hidden = descBody.scrollHeight <= descBody.clientHeight + 4;
    };
    requestAnimationFrame(checkOverflow);
    if (document.fonts?.ready) {
      document.fonts.ready.then(checkOverflow).catch(() => {});
    }
    descToggle.addEventListener('click', () => {
      expanded = !expanded;
      descBody.classList.toggle('is-collapsed', !expanded);
      descToggle.setAttribute('aria-expanded', String(expanded));
      descToggle.innerHTML = `${expanded ? 'Show less' : 'Show more'} ${icon('arrowDown')}`;
      if (!expanded) checkOverflow();
    });
  }
}
