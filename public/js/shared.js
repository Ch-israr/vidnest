import { icon } from './icons.js';
import {
  api,
  escapeHtml,
  formatBytes,
  formatDuration,
  gradientClass,
  initials,
  storageGet,
  storageSet,
  timeAgo,
  viewLabel,
} from './util.js';

/** Built-in website copy. Mirrors the Worker defaults in src/index.js. */
export const DEFAULT_ACCENT_COLOR = '#ff6a3d';

export const DEFAULT_SETTINGS = {
  siteName: 'VidNest',
  tagline: 'Free streaming · Powered by Cloudflare',
  heroTitle: 'Good stories, streaming from the edge.',
  heroLead:
    'A hand-picked library of videos that load instantly and play anywhere. No account, no clutter — just press play.',
  footerAbout: 'A hand-picked video library streaming straight from Cloudflare’s edge.',
  footerNote: 'No servers to babysit. Just videos.',
  accentColor: DEFAULT_ACCENT_COLOR,
  announcementText: '',
};

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const scrollBehavior = () => (prefersReducedMotion() ? 'auto' : 'smooth');

// ---------------------------------------------------------------------------
// Accent colour
// ---------------------------------------------------------------------------

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function normalizeAccentColor(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return HEX_COLOR_RE.test(raw) ? raw.toLowerCase() : '';
}

function hexToRgb(hex) {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function rgbToHex(rgb) {
  return `#${rgb
    .map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0'))
    .join('')}`;
}

function mixRgb(from, to, weight) {
  return from.map((channel, index) => channel + (to[index] - channel) * weight);
}

function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Computes every accent-driven token for a 6-digit hex colour. */
export function getAccentTokens(raw = DEFAULT_ACCENT_COLOR) {
  const accent = normalizeAccentColor(raw) || DEFAULT_ACCENT_COLOR;
  const rgb = hexToRgb(accent);
  const brightRgb = mixRgb(rgb, [255, 255, 255], 0.16).map((channel) => Math.round(channel));
  const darkInk = [23, 10, 4];
  const lightInk = [255, 255, 255];
  const ink = contrastRatio(rgb, darkInk) >= contrastRatio(rgb, lightInk) ? darkInk : lightInk;
  return {
    accent,
    accentBright: rgbToHex(brightRgb),
    accentRgb: rgb.join(' '),
    accentBrightRgb: brightRgb.join(' '),
    accentInk: rgbToHex(ink),
    accentSoft: `rgb(${rgb.join(' ')} / 0.12)`,
    accentLine: `rgb(${rgb.join(' ')} / 0.30)`,
  };
}

/** Maps an accent token object onto a CSS style declaration. */
export function applyAccentTokens(style, raw = DEFAULT_ACCENT_COLOR) {
  const tokens = getAccentTokens(raw);
  style.setProperty('--accent', tokens.accent);
  style.setProperty('--accent-bright', tokens.accentBright);
  style.setProperty('--accent-rgb', tokens.accentRgb);
  style.setProperty('--accent-bright-rgb', tokens.accentBrightRgb);
  style.setProperty('--accent-ink', tokens.accentInk);
  style.setProperty('--accent-soft', tokens.accentSoft);
  style.setProperty('--accent-line', tokens.accentLine);
  return tokens.accent;
}

/**
 * Applies the owner's accent colour to every accent-driven CSS token. Text on
 * accent surfaces picks whichever of the dark ink or white has more contrast,
 * so light accents (lime, amber) and dark accents (violet, blue) both stay
 * readable.
 */
export function applyAccentColor(raw = DEFAULT_ACCENT_COLOR) {
  const accent = getAccentTokens(raw).accent;
  if (typeof document === 'undefined') return accent;
  applyAccentTokens(document.documentElement.style, accent);
  return accent;
}

// ---------------------------------------------------------------------------
// Site settings (fetched once, cached, editable from the Creator Studio)
// ---------------------------------------------------------------------------

let settingsPromise = null;
let currentSettings = { ...DEFAULT_SETTINGS };
let lastMeta = null;

function mergeSettings(raw) {
  return { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
}

/** Fetches /api/settings once. Never rejects: falls back to built-in copy. */
export function getSettings() {
  if (!settingsPromise) {
    settingsPromise = api('/api/settings')
      .then((data) => {
        currentSettings = mergeSettings(data?.settings);
        return { ...currentSettings };
      })
      .catch(() => {
        settingsPromise = null;
        return { ...DEFAULT_SETTINGS };
      });
  }
  return settingsPromise;
}

export function getCurrentSettings() {
  return { ...currentSettings };
}

/** Updates the cache immediately (used right after saving in the studio). */
export function setCurrentSettings(raw) {
  currentSettings = mergeSettings(raw);
  settingsPromise = Promise.resolve({ ...currentSettings });
  return { ...currentSettings };
}

/** Splits a brand name so the tail can be painted in the accent colour. */
function brandParts(name) {
  const text = String(name || DEFAULT_SETTINGS.siteName).replace(/\s+/g, ' ').trim() || DEFAULT_SETTINGS.siteName;
  const words = text.split(' ');
  if (words.length > 1) {
    const last = words.pop();
    return [words.join(' ') + ' ', last];
  }
  const camel = /^(.+?)([A-Z][a-z].*)$/.exec(text);
  if (camel) return [camel[1], camel[2]];
  const mid = Math.ceil(text.length / 2);
  return [text.slice(0, mid), text.slice(mid)];
}

export function brandWordMarkup(name) {
  const [lead, accent] = brandParts(name);
  return `${escapeHtml(lead)}<span class="brand-accent">${escapeHtml(accent)}</span>`;
}

/** Renders the final word of the hero headline in the italic serif accent. */
export function heroTitleMarkup(title) {
  const text = String(title || DEFAULT_SETTINGS.heroTitle).replace(/\s+/g, ' ').trim();
  const words = text.split(' ');
  if (words.length === 1) return `<em>${escapeHtml(text)}</em>`;
  const last = words.pop();
  return `${escapeHtml(words.join(' '))} <em>${escapeHtml(last)}</em>`;
}

function upsertMeta(attr, key, content) {
  let element = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attr, key);
    document.head.appendChild(element);
  }
  element.setAttribute('content', content);
}

