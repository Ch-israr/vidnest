import { icon } from './icons.js';
import { api, escapeHtml, initials } from './util.js';

/**
 * Client-side auth state. The real session lives in an HttpOnly cookie set by
 * the Worker; this module only caches the profile returned by /api/auth/session
 * so the header and router can react to it.
 *
 * The secret Creator Studio address is never stored in the source, localStorage
 * or sessionStorage. When (and only when) the backend confirms an admin
 * session it includes `panelPath` in the response, and that value is kept in
 * this module's memory for the lifetime of the tab.
 */

let currentUser = null;
let panelPath = '';
let loaded = false;
let pending = null;
let authNotice = '';

export function getCurrentUser() {
  return currentUser;
}

/** The runtime studio path for a verified admin session, or ''. */
export function getPanelPath() {
  return currentUser?.role === 'admin' ? panelPath : '';
}

/** Stores the runtime studio path returned ONLY to a verified admin session. */
export function setPanelPath(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  panelPath = raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\') ? raw.replace(/\/+$/, '') || '' : '';
  return panelPath;
}

export function setCurrentUser(user) {
  currentUser = user && typeof user === 'object' ? user : null;
  if (!currentUser || currentUser.role !== 'admin') panelPath = '';
  loaded = true;
  return currentUser;
}

/**
 * Loads the signed-in profile once. `force` re-checks the server (used on
 * account pages and after returning to the site, so a rotated admin key or
 * expired cookie is noticed). A network failure keeps the last known profile
 * rather than signing out.
 */
export function loadSession({ force = false } = {}) {
  if (loaded && !force) return Promise.resolve(currentUser);
  if (pending) return pending;
  pending = (async () => {
    try {
      const data = await api('/api/auth/session');
      currentUser = data?.user || null;
      if (currentUser?.role === 'admin' && typeof data?.panelPath === 'string') {
        setPanelPath(data.panelPath);
      } else {
        panelPath = '';
      }
      loaded = true;
    } catch {
      if (!loaded) {
        currentUser = null;
        panelPath = '';
        loaded = true;
      }
    } finally {
      pending = null;
    }
    return currentUser;
  })();
  return pending;
}

/** Ends the server session and clears the local cache. */
export async function signOut() {
  await api('/api/auth/logout', { method: 'POST' });
  setCurrentUser(null);
}

/** One-shot notice shown on the next auth page render (session expired, etc.). */
export function setAuthNotice(message) {
  authNotice = typeof message === 'string' ? message : '';
}

export function takeAuthNotice() {
  const notice = authNotice;
  authNotice = '';
  return notice;
}

/** Only allow same-site paths as post-login destinations. */
export function safeNextPath(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > 512 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return '';
  }
  if (/[\u0000-\u001f]/.test(value)) return '';
  if (/^\/(signin|signup)(\/|\?|#|$)/.test(value)) return '';
  return value;
}

/**
 * True when `path` is the current runtime studio path. Only meaningful once
 * an admin session supplied `panelPath`; for everyone else it is always false.
 */
export function isPanelPath(path) {
  const base = getPanelPath();
  if (!base || typeof path !== 'string') return false;
  return path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`);
}

/** Paints the public header's account area for the current session. */
export function renderHeaderAuth() {
  const slot = document.getElementById('header-auth');
  if (!slot) return;
  const user = currentUser;

  if (!user) {
    slot.innerHTML = `
      <a class="header-auth__signin" href="/signin" data-link>Sign in</a>
      <a class="btn btn-primary btn--sm header-auth__signup" href="/signup" data-link>Sign up</a>`;
    return;
  }

  const admin = user.role === 'admin';
  const studioHref = admin ? getPanelPath() : '';
  const name = String(user.name || user.email || 'Account');
  slot.innerHTML = `
    <span class="header-auth__who" title="${escapeHtml(user.email || '')}">
      <span class="header-auth__avatar${admin ? ' header-auth__avatar--admin' : ''}" aria-hidden="true">${escapeHtml(initials(name))}</span>
      <span class="header-auth__meta">
        <span class="header-auth__name">${escapeHtml(name)}</span>
        ${admin ? '<span class="header-auth__role">Admin</span>' : ''}
      </span>
    </span>
    ${
      studioHref
        ? `<a class="header-auth__studio" href="${escapeHtml(studioHref)}" aria-label="Open Creator Studio">${icon('dashboard')}<span>Studio</span></a>`
        : ''
    }
    <button class="header-auth__signout" type="button" data-header-signout aria-label="Sign out">${icon('logOut')}<span>Sign out</span></button>`;
}
