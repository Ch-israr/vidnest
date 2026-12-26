import { icon } from './icons.js';

export const FALLBACK_CATEGORIES = [
  'Music',
  'Tech',
  'Gaming',
  'Education',
  'Travel',
  'Food',
  'Comedy',
  'Film',
  'Sports',
  'Other',
];

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
  return `${amount.toFixed(digits)} ${units[exponent]}`;
}

export function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '0:00';
  const total = Math.floor(value);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatCount(value) {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const trim = (num, suffix) => `${num.toFixed(1).replace(/\.0$/, '')}${suffix}`;
  if (abs >= 1_000_000_000) return trim(n / 1_000_000_000, 'B');
  if (abs >= 1_000_000) return trim(n / 1_000_000, 'M');
  if (abs >= 1_000) return trim(n / 1_000, 'K');
  return String(n);
}

export function viewLabel(count) {
  const n = Number(count) || 0;
  return `${formatCount(n)} ${n === 1 ? 'view' : 'views'}`;
}

export function timeAgo(input) {
  const date = input instanceof Date ? input : new Date(input);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (days < 30) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (days < 365) return `${Math.max(1, months)}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}

export function formatDate(input) {
  const date = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

export function initials(name) {
  const words = String(name || 'Anonymous').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = Array.from(words[0])[0] || '';
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join('').toUpperCase();
  const last = Array.from(words[words.length - 1])[0] || '';
  return `${first}${last}`.toUpperCase();
}

/** Deterministic gradient class for thumbnail fallbacks / avatar colors. */
export function gradientClass(seed) {
  const value = String(seed || '');
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return `grad-${hash % 6}`;
}

export function debounce(fn, wait = 250) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  debounced.cancel = () => clearTimeout(timer);
  return debounced;
}

export function storageGet(key, area = 'local') {
  try {
    return (area === 'session' ? window.sessionStorage : window.localStorage).getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(key, value, area = 'local') {
  try {
    (area === 'session' ? window.sessionStorage : window.localStorage).setItem(key, value);
  } catch {
    /* Storage can be unavailable in private mode; the UI still works. */
  }
}

export function storageRemove(key, area = 'local') {
  try {
    (area === 'session' ? window.sessionStorage : window.localStorage).removeItem(key);
  } catch {
    /* ignore */
  }
}

/**
 * Fetch wrapper for the Worker API. JSON bodies are serialized automatically
 * and API errors become Error objects with `status` and `code`.
 */
export async function api(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const options = { method, headers: { Accept: 'application/json', ...headers }, signal };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    const networkError = new Error('Network error. Check your connection and try again.');
    networkError.isNetwork = true;
    throw networkError;
  }

  let data = null;
  if (response.status !== 204) {
    const text = await response.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
  }

  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status}).`);
    error.status = response.status;
    error.code = data?.code || 'ERROR';
    throw error;
  }
  return data;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

let toastTimer = null;

export function showToast(message, type = 'info') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  if (toastTimer) clearTimeout(toastTimer);
  region.querySelectorAll('.toast').forEach((node) => node.remove());

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const iconName = type === 'error' ? 'alert' : type === 'success' ? 'check' : 'info';
  toast.innerHTML = `${icon(iconName)}<span class="toast__text"></span><button type="button" class="toast__close" aria-label="Dismiss notification">${icon('x')}</button>`;
  toast.querySelector('.toast__text').textContent = message;

  const dismiss = () => {
    toast.classList.remove('is-visible');
    window.setTimeout(() => toast.remove(), 220);
  };
  toast.querySelector('.toast__close').addEventListener('click', dismiss);
  region.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  toastTimer = window.setTimeout(dismiss, 4200);
}