function upsertCanonical(href) {
  let element = document.head.querySelector('link[rel="canonical"]');
  if (!element) {
    element = document.createElement('link');
    element.setAttribute('rel', 'canonical');
    document.head.appendChild(element);
  }
  element.setAttribute('href', href);
}

function absoluteUrl(value, origin) {
  try {
    return new URL(value, origin).href;
  } catch {
    return value;
  }
}

/**
 * Paints every share-preview tag: title, description, canonical URL,
 * Open Graph (WhatsApp, Facebook, Telegram…) and Twitter/X cards. The Worker
 * writes the exact same values into the first HTML response; this keeps them
 * in sync as the visitor browses the single-page app.
 */
function paintPageMeta() {
  if (!lastMeta) return;
  const settings = currentSettings;
  const siteName = settings.siteName || DEFAULT_SETTINGS.siteName;
  const origin = window.location.origin;
  const title = String(lastMeta.title || siteName);
  const description = lastMeta.description || settings.heroLead || DEFAULT_SETTINGS.heroLead;
  const pageUrl = lastMeta.url
    ? absoluteUrl(lastMeta.url, origin)
    : `${origin}${window.location.pathname || '/'}`;
  const customImage = Boolean(lastMeta.image);
  const image = absoluteUrl(lastMeta.image || '/og-default.png', origin);
  const imageWidth = lastMeta.imageWidth || (customImage ? 640 : 1200);
  const imageHeight = lastMeta.imageHeight || (customImage ? 360 : 630);
  const type = lastMeta.type || 'website';

  document.title = title;
  upsertMeta('name', 'description', description);
  upsertCanonical(pageUrl);
  upsertMeta('property', 'og:type', type);
  upsertMeta('property', 'og:site_name', siteName);
  upsertMeta('property', 'og:title', title);
  upsertMeta('property', 'og:description', description);
  upsertMeta('property', 'og:url', pageUrl);
  upsertMeta('property', 'og:image', image);
  upsertMeta('property', 'og:image:width', String(imageWidth));
  upsertMeta('property', 'og:image:height', String(imageHeight));
  upsertMeta('name', 'twitter:card', 'summary_large_image');
  upsertMeta('name', 'twitter:title', title);
  upsertMeta('name', 'twitter:description', description);
  upsertMeta('name', 'twitter:image', image);
}

/**
 * Sets the page metadata and re-paints the share-preview tags.
 * `meta` can override `image` (thumbnail URL), `type` ('video.other' for watch
 * pages), `url`, `imageWidth` and `imageHeight`.
 */
export function setPageMeta(title, description, meta = {}) {
  lastMeta = {
    title,
    description,
    image: typeof meta?.image === 'string' ? meta.image : '',
    imageWidth: Number(meta?.imageWidth) || 0,
    imageHeight: Number(meta?.imageHeight) || 0,
    type: typeof meta?.type === 'string' && meta.type ? meta.type : 'website',
    url: typeof meta?.url === 'string' ? meta.url : '',
  };
  paintPageMeta();
}

// ---------------------------------------------------------------------------
// Announcement banner (dismissed per exact message on this device)
// ---------------------------------------------------------------------------

const ANNOUNCEMENT_DISMISS_KEY = 'vidnest:announcement:dismissed';

function paintAnnouncement(raw) {
  const slot = document.getElementById('announcement-bar');
  if (!slot) return;
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text || storageGet(ANNOUNCEMENT_DISMISS_KEY) === text) {
    slot.innerHTML = '';
    slot.dataset.text = '';
    return;
  }
  if (slot.dataset.text === text && slot.firstElementChild) return;
  slot.dataset.text = text;
  slot.innerHTML = `<div class="announcement" role="region" aria-label="Site announcement">
    <div class="container announcement__inner">
      <span class="announcement__icon" aria-hidden="true">${icon('sparkles')}</span>
      <p class="announcement__text">${escapeHtml(text)}</p>
      <button class="announcement__close" type="button" data-dismiss-announcement aria-label="Dismiss announcement">${icon('x')}</button>
    </div>
  </div>`;
  slot.querySelector('[data-dismiss-announcement]')?.addEventListener('click', () => {
    storageSet(ANNOUNCEMENT_DISMISS_KEY, text);
    slot.innerHTML = '';
  });
}

/** Applies saved settings to the header, footer, accent, banner and metadata. */
export function applySiteSettings(raw) {
  const settings = setCurrentSettings(raw);
  applyAccentColor(settings.accentColor);
  document.querySelectorAll('[data-brand-word]').forEach((element) => {
    element.innerHTML = brandWordMarkup(settings.siteName);
  });
  document.querySelectorAll('[data-brand-link]').forEach((element) => {
    element.setAttribute('aria-label', `${settings.siteName} — home`);
  });
  document.querySelectorAll('[data-site-name]').forEach((element) => {
    element.textContent = settings.siteName;
  });
  document.querySelectorAll('[data-footer-about]').forEach((element) => {
    element.textContent = settings.footerAbout;
  });
  document.querySelectorAll('[data-footer-note]').forEach((element) => {
    element.textContent = settings.footerNote;
  });
  const consoleBrand = settings.siteName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'vidnest';
  document.querySelectorAll('[data-console-brand]').forEach((element) => {
    element.textContent = consoleBrand;
  });
  paintAnnouncement(settings.announcementText);
  paintPageMeta();
  return settings;
}

// ---------------------------------------------------------------------------
// Config & helpers
// ---------------------------------------------------------------------------

let configPromise = null;

/** Fetches /api/config once and caches the promise (reset on failure). */
export function getConfig() {
  if (!configPromise) {
    configPromise = api('/api/config').catch((error) => {
      configPromise = null;
      throw error;
    });
  }
  return configPromise;
}

/** "2 GB" / "512 MB" — friendlier than 2.00 GB for upload limits. */
export function fileSizeLimitLabel(bytes) {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${Number(gb.toFixed(gb % 1 === 0 ? 0 : 1))} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

export function safeWatchUrl(video) {
  return video.watchUrl || `/watch/${encodeURIComponent(video.id)}`;
}

/**
 * Thumbnail with a deterministic gradient fallback. If the image fails to
 * load, the global error listener in app.js hides it and reveals the fallback.
 */
export function thumbMarkup(video, { compact = false } = {}) {
  const hasThumb = Boolean(video.thumbnailUrl);
  const classes = ['thumb', gradientClass(video.id)];
  if (!hasThumb) classes.push('no-thumb');
  if (compact) classes.push('thumb--compact');

  const img = hasThumb
    ? `<img class="thumb-img" src="${escapeHtml(video.thumbnailUrl)}" alt="" loading="lazy" decoding="async">`
    : '';

  return `<div class="${classes.join(' ')}">
    ${compact ? '' : `<span class="thumb-fallback" aria-hidden="true">${icon('play', 'thumb-fallback__icon')}</span>`}
    ${img}
    <span class="thumb-shade" aria-hidden="true"></span>
    ${video.durationSeconds ? `<span class="duration-pill">${escapeHtml(formatDuration(video.durationSeconds))}</span>` : ''}
    ${!compact && video.category ? `<span class="category-pill">${escapeHtml(video.category)}</span>` : ''}
    ${!compact ? `<span class="thumb-hover-play" aria-hidden="true">${icon('play')}</span>` : ''}
  </div>`;
}

/** Compact thumbnail used inside the Creator Studio lists and dialogs. */
export function studioThumb(video) {
  const hasThumb = Boolean(video.thumbnailUrl);
  const classes = ['thumb', 'studio-thumb', gradientClass(video.id)];
  if (!hasThumb) classes.push('no-thumb');
  const img = hasThumb
    ? `<img class="thumb-img" src="${escapeHtml(video.thumbnailUrl)}" alt="" loading="lazy" decoding="async">`
    : '';
  return `<div class="${classes.join(' ')}" aria-hidden="true">
    <span class="thumb-fallback">${icon('play', 'thumb-fallback__icon')}</span>
    ${img}
  </div>`;
}

export function videoCard(video) {
  const href = escapeHtml(safeWatchUrl(video));
  const title = escapeHtml(video.title);
  return `<article class="video-card">
    <a class="video-card__thumb-link" href="${href}" data-link aria-label="Watch ${title}">
      ${thumbMarkup(video)}
    </a>
    <div class="video-card__body">
      <h3 class="video-card__title"><a href="${href}" data-link>${title}</a></h3>
      <div class="video-card__creator">
        <span class="avatar avatar--xs ${gradientClass(video.creator || 'Anonymous')}" aria-hidden="true">${escapeHtml(initials(video.creator))}</span>
        <span>${escapeHtml(video.creator || 'Anonymous')}</span>
      </div>
      <div class="video-card__stats">
        <span>${escapeHtml(viewLabel(video.views))}</span>
        <span class="dot" aria-hidden="true">·</span>
        <span>${escapeHtml(timeAgo(video.createdAt))}</span>
      </div>
    </div>
  </article>`;
}

export function compactCard(video) {
  const href = escapeHtml(safeWatchUrl(video));
  return `<a class="compact-card" href="${href}" data-link>
    <div class="compact-card__thumb">${thumbMarkup(video, { compact: true })}</div>
    <div class="compact-card__body">
      <h3>${escapeHtml(video.title)}</h3>
      <p class="compact-card__creator">${escapeHtml(video.creator || 'Anonymous')}</p>
      <p class="compact-card__meta">${escapeHtml(viewLabel(video.views))} <span class="dot" aria-hidden="true">·</span> ${escapeHtml(timeAgo(video.createdAt))}</p>
    </div>
  </a>`;
}

export function renderSkeletons(count = 8) {
  return Array.from({ length: count })
    .map(
      () => `<div class="skeleton-card" aria-hidden="true">
        <div class="skeleton skeleton--thumb"></div>
        <div class="skeleton skeleton--line skeleton--title"></div>
        <div class="skeleton skeleton--line skeleton--short"></div>
      </div>`
    )
    .join('');
}

export function compactSkeletons(count = 4) {
  return Array.from({ length: count })
    .map(
      () => `<div class="compact-skeleton" aria-hidden="true">
        <div class="skeleton compact-skeleton__thumb"></div>
        <div class="compact-skeleton__lines">
          <div class="skeleton skeleton--line skeleton--title"></div>
          <div class="skeleton skeleton--line skeleton--short"></div>
        </div>
      </div>`
    )
    .join('');
}

/**
 * Full-page message used for 404s and failed loads.
 * `titleHtml` is trusted static markup (may contain <em>); `message` is plain text.
 */
export function statePageMarkup({ eyebrow, titleHtml, message, actions = '', iconName = '' }) {
  return `<div class="container state-page">
    <div class="state-card">
      ${iconName ? `<span class="state-icon">${icon(iconName)}</span>` : ''}
      <p class="eyebrow">${escapeHtml(eyebrow)}</p>
      <h1 class="state-title">${titleHtml}</h1>
      <p class="state-message">${escapeHtml(message)}</p>
      <div class="state-actions">${actions}</div>
    </div>
  </div>`;
}

export function errorPanelMarkup(title, message) {
  return `<div class="empty-state empty-state--error" role="alert">
    <span class="empty-state__icon">${icon('alert')}</span>
    <h3>${escapeHtml(title)}</h3>
    <p>${escapeHtml(message)}</p>
    <button class="btn btn-primary" type="button" data-retry-feed>${icon('retry')} Try again</button>
  </div>`;
}

export function emptyLibraryMarkup(view) {
  const hasFilters = Boolean(view.q || view.category);
  if (hasFilters) {
    const description = view.q
      ? `Nothing matched “${view.q}”${view.category ? ` in ${view.category}` : ''}. Try a different keyword or clear the filters.`
      : `There are no ${view.category} videos in the library right now. Try another category.`;
    return `<div class="empty-state">
      <span class="empty-state__icon">${icon('search')}</span>
      <h3>No videos found</h3>
      <p>${escapeHtml(description)}</p>
      <div class="empty-actions">
        <button class="btn btn-ghost" type="button" data-clear-filters>${icon('x')} Clear filters</button>
      </div>
    </div>`;
  }
  const siteName = getCurrentSettings().siteName;
  return `<div class="empty-state">
    <span class="empty-state__icon">${icon('film')}</span>
    <h3>Nothing here just yet</h3>
    <p>New videos will appear in this library as soon as they’re published on ${escapeHtml(siteName)}. Check back soon.</p>
  </div>`;
}

export function bytesOrDash(bytes) {
  return bytes ? formatBytes(bytes) : '—';
}
