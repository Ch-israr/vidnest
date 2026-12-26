/**
 * VidNest API Worker
 * ------------------
 * Cloudflare Workers + D1 (metadata) + R2 (video files & thumbnails).
 *
 * Uploads use R2 multipart uploads proxied through this Worker, so large
 * videos never hit a single-request size limit. Playback is served from R2
 * with HTTP Range support, which gives us seeking without a transcoding bill.
 */

import studioMainJs from '../studio/main.js';
import studioAdminJs from '../studio/admin.js';
import studioAdminVideosJs from '../studio/admin-videos.js';
import studioAdminSettingsJs from '../studio/admin-settings.js';
import studioUploadViewJs from '../studio/upload-view.js';
import studioUploadJs from '../studio/upload.js';
import studioBaseJs from '../studio/base.js';
import studioCss from '../studio/admin.css';

const CATEGORIES = [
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

const ALLOWED_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
  'video/ogg',
];

const PART_SIZE_BYTES = 8 * 1024 * 1024; // 8 MiB. R2's minimum is 5 MiB (last part excepted).
const DEFAULT_MAX_FILE_MB = 2048;
const MAX_FILE_MB_CAP = 5120;
const MAX_TITLE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_CREATOR_LENGTH = 50;
const MAX_FILENAME_LENGTH = 180;
const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 24;
const MAX_THUMBNAIL_BYTES = 400 * 1024;
const STALE_UPLOAD_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ACCENT_COLOR = '#ff6a3d';

const SETTING_FIELDS = {
  siteName: { label: 'Site name', max: 40 },
  tagline: { label: 'Tagline', max: 90 },
  heroTitle: { label: 'Hero title', max: 90 },
  heroLead: { label: 'Hero intro', max: 320 },
  footerAbout: { label: 'Footer about text', max: 180 },
  footerNote: { label: 'Footer note', max: 140 },
  accentColor: { label: 'Accent color', max: 7, kind: 'color' },
  announcementText: { label: 'Announcement banner', max: 160, optional: true },
};

const DEFAULT_SETTINGS = {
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

// --- Secret Creator Studio door -------------------------------------------
// The panel lives at /<ADMIN_PATH> (random lowercase words). Only signed-in
// admin sessions get the studio shell; everyone else gets the public 404 page
// exactly as if the URL did not exist. Nothing public ever mentions this path.
const ADMIN_PATH_RE = /^(?=.{8,80}$)[a-z0-9]{1,24}(?:-[a-z0-9]{1,24}){2,7}$/;
const RESERVED_ADMIN_SEGMENTS = new Set([
  'api', 'admin', 'signin', 'signup', 'signout', 'login', 'logout', 'watch',
  'css', 'js', 'assets', 'static', 'icons', 'images', 'manifest', 'sw',
  'favicon', 'robots', 'sitemap', 'index', 'studio', 'account', 'settings',
  'uploads', 'videos', 'health', 'well-known', 'cdn-cgi',
]);

const STUDIO_ASSETS = {
  'main.js': [studioMainJs, 'text/javascript; charset=utf-8'],
  'admin.js': [studioAdminJs, 'text/javascript; charset=utf-8'],
  'admin-videos.js': [studioAdminVideosJs, 'text/javascript; charset=utf-8'],
  'admin-settings.js': [studioAdminSettingsJs, 'text/javascript; charset=utf-8'],
  'upload-view.js': [studioUploadViewJs, 'text/javascript; charset=utf-8'],
  'upload.js': [studioUploadJs, 'text/javascript; charset=utf-8'],
  'base.js': [studioBaseJs, 'text/javascript; charset=utf-8'],
  'admin.css': [studioCss, 'text/css; charset=utf-8'],
};

// --- Auth abuse protection ---------------------------------------------------
const AUTH_RATE_LIMITS = {
  loginEmail: { max: 5, windowMs: 10 * 60 * 1000 },
  loginIp: { max: 20, windowMs: 10 * 60 * 1000 },
  signupIp: { max: 10, windowMs: 60 * 60 * 1000 },
};

// --- Share previews / Open Graph ---------------------------------------------
const OG_IMAGE_DEFAULT_PATH = '/og-default.png';
const OG_DEFAULT_WIDTH = 1200;
const OG_DEFAULT_HEIGHT = 630;
const THUMB_WIDTH = 640;
const THUMB_HEIGHT = 360;
const WATCH_META_DESCRIPTION_LENGTH = 160;
const SEO_BLOCK_RE = /<!--\s*seo:start\s*-->[\s\S]*?<!--\s*seo:end\s*-->/i;

const ID_RE = /^[A-Za-z0-9]{8,32}$/;
const VIDEO_COLUMNS = `
  id, title, description, category, tags, creator, filename, mime_type,
  size_bytes, duration_seconds, width, height, views, likes, thumbnail_key,
  created_at, published_at
`;
const ADMIN_VIDEO_COLUMNS = `${VIDEO_COLUMNS}, status`;

const UPLOAD_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

class HttpError extends Error {
  constructor(status, message, code = 'ERROR', headers = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

function methodNotAllowed(allow) {
  return new HttpError(405, 'Method not allowed.', 'METHOD_NOT_ALLOWED', { Allow: allow });
}

function getMaxFileBytes(env) {
  const parsed = Number(env.MAX_FILE_SIZE_MB);
  const mb = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_FILE_MB_CAP) : DEFAULT_MAX_FILE_MB;
  return Math.round(mb * 1024 * 1024);
}

function randomId(length = 12) {
  let id = '';
  const limit = 256 - (256 % UPLOAD_ID_ALPHABET.length); // 248, avoids modulo bias
  while (id.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const byte of bytes) {
      if (byte < limit) {
        id += UPLOAD_ID_ALPHABET[byte % UPLOAD_ID_ALPHABET.length];
        if (id.length === length) break;
      }
    }
  }
  return id;
}

/** Constant-time-ish string comparison using fixed-length digests. */
async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const encoder = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const ua = new Uint8Array(da);
  const ub = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

function safeText(value = '') {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

function asciiFilename(name) {
  const cleaned = safeText(name || 'video')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .trim()
    .slice(0, 120);
  return cleaned || 'video';
}

// ---------------------------------------------------------------------------
// Auth: normal user accounts + owner (admin) account + sessions
// ---------------------------------------------------------------------------

const SESSION_COOKIE = 'vidnest_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PASSWORD_ITERATIONS = 100000;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;
const NAME_MAX_LENGTH = 60;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isValidEmail(email) {
  return email.length >= 3 && email.length <= EMAIL_MAX_LENGTH && EMAIL_RE.test(email);
}

function normalizeAdminPath(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!ADMIN_PATH_RE.test(raw)) return '';
  const firstSegment = raw.split('-')[0];
  if (RESERVED_ADMIN_SEGMENTS.has(firstSegment)) return '';
  if (raw === 'admin' || raw.startsWith('admin-')) return '';
  return raw;
}

/** The secret Creator Studio door, or '' when ADMIN_PATH is missing/invalid. */
function adminPath(env) {
  return normalizeAdminPath(env.ADMIN_PATH);
}

/**
 * The studio only exists when the owner credentials AND a valid secret door
 * are all configured. Without any one of them the owner cannot sign in and
 * the panel URL behaves like any other unknown page.
 */
function adminConfigured(env) {
  return Boolean(normalizeAdminPath(env.ADMIN_PATH) && env.ADMIN_KEY && normalizeEmail(env.ADMIN_EMAIL));
}

function turnstileEnabled(env) {
  return Boolean(
    typeof env.TURNSTILE_SITE_KEY === 'string' &&
      env.TURNSTILE_SITE_KEY.trim() &&
      typeof env.TURNSTILE_SECRET_KEY === 'string' &&
      env.TURNSTILE_SECRET_KEY.trim()
  );
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function base64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

function randomToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2Bits(password, salt, iterations) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await pbkdf2Bits(password, salt, PASSWORD_ITERATIONS);
  return `pbkdf2$sha256$${PASSWORD_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`;
}

async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 5 || parts[0] !== 'pbkdf2' || parts[1] !== 'sha256') return false;
    const iterations = Number(parts[2]);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > PASSWORD_ITERATIONS) return false;
    const salt = base64ToBytes(parts[3]);
    const expected = base64ToBytes(parts[4]);
    if (!salt.length || !expected.length) return false;
    const derived = await pbkdf2Bits(password, salt, iterations);
    return timingSafeEqualBytes(derived, expected);
  } catch {
    return false;
  }
}

/** Burn roughly the same time as a real password check so unknown emails aren't obvious. */
async function dummyPasswordCheck(password) {
  try {
    await pbkdf2Bits(password, new Uint8Array(16), PASSWORD_ITERATIONS);
  } catch {
    /* ignore */
  }
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return '';
    }
  }
  return '';
}

function sessionCookie(request, token, maxAgeSeconds) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, maxAgeSeconds)}${secure}`;
}

async function deleteSessionByHash(env, tokenHash) {
  try {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  } catch {
    /* best effort */
  }
}

async function issueSession(request, env, profile, { keyTag = null } = {}) {
  const token = randomToken();
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now.toISOString()).run();
  await env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, role, email, name, key_tag, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      tokenHash,
      profile.role === 'admin' ? null : profile.id,
      profile.role,
      profile.email,
      profile.name,
      keyTag,
      now.toISOString(),
      expires.toISOString()
    )
    .run();
  return sessionCookie(request, token, Math.floor(SESSION_TTL_MS / 1000));
}

/**
 * Resolves the signed-in account from the session cookie. Normal users are
 * checked against the users table; admin sessions are only valid while the
 * ADMIN_EMAIL + ADMIN_KEY pair still matches (rotating the key signs admins out).
 */
async function getSession(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length > 256) return null;
  const tokenHash = await sha256Hex(token);
  let row;
  try {
    row = await env.DB.prepare(
      'SELECT token_hash, user_id, role, email, name, key_tag, expires_at FROM sessions WHERE token_hash = ?'
    )
      .bind(tokenHash)
      .first();
  } catch (error) {
    console.warn('Session lookup failed:', error?.message || error);
    return null;
  }
  if (!row) return null;
  const expiresAt = Date.parse(row.expires_at || '');
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await deleteSessionByHash(env, tokenHash);
    return null;
  }

  if (row.role === 'admin') {
    const adminEmail = normalizeEmail(env.ADMIN_EMAIL);
    // Removing any of the three owner secrets ends existing admin sessions too,
    // so the studio closes immediately instead of lingering for 30 days.
    const valid =
      adminConfigured(env) &&
      normalizeEmail(row.email) === adminEmail &&
      row.key_tag === (await sha256Hex(env.ADMIN_KEY));
    if (!valid) {
      await deleteSessionByHash(env, tokenHash);
      return null;
    }
    return { id: 'admin', email: adminEmail, name: row.name || 'Site Owner', role: 'admin' };
  }

  if (row.role !== 'user' || !row.user_id) return null;
  let user;
  try {
    user = await env.DB.prepare('SELECT id, email, name FROM users WHERE id = ?').bind(row.user_id).first();
  } catch (error) {
    console.warn('User lookup failed:', error?.message || error);
    return null;
  }
  if (!user) {
    await deleteSessionByHash(env, tokenHash);
    return null;
  }
  return { id: user.id, email: user.email, name: user.name, role: 'user' };
}

function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

function isAdminReservedEmail(env, email) {
  const adminEmail = normalizeEmail(env.ADMIN_EMAIL);
  return Boolean(adminEmail && email && email === adminEmail);
}

// ---------------------------------------------------------------------------
// Auth abuse protection: D1-backed rate limits + optional Cloudflare Turnstile
// ---------------------------------------------------------------------------

function clientIp(request) {
  const direct = safeText(request.headers.get('CF-Connecting-IP') || '').trim();
  if (direct) return direct.slice(0, 64);
  const forwarded = safeText(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim();
  return (forwarded || 'unknown').slice(0, 64);
}

function formatWait(seconds) {
  const wait = Math.max(1, Math.ceil(seconds));
  if (wait < 60) return `${wait} second${wait === 1 ? '' : 's'}`;
  const minutes = Math.ceil(wait / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function tooManyAttempts(retryAfterSeconds) {
  return new HttpError(
    429,
    `Too many attempts. Please try again in ${formatWait(retryAfterSeconds)}.`,
    'RATE_LIMITED',
    { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) }
  );
}

function retryAfterSeconds(windowStart, windowMs) {
  return Math.max(1, Math.ceil((windowStart + windowMs - Date.now()) / 1000));
}

async function readRateLimit(env, key, windowMs) {
  try {
    const row = await env.DB.prepare('SELECT count, window_start FROM auth_rate_limits WHERE key = ?')
      .bind(key)
      .first();
    if (!row) return { count: 0, windowStart: 0 };
    const windowStart = Number(row.window_start) || 0;
    if (!windowStart || Date.now() - windowStart >= windowMs) return { count: 0, windowStart: 0 };
    return { count: Number(row.count) || 0, windowStart };
  } catch (error) {
    // A missing migration or a transient D1 hiccup should not lock everyone out.
    console.warn('Rate limit read failed:', error?.message || error);
    return { count: 0, windowStart: 0 };
  }
}

async function bumpRateLimit(env, key, windowMs) {
  const now = Date.now();
  const current = await readRateLimit(env, key, windowMs);
  const next = {
    count: current.count + 1,
    windowStart: current.windowStart || now,
  };
  try {
    await env.DB.prepare(
      `INSERT INTO auth_rate_limits (key, count, window_start, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = excluded.count,
         window_start = excluded.window_start,
         updated_at = excluded.updated_at`
    )
      .bind(key, next.count, next.windowStart, new Date(now).toISOString())
      .run();
    if (!current.windowStart) {
      // Opportunistic cleanup of long-expired buckets, only when a fresh window starts.
      await env.DB.prepare('DELETE FROM auth_rate_limits WHERE window_start < ?')
        .bind(now - 24 * 60 * 60 * 1000)
        .run()
        .catch(() => {});
    }
  } catch (error) {
    console.warn('Rate limit write failed:', error?.message || error);
  }
  return next;
}

async function clearRateLimit(env, key) {
  if (!key) return;
  try {
    await env.DB.prepare('DELETE FROM auth_rate_limits WHERE key = ?').bind(key).run();
  } catch (error) {
    console.warn('Rate limit clear failed:', error?.message || error);
  }
}

/** Throws 429 RATE_LIMITED when any of the given buckets is used up. */
async function assertRateLimit(env, buckets) {
  for (const bucket of buckets) {
    const state = await readRateLimit(env, bucket.key, bucket.windowMs);
    if (state.count >= bucket.max) {
      throw tooManyAttempts(retryAfterSeconds(state.windowStart, bucket.windowMs));
    }
  }
}

/** Server-side Cloudflare Turnstile check. A no-op when Turnstile is not configured. */
async function verifyTurnstile(request, env, rawToken) {
  if (!turnstileEnabled(env)) return;
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token || token.length > 2048) {
    throw new HttpError(403, 'Please complete the human check and try again.', 'TURNSTILE_FAILED');
  }
  let outcome = null;
  try {
    const form = new FormData();
    form.set('secret', String(env.TURNSTILE_SECRET_KEY).trim());
    form.set('response', token);
    const ip = safeText(request.headers.get('CF-Connecting-IP') || '').trim();
    if (ip) form.set('remoteip', ip);
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    });
    outcome = await response.json().catch(() => null);
  } catch (error) {
    console.warn('Turnstile verification failed:', error?.message || error);
    throw new HttpError(
      503,
      'The human check is unavailable right now. Please try again in a moment.',
      'TURNSTILE_UNAVAILABLE'
    );
  }
  if (!outcome || outcome.success !== true) {
    throw new HttpError(403, 'The human check didn’t pass. Please try again.', 'TURNSTILE_FAILED');
  }
}

/**
 * Signs up a normal viewer account. Admin accounts are not created here: the
 * owner signs in with ADMIN_EMAIL + ADMIN_KEY and the backend recognises the
 * admin role.
 */
async function authSignup(request, env) {
  const body = await readJson(request);

  const signupBucket = {
    key: `signup:ip:${await sha256Hex(clientIp(request))}`,
    ...AUTH_RATE_LIMITS.signupIp,
  };
  const signupState = await bumpRateLimit(env, signupBucket.key, signupBucket.windowMs);
  if (signupState.count > signupBucket.max) {
    throw tooManyAttempts(retryAfterSeconds(signupState.windowStart, signupBucket.windowMs));
  }
  await verifyTurnstile(request, env, body.turnstileToken);

  const name = safeText(body.name).replace(/\s+/g, ' ').trim();
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!name) throw new HttpError(400, 'Please enter your name.', 'NAME_REQUIRED');
  if (name.length > NAME_MAX_LENGTH) {
    throw new HttpError(400, `Names can be at most ${NAME_MAX_LENGTH} characters.`, 'NAME_TOO_LONG');
  }
  if (!isValidEmail(email)) {
    throw new HttpError(400, 'Enter a valid email address.', 'INVALID_EMAIL');
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new HttpError(400, `Use at least ${PASSWORD_MIN_LENGTH} characters for your password.`, 'PASSWORD_TOO_SHORT');
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new HttpError(400, `Passwords can be at most ${PASSWORD_MAX_LENGTH} characters.`, 'PASSWORD_TOO_LONG');
  }
  if (isAdminReservedEmail(env, email)) {
    throw new HttpError(409, 'This email can’t be used for a new account. Try signing in instead.', 'EMAIL_RESERVED');
  }

  let existing;
  try {
    existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  } catch (error) {
    console.error('Signup lookup failed:', error);
    throw new HttpError(500, 'Accounts aren’t available right now. Please try again in a moment.', 'DATABASE_ERROR');
  }
  if (existing) {
    throw new HttpError(409, 'An account with this email already exists. Sign in instead.', 'EMAIL_TAKEN');
  }

  const passwordHash = await hashPassword(password);
  const id = randomId(12);
  const now = new Date().toISOString();
  try {
    await env.DB.prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, email, name, passwordHash, now)
      .run();
  } catch (error) {
    if (/unique/i.test(String(error?.message || error))) {
      throw new HttpError(409, 'An account with this email already exists. Sign in instead.', 'EMAIL_TAKEN');
    }
    console.error('Signup insert failed:', error);
    throw new HttpError(500, 'Could not create your account right now. Please try again.', 'DATABASE_ERROR');
  }

  const user = { id, email, name, role: 'user' };
  let cookie;
  try {
    cookie = await issueSession(request, env, user);
  } catch (error) {
    console.error('Session create failed:', error);
    throw new HttpError(500, 'Your account was created, but signing in failed. Try signing in again.', 'DATABASE_ERROR');
  }
  return json({ user: publicUser(user) }, 201, { 'Set-Cookie': cookie });
}

/**
 * Signs in any account. The backend decides the role:
 * - email matches ADMIN_EMAIL and password matches ADMIN_KEY -> admin session
 * - otherwise a normal user row is verified against its PBKDF2 password hash
 */
async function authLogin(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  const ipBucket = {
    key: `login:ip:${await sha256Hex(clientIp(request))}`,
    ...AUTH_RATE_LIMITS.loginIp,
  };
  const emailBucket = email
    ? { key: `login:email:${await sha256Hex(email)}`, ...AUTH_RATE_LIMITS.loginEmail }
    : null;
  await assertRateLimit(env, emailBucket ? [ipBucket, emailBucket] : [ipBucket]);

  const recordFailure = async () => {
    await bumpRateLimit(env, ipBucket.key, ipBucket.windowMs);
    if (emailBucket) await bumpRateLimit(env, emailBucket.key, emailBucket.windowMs);
  };

  const invalidCredentials = () =>
    new HttpError(401, 'That email or password isn’t right. Check them and try again.', 'INVALID_CREDENTIALS');

  if (!email || !password || !isValidEmail(email) || password.length > PASSWORD_MAX_LENGTH) {
    await recordFailure();
    throw invalidCredentials();
  }

  await verifyTurnstile(request, env, body.turnstileToken);

  const adminEmail = normalizeEmail(env.ADMIN_EMAIL);
  if (adminConfigured(env) && email === adminEmail) {
    const adminOk = await safeEqual(password, env.ADMIN_KEY);
    if (!adminOk) {
      await recordFailure();
      throw invalidCredentials();
    }
    const user = { id: 'admin', email: adminEmail, name: 'Site Owner', role: 'admin' };
    let cookie;
    try {
      cookie = await issueSession(request, env, user, { keyTag: await sha256Hex(env.ADMIN_KEY) });
    } catch (error) {
      console.error('Admin session create failed:', error);
      throw new HttpError(500, 'Could not sign in right now. Please try again.', 'DATABASE_ERROR');
    }
    await clearRateLimit(env, emailBucket.key);
    // The secret panel URL is only ever revealed to a verified admin session.
    return json({ user: publicUser(user), panelPath: `/${adminPath(env)}` }, 200, { 'Set-Cookie': cookie });
  }

  let user;
  try {
    user = await env.DB.prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?').bind(email).first();
  } catch (error) {
    console.error('Login lookup failed:', error);
    throw new HttpError(500, 'Could not sign in right now. Please try again.', 'DATABASE_ERROR');
  }

  const passwordOk = user ? await verifyPassword(password, user.password_hash) : (await dummyPasswordCheck(password), false);
  if (!user || !passwordOk) {
    await recordFailure();
    throw invalidCredentials();
  }

  const profile = { id: user.id, email: user.email, name: user.name, role: 'user' };
  let cookie;
  try {
    cookie = await issueSession(request, env, profile);
  } catch (error) {
    console.error('Session create failed:', error);
    throw new HttpError(500, 'Could not sign in right now. Please try again.', 'DATABASE_ERROR');
  }
  await clearRateLimit(env, emailBucket.key);
  return json({ user: publicUser(profile) }, 200, { 'Set-Cookie': cookie });
}

async function authSession(request, env) {
  const user = await getSession(request, env);
  if (!user) return json({ user: null });
  if (user.role === 'admin') {
    const panel = adminPath(env);
    return json(panel ? { user: publicUser(user), panelPath: `/${panel}` } : { user: publicUser(user) });
  }
  return json({ user: publicUser(user) });
}

async function authLogout(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token && token.length <= 256) {
    await deleteSessionByHash(env, await sha256Hex(token));
  }
  return new Response(null, {
    status: 204,
    headers: {
      'Cache-Control': 'no-store',
      'Set-Cookie': sessionCookie(request, '', 0),
    },
  });
}

/**
 * The Creator Studio is the only way to change the library. Every mutating
 * endpoint requires a signed-in admin session (the role is decided by the
 * backend at sign-in). Normal user sessions get 403, guests get 401.
 */
async function requireAdminAuth(request, env) {
  if (!adminConfigured(env)) {
    throw new HttpError(
      403,
      'The Creator Studio is locked. Add ADMIN_KEY, ADMIN_EMAIL and a valid ADMIN_PATH secret to enable it.',
      'ADMIN_DISABLED'
    );
  }
  const user = await getSession(request, env);
  if (!user) {
    throw new HttpError(401, 'Your studio session is missing or expired. Please sign in again.', 'ADMIN_AUTH_REQUIRED');
  }
  if (user.role !== 'admin') {
    throw new HttpError(403, 'This account doesn’t have access to the Creator Studio.', 'ADMIN_FORBIDDEN');
  }
  return user;
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

async function readJson(request, { optional = false } = {}) {
  try {
    const text = await request.text();
    if (!text) {
      if (optional) return {};
      throw new Error('empty');
    }
    if (text.length > 1024 * 1024) throw new Error('too large');
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data;
  } catch {
    if (optional) return {};
    throw new HttpError(400, 'Invalid JSON request body.', 'INVALID_BODY');
  }
}

function normalizeTags(raw) {
  const source = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const tags = [];
  for (const item of source) {
    let tag = safeText(item).replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim();
    tag = tag.slice(0, MAX_TAG_LENGTH);
    if (!tag) continue;
    if (!tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      tags.push(tag);
    }
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

function normalizeMetadata(input) {
  const title = safeText(input.title).replace(/\s+/g, ' ').trim();
  if (!title) throw new HttpError(400, 'A title is required.', 'TITLE_REQUIRED');
  if (title.length > MAX_TITLE_LENGTH) {
    throw new HttpError(400, `Titles can be at most ${MAX_TITLE_LENGTH} characters.`, 'TITLE_TOO_LONG');
  }

  const description = safeText(input.description).replace(/\r\n?/g, '\n').trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new HttpError(
      400,
      `Descriptions can be at most ${MAX_DESCRIPTION_LENGTH} characters.`,
      'DESCRIPTION_TOO_LONG'
    );
  }

  let creator = safeText(input.creator).replace(/\s+/g, ' ').trim();
  if (!creator) creator = 'Anonymous';
  if (creator.length > MAX_CREATOR_LENGTH) {
    throw new HttpError(400, `Creator names can be at most ${MAX_CREATOR_LENGTH} characters.`, 'CREATOR_TOO_LONG');
  }

  const category = CATEGORIES.includes(input.category) ? input.category : 'Other';

  const rawFilename = safeText(input.filename).split(/[\\/]/).pop() || 'video';
  const filename = rawFilename.replace(/\s+/g, ' ').trim().slice(0, MAX_FILENAME_LENGTH) || 'video';

  return { title, description, creator, category, filename, tags: normalizeTags(input.tags) };
}

function normalizeMime(raw) {
  return String(raw || '').split(';')[0].trim().toLowerCase();
}

function normalizeDuration(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 86400) return null;
  return Math.round(value * 100) / 100;
}

function normalizeDimension(raw) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0 || value > 16384) return null;
  return value;
}

function decodeBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseThumbnail(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'Invalid thumbnail data.', 'INVALID_THUMBNAIL');
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(raw);
  if (!match) {
    throw new HttpError(400, 'Thumbnail must be a JPEG, PNG or WebP data URL.', 'INVALID_THUMBNAIL');
  }
  let bytes;
  try {
    bytes = decodeBase64(match[2].replace(/[\r\n]/g, ''));
  } catch {
    throw new HttpError(400, 'Thumbnail is not valid base64 data.', 'INVALID_THUMBNAIL');
  }
  if (bytes.byteLength < 100 || bytes.byteLength > MAX_THUMBNAIL_BYTES) {
    throw new HttpError(400, 'Thumbnail size is out of range.', 'INVALID_THUMBNAIL');
  }

  const kind = match[1];
  let validMagic = false;
  if (kind === 'jpeg') {
    validMagic = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  } else if (kind === 'png') {
    validMagic =
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  } else if (kind === 'webp') {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    validMagic = riff === 'RIFF' && webp === 'WEBP';
  }
  if (!validMagic) {
    throw new HttpError(400, 'Thumbnail file contents do not match its image type.', 'INVALID_THUMBNAIL');
  }
  return { bytes, contentType: `image/${kind}` };
}

// ---------------------------------------------------------------------------
// Site settings (stored in D1, editable from the Creator Studio)
// ---------------------------------------------------------------------------

function normalizeSetting(field, raw) {
  const def = SETTING_FIELDS[field];
  if (typeof raw !== 'string') {
    throw new HttpError(400, `${def.label} must be text.`, 'INVALID_SETTINGS');
  }
  const value = safeText(raw).replace(/\s+/g, ' ').trim();
  if (!value) {
    if (def.optional) return '';
    throw new HttpError(400, `${def.label} can’t be empty.`, 'INVALID_SETTINGS');
  }
  if (value.length > def.max) {
    throw new HttpError(400, `${def.label} can be at most ${def.max} characters.`, 'INVALID_SETTINGS');
  }
  if (def.kind === 'color') {
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
      throw new HttpError(
        400,
        `${def.label} must be a 6-digit hex colour like ${DEFAULT_ACCENT_COLOR}.`,
        'INVALID_SETTINGS'
      );
    }
    return value.toLowerCase();
  }
  return value;
}

async function loadSettings(env) {
  const settings = { ...DEFAULT_SETTINGS };
  try {
    const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
    for (const row of results || []) {
      if (
        typeof row?.key === 'string' &&
        Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, row.key) &&
        typeof row.value === 'string' &&
        row.value
      ) {
        settings[row.key] = row.value;
      }
    }
  } catch (error) {
    // A missing migration or transient D1 hiccup should never take the public
    // site down — fall back to the built-in copy instead.
    console.warn('Settings read failed, using defaults:', error?.message || error);
  }
  return settings;
}

async function getSettingsEndpoint(env) {
  const settings = await loadSettings(env);
  return json({ settings });
}

async function updateSettings(request, env) {
  await requireAdminAuth(request, env);
  const body = await readJson(request);
  const current = await loadSettings(env);
  const next = { ...current };

  for (const field of Object.keys(SETTING_FIELDS)) {
    if (body[field] === undefined) continue;
    next[field] = normalizeSetting(field, body[field]);
  }

  const now = new Date().toISOString();
  const statements = Object.keys(SETTING_FIELDS).map((key) =>
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(key, next[key], now)
  );

  try {
    await env.DB.batch(statements);
  } catch (error) {
    console.error('Saving settings failed:', error);
    throw new HttpError(500, 'Could not save the site settings. Please try again.', 'DATABASE_ERROR');
  }

  return json({ settings: next });
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function serializeVideo(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags || '[]');
    if (Array.isArray(parsed)) tags = parsed.filter((tag) => typeof tag === 'string');
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    category: row.category || 'Other',
    tags,
    creator: row.creator || 'Anonymous',
    filename: row.filename || 'video',
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    durationSeconds: row.duration_seconds ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    views: row.views ?? 0,
    likes: row.likes ?? 0,
    createdAt: row.published_at || row.created_at,
    thumbnailUrl: row.thumbnail_key ? `/api/videos/${row.id}/thumbnail` : null,
    streamUrl: `/api/videos/${row.id}/stream`,
    watchUrl: `/watch/${row.id}`,
  };
}

function serializeAdminVideo(row) {
  return {
    ...serializeVideo(row),
    status: row.status === 'uploading' ? 'uploading' : 'ready',
    uploadedAt: row.created_at,
  };
}

function getConfig(env) {
  const settingLimits = {};
  for (const [key, def] of Object.entries(SETTING_FIELDS)) settingLimits[key] = def.max;
  return {
    adminEnabled: adminConfigured(env),
    turnstileEnabled: turnstileEnabled(env),
    turnstileSiteKey: turnstileEnabled(env) ? String(env.TURNSTILE_SITE_KEY).trim() : '',
    categories: CATEGORIES,
    allowedMimeTypes: ALLOWED_MIME_TYPES,
    maxFileSizeBytes: getMaxFileBytes(env),
    partSizeBytes: PART_SIZE_BYTES,
    maxTitleLength: MAX_TITLE_LENGTH,
    maxDescriptionLength: MAX_DESCRIPTION_LENGTH,
    maxCreatorLength: MAX_CREATOR_LENGTH,
    maxTags: MAX_TAGS,
    defaultAccentColor: DEFAULT_ACCENT_COLOR,
    settingLimits,
  };
}

// ---------------------------------------------------------------------------
// Read endpoints
// ---------------------------------------------------------------------------

async function listVideos(env, url) {
  // `?ids=id1,id2,...` resolves saved videos (Continue Watching) in the order
  // requested, skipping anything that is no longer published.
  const idsParam = url.searchParams.get('ids');
  if (idsParam !== null) {
    const ids = [];
    for (const raw of idsParam.split(',')) {
      const id = raw.trim();
      if (!ID_RE.test(id) || ids.includes(id)) continue;
      ids.push(id);
      if (ids.length >= 12) break;
    }
    const empty = { total: 0, limit: 12, offset: 0, sort: 'newest', q: '', category: '' };
    if (!ids.length) return json({ videos: [], ...empty });
    const placeholders = ids.map(() => '?').join(', ');
    const { results } = await env.DB.prepare(
      `SELECT ${VIDEO_COLUMNS} FROM videos WHERE status = 'ready' AND id IN (${placeholders})`
    )
      .bind(...ids)
      .all();
    const byId = new Map((results || []).map((row) => [row.id, serializeVideo(row)]));
    const videos = ids.map((id) => byId.get(id)).filter(Boolean);
    return json({ videos, ...empty, total: videos.length });
  }

  const q = safeText(url.searchParams.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const categoryParam = url.searchParams.get('category') || '';
  const category = CATEGORIES.includes(categoryParam) ? categoryParam : '';
  const sort = url.searchParams.get('sort') === 'popular' ? 'popular' : 'newest';

  const rawLimit = Number.parseInt(url.searchParams.get('limit') || '12', 10);
  const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 48) : 12;
  const offset = Number.isFinite(rawOffset) ? Math.min(Math.max(rawOffset, 0), 100000) : 0;

  const where = ["status = 'ready'"];
  const binds = [];
  if (category) {
    where.push('category = ?');
    binds.push(category);
  }
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    where.push(
      `(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR creator LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')`
    );
    binds.push(pattern, pattern, pattern, pattern);
  }
  const whereSql = where.join(' AND ');
  const orderSql = sort === 'popular' ? 'views DESC, published_at DESC, rowid DESC' : 'published_at DESC, rowid DESC';

  const [countRow, listResult] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM videos WHERE ${whereSql}`).bind(...binds).first(),
    env.DB.prepare(`SELECT ${VIDEO_COLUMNS} FROM videos WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
      .bind(...binds, limit, offset)
      .all(),
  ]);

  return json({
    videos: (listResult.results || []).map(serializeVideo),
    total: Number(countRow?.total || 0),
    limit,
    offset,
    sort,
    q,
    category,
  });
}

async function getStats(env) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS videos,
            COALESCE(SUM(views), 0) AS views,
            COALESCE(SUM(likes), 0) AS likes,
            COALESCE(SUM(size_bytes), 0) AS bytes
     FROM videos WHERE status = 'ready'`
  ).first();
  return json({
    videos: Number(row?.videos || 0),
    views: Number(row?.views || 0),
    likes: Number(row?.likes || 0),
    bytes: Number(row?.bytes || 0),
  });
}

// ---------------------------------------------------------------------------
// Creator Studio: overview, library management
// ---------------------------------------------------------------------------

async function getAdminOverview(request, env) {
  await requireAdminAuth(request, env);

  const statsRow = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END), 0) AS videos,
       COALESCE(SUM(CASE WHEN status = 'uploading' THEN 1 ELSE 0 END), 0) AS drafts,
       COALESCE(SUM(CASE WHEN status = 'ready' THEN views ELSE 0 END), 0) AS views,
       COALESCE(SUM(CASE WHEN status = 'ready' THEN likes ELSE 0 END), 0) AS likes,
       COALESCE(SUM(CASE WHEN status = 'ready' THEN size_bytes ELSE 0 END), 0) AS bytes
     FROM videos`
  ).first();

  const [recent, top] = await Promise.all([
    env.DB.prepare(
      `SELECT ${ADMIN_VIDEO_COLUMNS} FROM videos WHERE status = 'ready'
       ORDER BY published_at DESC, rowid DESC LIMIT 5`
    ).all(),
    env.DB.prepare(
      `SELECT ${ADMIN_VIDEO_COLUMNS} FROM videos WHERE status = 'ready'
       ORDER BY views DESC, published_at DESC, rowid DESC LIMIT 5`
    ).all(),
  ]);

  return json({
    stats: {
      videos: Number(statsRow?.videos || 0),
      drafts: Number(statsRow?.drafts || 0),
      views: Number(statsRow?.views || 0),
      likes: Number(statsRow?.likes || 0),
      bytes: Number(statsRow?.bytes || 0),
    },
    recent: (recent.results || []).map(serializeAdminVideo),
    top: (top.results || []).map(serializeAdminVideo),
  });
}

async function listAdminVideos(request, env, url) {
  await requireAdminAuth(request, env);

  const q = safeText(url.searchParams.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const categoryParam = url.searchParams.get('category') || '';
  const category = CATEGORIES.includes(categoryParam) ? categoryParam : '';

  const rawStatus = url.searchParams.get('status') || 'all';
  const status = rawStatus === 'ready' || rawStatus === 'uploading' ? rawStatus : 'all';

  const rawSort = url.searchParams.get('sort') || 'newest';
  const sort = ['newest', 'oldest', 'popular', 'title'].includes(rawSort) ? rawSort : 'newest';

  const rawLimit = Number.parseInt(url.searchParams.get('limit') || '12', 10);
  const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 12;
  const offset = Number.isFinite(rawOffset) ? Math.min(Math.max(rawOffset, 0), 100000) : 0;

  const where = [];
  const binds = [];
  if (status !== 'all') {
    where.push('status = ?');
    binds.push(status);
  }
  if (category) {
    where.push('category = ?');
    binds.push(category);
  }
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    where.push(
      `(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR creator LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')`
    );
    binds.push(pattern, pattern, pattern, pattern);
  }
  const whereSql = where.length ? where.join(' AND ') : '1 = 1';

  const orderSql = {
    newest: 'COALESCE(published_at, created_at) DESC, rowid DESC',
    oldest: 'COALESCE(published_at, created_at) ASC, rowid ASC',
    popular: 'views DESC, COALESCE(published_at, created_at) DESC, rowid DESC',
    title: 'title COLLATE NOCASE ASC, rowid DESC',
  }[sort];

  const [countRow, listResult] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM videos WHERE ${whereSql}`).bind(...binds).first(),
    env.DB.prepare(
      `SELECT ${ADMIN_VIDEO_COLUMNS} FROM videos WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`
    )
      .bind(...binds, limit, offset)
      .all(),
  ]);

  return json({
    videos: (listResult.results || []).map(serializeAdminVideo),
    total: Number(countRow?.total || 0),
    limit,
    offset,
    status,
    sort,
    q,
    category,
  });
}

async function updateAdminVideo(request, env, id) {
  await requireAdminAuth(request, env);
  const body = await readJson(request);

  const row = await env.DB.prepare(`SELECT ${ADMIN_VIDEO_COLUMNS} FROM videos WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');

  let currentTags = [];
  try {
    const parsed = JSON.parse(row.tags || '[]');
    if (Array.isArray(parsed)) currentTags = parsed.filter((tag) => typeof tag === 'string');
  } catch {
    currentTags = [];
  }

  const meta = normalizeMetadata({
    title: body.title !== undefined ? body.title : row.title,
    description: body.description !== undefined ? body.description : row.description,
    creator: body.creator !== undefined ? body.creator : row.creator,
    category: body.category !== undefined ? body.category : row.category,
    tags: body.tags !== undefined ? body.tags : currentTags,
    filename: row.filename,
  });

  try {
    await env.DB.prepare(
      `UPDATE videos SET title = ?, description = ?, category = ?, tags = ?, creator = ? WHERE id = ?`
    )
      .bind(meta.title, meta.description, meta.category, JSON.stringify(meta.tags), meta.creator, id)
      .run();
  } catch (error) {
    console.error('Video update failed:', id, error);
    throw new HttpError(500, 'Could not save the video details. Please try again.', 'DATABASE_ERROR');
  }

  const updated = await env.DB.prepare(`SELECT ${ADMIN_VIDEO_COLUMNS} FROM videos WHERE id = ?`).bind(id).first();
  if (!updated) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');
  return json({ video: serializeAdminVideo(updated) });
}

async function getVideoDetail(env, id) {
  const row = await env.DB.prepare(
    `SELECT ${VIDEO_COLUMNS} FROM videos WHERE id = ? AND status = 'ready'`
  ).bind(id).first();
  if (!row) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');

  const related = await env.DB.prepare(
    `SELECT ${VIDEO_COLUMNS} FROM videos
     WHERE status = 'ready' AND id != ?
     ORDER BY CASE WHEN category = ? THEN 0 ELSE 1 END, views DESC, published_at DESC
     LIMIT 6`
  ).bind(id, row.category).all();

  return json({
    video: serializeVideo(row),
    related: (related.results || []).map(serializeVideo),
  });
}

// ---------------------------------------------------------------------------
// Views & likes
// ---------------------------------------------------------------------------

async function recordView(env, id) {
  const result = await env.DB.prepare(
    `UPDATE videos SET views = views + 1 WHERE id = ? AND status = 'ready'`
  ).bind(id).run();
  if (!result.meta || !result.meta.changes) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');
  const row = await env.DB.prepare(`SELECT views FROM videos WHERE id = ? AND status = 'ready'`).bind(id).first();
  return json({ views: Number(row?.views || 0) });
}

async function toggleLike(request, env, id) {
  const body = await readJson(request, { optional: true });
  const action = body.action === 'unlike' ? 'unlike' : 'like';

  const exists = await env.DB.prepare(`SELECT id FROM videos WHERE id = ? AND status = 'ready'`).bind(id).first();
  if (!exists) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');

  if (action === 'unlike') {
    await env.DB.prepare(
      `UPDATE videos SET likes = CASE WHEN likes > 0 THEN likes - 1 ELSE 0 END WHERE id = ? AND status = 'ready'`
    ).bind(id).run();
  } else {
    await env.DB.prepare(
      `UPDATE videos SET likes = likes + 1 WHERE id = ? AND status = 'ready'`
    ).bind(id).run();
  }
  const row = await env.DB.prepare(`SELECT likes FROM videos WHERE id = ? AND status = 'ready'`).bind(id).first();
  return json({ likes: Number(row?.likes || 0), action });
}

// ---------------------------------------------------------------------------
// Upload lifecycle
// ---------------------------------------------------------------------------

async function cleanupStaleUploads(env) {
  const cutoff = new Date(Date.now() - STALE_UPLOAD_MS).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT id, r2_key, upload_id FROM videos
     WHERE status = 'uploading' AND created_at < ?
     ORDER BY created_at ASC LIMIT 5`
  ).bind(cutoff).all();

  for (const row of results || []) {
    if (row.upload_id) {
      try {
        await env.VIDEOS.resumeMultipartUpload(row.r2_key, row.upload_id).abort();
      } catch (error) {
        // The multipart upload may already be gone. The draft row still gets removed.
        console.warn('Stale upload abort skipped:', row.id, error?.message || error);
      }
    }
    try {
      await env.DB.prepare(`DELETE FROM videos WHERE id = ? AND status = 'uploading'`).bind(row.id).run();
    } catch (error) {
      console.error('Failed to delete stale upload draft:', row.id, error?.message || error);
    }
  }
}

async function initUpload(request, env, ctx) {
  await requireAdminAuth(request, env);
  const body = await readJson(request);

  const mime = normalizeMime(body.mimeType);
  if (!ALLOWED_MIME_TYPES.includes(mime)) {
    throw new HttpError(
      415,
      'Unsupported video format. Upload MP4, WebM, MOV, M4V or OGV.',
      'UNSUPPORTED_TYPE'
    );
  }

  const meta = normalizeMetadata(body);

  const sizeBytes = Number(body.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new HttpError(400, 'The file size is invalid.', 'INVALID_SIZE');
  }
  const maxBytes = getMaxFileBytes(env);
  if (sizeBytes > maxBytes) {
    throw new HttpError(
      413,
      `This file is too large. The maximum upload size is ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      'FILE_TOO_LARGE'
    );
  }

  const durationSeconds = normalizeDuration(body.durationSeconds);
  const width = normalizeDimension(body.width);
  const height = normalizeDimension(body.height);

  const id = randomId(12);
  const r2Key = `videos/${id}/source`;

  let multipartUpload;
  try {
    multipartUpload = await env.VIDEOS.createMultipartUpload(r2Key, {
      httpMetadata: {
        contentType: mime,
        cacheControl: 'public, max-age=31536000, immutable',
      },
    });
  } catch (error) {
    console.error('R2 createMultipartUpload failed:', error);
    throw new HttpError(500, 'Could not start the storage upload. Please try again.', 'STORAGE_ERROR');
  }

  const now = new Date().toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO videos
        (id, title, description, category, tags, creator, filename, mime_type,
         size_bytes, duration_seconds, width, height, status, r2_key, upload_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?)`
    )
      .bind(
        id,
        meta.title,
        meta.description,
        meta.category,
        JSON.stringify(meta.tags),
        meta.creator,
        meta.filename,
        mime,
        sizeBytes,
        durationSeconds,
        width,
        height,
        r2Key,
        multipartUpload.uploadId,
        now
      )
      .run();
  } catch (error) {
    console.error('D1 create upload draft failed:', error);
    try {
      await multipartUpload.abort();
    } catch {
      /* best effort */
    }
    throw new HttpError(500, 'Could not create the video record. Please try again.', 'DATABASE_ERROR');
  }

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(
      cleanupStaleUploads(env).catch((error) => console.error('Stale upload cleanup failed:', error))
    );
  }

  return json(
    {
      id,
      uploadId: multipartUpload.uploadId,
      partSizeBytes: PART_SIZE_BYTES,
      totalParts: Math.ceil(sizeBytes / PART_SIZE_BYTES),
    },
    201
  );
}

async function uploadPart(request, env, id, partNumber) {
  await requireAdminAuth(request, env);
  const url = new URL(request.url);
  const uploadId = url.searchParams.get('uploadId') || '';
  if (!uploadId || uploadId.length > 2048) {
    throw new HttpError(400, 'Missing upload session id.', 'INVALID_UPLOAD_ID');
  }
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
    throw new HttpError(400, 'Invalid part number.', 'INVALID_PART');
  }

  const row = await env.DB.prepare(
    `SELECT r2_key, size_bytes, upload_id, status FROM videos WHERE id = ?`
  ).bind(id).first();
  if (!row) throw new HttpError(404, 'Upload not found.', 'UPLOAD_NOT_FOUND');
  if (row.status !== 'uploading' || row.upload_id !== uploadId) {
    throw new HttpError(409, 'This upload session is no longer active.', 'UPLOAD_INACTIVE');
  }

  const totalParts = Math.ceil(row.size_bytes / PART_SIZE_BYTES);
  if (partNumber > totalParts) {
    throw new HttpError(400, 'Part number is larger than the number of parts for this file.', 'INVALID_PART');
  }

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > PART_SIZE_BYTES) {
    throw new HttpError(413, 'Upload part is too large.', 'PART_TOO_LARGE');
  }

  let body;
  try {
    body = await request.arrayBuffer();
  } catch {
    throw new HttpError(400, 'Could not read the uploaded part.', 'INVALID_PART_BODY');
  }
  if (body.byteLength === 0) throw new HttpError(400, 'Upload part is empty.', 'INVALID_PART_BODY');
  if (body.byteLength > PART_SIZE_BYTES) {
    throw new HttpError(413, 'Upload part is too large.', 'PART_TOO_LARGE');
  }

  const expectedLength =
    partNumber < totalParts ? PART_SIZE_BYTES : row.size_bytes - (totalParts - 1) * PART_SIZE_BYTES;
  if (body.byteLength !== expectedLength) {
    throw new HttpError(
      400,
      `Part ${partNumber} has an unexpected size. Please restart the upload.`,
      'PART_SIZE_MISMATCH'
    );
  }

  try {
    const part = await env.VIDEOS.resumeMultipartUpload(row.r2_key, uploadId).uploadPart(partNumber, body);
    return json({ partNumber: part.partNumber, etag: part.etag });
  } catch (error) {
    console.error('R2 uploadPart failed:', id, partNumber, error);
    throw new HttpError(502, 'Storage rejected this part. Please retry.', 'PART_UPLOAD_FAILED');
  }
}

async function completeUpload(request, env, id) {
  await requireAdminAuth(request, env);
  const body = await readJson(request);
  const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
  if (!uploadId) throw new HttpError(400, 'Missing upload session id.', 'INVALID_UPLOAD_ID');

  const row = await env.DB.prepare(
    `SELECT r2_key, size_bytes, upload_id, status FROM videos WHERE id = ?`
  ).bind(id).first();
  if (!row) throw new HttpError(404, 'Upload not found.', 'UPLOAD_NOT_FOUND');
  if (row.status !== 'uploading' || row.upload_id !== uploadId) {
    throw new HttpError(409, 'This upload has already been finalized or was cancelled.', 'UPLOAD_INACTIVE');
  }

  const totalParts = Math.ceil(row.size_bytes / PART_SIZE_BYTES);
  const rawParts = Array.isArray(body.parts) ? body.parts : [];
  if (rawParts.length !== totalParts) {
    throw new HttpError(400, 'The upload is incomplete. Please upload all parts and try again.', 'INCOMPLETE_UPLOAD');
  }
  const parts = rawParts.map((part, index) => {
    const partNumber = Number(part?.partNumber);
    if (!part || !Number.isInteger(partNumber) || partNumber !== index + 1) {
      throw new HttpError(400, 'Upload parts are missing or out of order.', 'INVALID_PARTS');
    }
    if (typeof part.etag !== 'string' || !part.etag || part.etag.length > 256) {
      throw new HttpError(400, 'An upload part is missing its ETag.', 'INVALID_PARTS');
    }
    return { partNumber, etag: part.etag };
  });

  // Validate the thumbnail before completing the R2 upload so that a bad
  // thumbnail cannot leave a finished video object behind.
  const thumbnail = parseThumbnail(body.thumbnail);

  try {
    await env.VIDEOS.resumeMultipartUpload(row.r2_key, uploadId).complete(parts);
  } catch (error) {
    console.error('R2 multipart complete failed:', id, error);
    throw new HttpError(502, 'Could not assemble the video. Please try uploading again.', 'COMPLETE_FAILED');
  }

  let thumbnailKey = null;
  try {
    if (thumbnail) {
      thumbnailKey = `thumbnails/${id}`;
      await env.VIDEOS.put(thumbnailKey, thumbnail.bytes, {
        httpMetadata: {
          contentType: thumbnail.contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
      });
    }

    const publishedAt = new Date().toISOString();
    const result = await env.DB.prepare(
      `UPDATE videos
       SET status = 'ready', published_at = ?, thumbnail_key = ?, upload_id = NULL
       WHERE id = ? AND status = 'uploading' AND upload_id = ?`
    )
      .bind(publishedAt, thumbnailKey, id, uploadId)
      .run();

    if (!result.meta || result.meta.changes !== 1) {
      throw new Error('D1 did not update the upload draft.');
    }
  } catch (error) {
    console.error('Publishing upload failed:', id, error);
    // Roll back objects and draft row so the library never lists a broken video.
    try {
      await env.VIDEOS.delete(row.r2_key);
    } catch {
      /* best effort */
    }
    if (thumbnailKey) {
      try {
        await env.VIDEOS.delete(thumbnailKey);
      } catch {
        /* best effort */
      }
    }
    try {
      await env.DB.prepare(`DELETE FROM videos WHERE id = ? AND status = 'uploading' AND upload_id = ?`)
        .bind(id, uploadId)
        .run();
    } catch {
      /* best effort */
    }
    throw new HttpError(500, 'Could not publish the video. Please try again.', 'PUBLISH_FAILED');
  }

  const published = await env.DB.prepare(
    `SELECT ${VIDEO_COLUMNS} FROM videos WHERE id = ? AND status = 'ready'`
  ).bind(id).first();
  if (!published) throw new HttpError(500, 'The video was stored but could not be loaded.', 'PUBLISH_FAILED');
  return json({ video: serializeVideo(published) }, 201);
}

async function abortUpload(request, env, id) {
  await requireAdminAuth(request, env);
  const body = await readJson(request, { optional: true });
  const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
  if (!uploadId) throw new HttpError(400, 'Missing upload session id.', 'INVALID_UPLOAD_ID');

  const row = await env.DB.prepare(
    `SELECT r2_key, upload_id, status FROM videos WHERE id = ?`
  ).bind(id).first();
  if (!row) throw new HttpError(404, 'Upload not found.', 'UPLOAD_NOT_FOUND');
  if (row.status !== 'uploading') {
    // Already published or cleaned up: cancelling an upload must never delete
    // a video that is already live.
    return json({ ok: true, alreadyFinalized: true });
  }
  if (row.upload_id !== uploadId) {
    throw new HttpError(409, 'This upload session is no longer active.', 'UPLOAD_INACTIVE');
  }

  try {
    await env.VIDEOS.resumeMultipartUpload(row.r2_key, uploadId).abort();
  } catch (error) {
    console.warn('R2 abort failed (continuing with draft cleanup):', id, error?.message || error);
  }
  await env.DB.prepare(`DELETE FROM videos WHERE id = ? AND status = 'uploading'`).bind(id).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

async function deleteVideo(request, env, id) {
  await requireAdminAuth(request, env);
  const row = await env.DB.prepare(
    `SELECT id, r2_key, thumbnail_key, upload_id, status FROM videos WHERE id = ?`
  ).bind(id).first();
  if (!row) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');

  await env.DB.prepare(`DELETE FROM videos WHERE id = ?`).bind(id).run();

  const deletions = [];
  if (row.status === 'uploading' && row.upload_id) {
    deletions.push(
      env.VIDEOS.resumeMultipartUpload(row.r2_key, row.upload_id)
        .abort()
        .catch((error) => console.warn('Multipart abort during delete failed:', error?.message || error))
    );
  } else {
    deletions.push(env.VIDEOS.delete(row.r2_key));
  }
  if (row.thumbnail_key) deletions.push(env.VIDEOS.delete(row.thumbnail_key));
  await Promise.allSettled(deletions);

  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

// ---------------------------------------------------------------------------
// Media delivery
// ---------------------------------------------------------------------------

function parseRangeHeader(header, size) {
  if (!header) return { type: 'full' };
  const value = header.trim();
  if (!value.toLowerCase().startsWith('bytes=')) return { type: 'full' };
  const specs = value.slice(6).split(',').map((part) => part.trim()).filter(Boolean);
  // Multiple ranges are valid but rarely used by browsers. Serving the whole
  // file is an allowed response and keeps the implementation simple.
  if (specs.length !== 1) return { type: 'full' };
  const match = /^(\d*)-(\d*)$/.exec(specs[0]);
  if (!match || (match[1] === '' && match[2] === '')) return { type: 'unsatisfiable' };

  let start;
  let end;
  if (match[1] === '') {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { type: 'unsatisfiable' };
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { type: 'unsatisfiable' };
    if (match[2] === '') {
      end = size - 1;
    } else {
      end = Number(match[2]);
      if (!Number.isSafeInteger(end) || end < start) return { type: 'unsatisfiable' };
      end = Math.min(end, size - 1);
    }
  }
  if (size <= 0 || start > end) return { type: 'unsatisfiable' };
  return { type: 'range', offset: start, length: end - start + 1 };
}

async function handleStream(request, env, id) {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed('GET, HEAD');

  const row = await env.DB.prepare(
    `SELECT id, r2_key, mime_type, filename FROM videos WHERE id = ? AND status = 'ready'`
  ).bind(id).first();
  if (!row) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');

  const head = await env.VIDEOS.head(row.r2_key);
  if (!head) throw new HttpError(404, 'The video file is missing from storage.', 'FILE_MISSING');

  const size = head.size;
  const etag = head.httpEtag || `"${row.id}"`;
  const contentType = head.httpMetadata?.contentType || row.mime_type || 'application/octet-stream';
  const commonHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=3600',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename="${asciiFilename(row.filename)}"`,
  };

  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers: { ...commonHeaders, 'Content-Length': String(size) } });
  }

  let range = parseRangeHeader(request.headers.get('Range'), size);
  if (range.type === 'range') {
    const ifRange = request.headers.get('If-Range');
    if (ifRange && ifRange.trim() !== etag) range = { type: 'full' };
  }

  if (range.type === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    if (range.type === 'range') {
      const object = await env.VIDEOS.get(row.r2_key, {
        range: { offset: range.offset, length: range.length },
      });
      if (!object) throw new HttpError(404, 'The video file is missing from storage.', 'FILE_MISSING');
      const rangeEnd = range.offset + range.length - 1;
      return new Response(object.body, {
        status: 206,
        headers: {
          ...commonHeaders,
          'Content-Range': `bytes ${range.offset}-${rangeEnd}/${size}`,
          'Content-Length': String(range.length),
        },
      });
    }

    const object = await env.VIDEOS.get(row.r2_key);
    if (!object) throw new HttpError(404, 'The video file is missing from storage.', 'FILE_MISSING');
    return new Response(object.body, {
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(size) },
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('R2 stream read failed:', id, error);
    throw new HttpError(502, 'Could not read the video from storage.', 'STORAGE_ERROR');
  }
}

async function handleThumbnail(request, env, id) {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed('GET, HEAD');

  const row = await env.DB.prepare(
    `SELECT thumbnail_key FROM videos WHERE id = ? AND status = 'ready'`
  ).bind(id).first();
  if (!row || !row.thumbnail_key) throw new HttpError(404, 'Thumbnail not found.', 'NOT_FOUND');

  const object = await env.VIDEOS.get(row.thumbnail_key);
  if (!object) throw new HttpError(404, 'Thumbnail not found.', 'NOT_FOUND');

  const etag = object.httpEtag;
  const cacheHeaders = {
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
  };
  const ifNoneMatch = request.headers.get('If-None-Match');
  if (ifNoneMatch && ifNoneMatch.split(',').map((tag) => tag.trim()).includes(etag)) {
    return new Response(null, { status: 304, headers: cacheHeaders });
  }

  return new Response(method === 'HEAD' ? null : object.body, {
    status: 200,
    headers: {
      ...cacheHeaders,
      'Content-Type': object.httpMetadata?.contentType || 'image/jpeg',
      'Content-Length': String(object.size),
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---------------------------------------------------------------------------
// Secret Creator Studio door + share-preview metadata
// ---------------------------------------------------------------------------

function studioShellHtml(panel) {
  const asset = (file) => `/${panel}/assets/${file}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex, nofollow, noarchive">
  <title>Creator Studio</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/css/base.css">
  <link rel="stylesheet" href="/css/feed.css">
  <link rel="stylesheet" href="/css/watch.css">
  <link rel="stylesheet" href="/css/upload.css">
  <link rel="stylesheet" href="${asset('admin.css')}">
</head>
<body class="is-studio">
  <div class="bg-decor" aria-hidden="true">
    <div class="bg-glow bg-glow--one"></div>
    <div class="bg-glow bg-glow--two"></div>
    <div class="bg-grid"></div>
    <div class="bg-noise"></div>
  </div>
  <main id="main" class="site-main" tabindex="-1"></main>
  <div id="toast-region" class="toast-region" aria-live="polite" aria-atomic="false"></div>
  <noscript><div class="noscript">Creator Studio needs JavaScript enabled.</div></noscript>
  <script type="module" src="${asset('main.js')}"></script>
</body>
</html>`;
}

/**
 * Serves the hidden studio only to a valid admin session on the secret
 * ADMIN_PATH. Every other request (guests, viewer accounts, wrong paths,
 * locked studio) falls through to the public assets/SPA 404 page, so the door
 * is indistinguishable from any URL that does not exist.
 */
async function handleStudioPanel(request, env, url, panel) {
  const method = request.method.toUpperCase();
  let session = null;
  if (adminConfigured(env)) {
    try {
      session = await getSession(request, env);
    } catch {
      session = null;
    }
  }
  if (!session || session.role !== 'admin') {
    // Bare panel URLs fall through to the SPA (which paints the normal "page
    // not found" screen). Asset-looking URLs get a real 404 instead of the
    // HTML shell, exactly like any other missing file on the site.
    const isAssetLike =
      url.pathname.startsWith(`/${panel}/assets/`) || /\.[a-z0-9]{1,8}$/i.test(url.pathname);
    if (isAssetLike) {
      return new Response(method === 'HEAD' || request.method.toUpperCase() === 'HEAD' ? null : 'Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    return env.ASSETS.fetch(request);
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        Allow: 'GET, HEAD',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const noindex = {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
  };

  const subpath = url.pathname.slice(panel.length + 2);
  if (subpath === 'assets' || subpath.startsWith('assets/')) {
    const file = subpath.slice('assets/'.length);
    const asset = Object.prototype.hasOwnProperty.call(STUDIO_ASSETS, file) ? STUDIO_ASSETS[file] : null;
    if (!asset) {
      return new Response('Not Found', {
        status: 404,
        headers: { ...noindex, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    return new Response(method === 'HEAD' ? null : asset[0], {
      status: 200,
      headers: { ...noindex, 'Content-Type': asset[1] },
    });
  }

  const html = studioShellHtml(panel);
  return new Response(method === 'HEAD' ? null : html, {
    status: 200,
    headers: { ...noindex, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function escapeAttr(value) {
  return safeText(value == null ? '' : String(value))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildSeoHead({ origin, siteName, title, description, url, type, image, imageWidth, imageHeight }) {
  const absUrl = new URL(url, origin).href;
  const absImage = new URL(image || OG_IMAGE_DEFAULT_PATH, origin).href;
  return [
    `<title>${escapeAttr(title)}</title>`,
    `<meta name="description" content="${escapeAttr(description)}">`,
    `<link rel="canonical" href="${escapeAttr(absUrl)}">`,
    `<meta property="og:type" content="${escapeAttr(type || 'website')}">`,
    `<meta property="og:site_name" content="${escapeAttr(siteName)}">`,
    `<meta property="og:title" content="${escapeAttr(title)}">`,
    `<meta property="og:description" content="${escapeAttr(description)}">`,
    `<meta property="og:url" content="${escapeAttr(absUrl)}">`,
    `<meta property="og:image" content="${escapeAttr(absImage)}">`,
    `<meta property="og:image:width" content="${Number(imageWidth) || OG_DEFAULT_WIDTH}">`,
    `<meta property="og:image:height" content="${Number(imageHeight) || OG_DEFAULT_HEIGHT}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeAttr(title)}">`,
    `<meta name="twitter:description" content="${escapeAttr(description)}">`,
    `<meta name="twitter:image" content="${escapeAttr(absImage)}">`,
  ].join('\n  ');
}

function replaceSeoBlock(html, head) {
  const block = `<!-- seo:start -->\n  ${head}\n  <!-- seo:end -->`;
  if (SEO_BLOCK_RE.test(html)) return html.replace(SEO_BLOCK_RE, () => block);
  return html.replace('</head>', () => `  ${block}\n</head>`);
}

/**
 * Home (`/`) and watch (`/watch/<id>`) documents get their title, description,
 * canonical URL, Open Graph and Twitter tags injected here so WhatsApp and
 * other link previews see the real video/site details before any JS runs.
 */
async function handlePublicDocument(request, env, url) {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return null;

  const path = url.pathname.replace(/\/+$/, '') || '/';
  let kind = '';
  let videoId = '';
  if (path === '/' || path === '/index.html') {
    kind = 'home';
  } else {
    const match = /^\/watch\/([A-Za-z0-9]{8,32})$/.exec(path);
    if (match) {
      kind = 'watch';
      videoId = match[1];
    }
  }
  if (!kind) return null;

  let template;
  try {
    const assetResponse = await env.ASSETS.fetch(
      new Request(new URL('/index.html', url.origin).toString(), {
        method: 'GET',
        headers: { Accept: 'text/html' },
      })
    );
    if (!assetResponse.ok) return null;
    template = await assetResponse.text();
  } catch (error) {
    console.warn('Could not load index.html for share metadata:', error?.message || error);
    return null;
  }

  const settings = await loadSettings(env);
  const origin = url.origin;
  let seo;

  if (kind === 'watch') {
    let video = null;
    try {
      video = await env.DB.prepare(
        `SELECT id, title, description, thumbnail_key FROM videos WHERE id = ? AND status = 'ready'`
      )
        .bind(videoId)
        .first();
    } catch (error) {
      console.warn('Watch metadata lookup failed:', error?.message || error);
    }
    if (video) {
      const hasThumb = Boolean(video.thumbnail_key);
      const summary = safeText(video.description || '').replace(/\s+/g, ' ').trim();
      seo = {
        siteName: settings.siteName,
        title: `${video.title} — ${settings.siteName}`,
        description: summary ? summary.slice(0, WATCH_META_DESCRIPTION_LENGTH) : settings.heroLead,
        url: `/watch/${encodeURIComponent(video.id)}`,
        type: 'video.other',
        image: hasThumb ? `/api/videos/${encodeURIComponent(video.id)}/thumbnail` : OG_IMAGE_DEFAULT_PATH,
        imageWidth: hasThumb ? THUMB_WIDTH : OG_DEFAULT_WIDTH,
        imageHeight: hasThumb ? THUMB_HEIGHT : OG_DEFAULT_HEIGHT,
      };
    } else {
      seo = {
        siteName: settings.siteName,
        title: `Video not found — ${settings.siteName}`,
        description: settings.heroLead,
        url: `/watch/${encodeURIComponent(videoId)}`,
        type: 'website',
        image: OG_IMAGE_DEFAULT_PATH,
        imageWidth: OG_DEFAULT_WIDTH,
        imageHeight: OG_DEFAULT_HEIGHT,
      };
    }
  } else {
    seo = {
      siteName: settings.siteName,
      title: `${settings.siteName} — ${settings.tagline}`,
      description: settings.heroLead,
      url: '/',
      type: 'website',
      image: OG_IMAGE_DEFAULT_PATH,
      imageWidth: OG_DEFAULT_WIDTH,
      imageHeight: OG_DEFAULT_HEIGHT,
    };
  }

  const html = replaceSeoBlock(template, buildSeoHead({ origin, ...seo }));
  return new Response(method === 'HEAD' ? null : html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---------------------------------------------------------------------------
// API router
// ---------------------------------------------------------------------------

async function handleApi(request, env, ctx, url) {
  const method = request.method.toUpperCase();
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

  if (parts.length === 2 && parts[1] === 'config') {
    if (method !== 'GET') throw methodNotAllowed('GET');
    return json(getConfig(env));
  }
  if (parts.length === 2 && parts[1] === 'stats') {
    if (method !== 'GET') throw methodNotAllowed('GET');
    return getStats(env);
  }
  if (parts.length === 2 && parts[1] === 'settings') {
    if (method !== 'GET') throw methodNotAllowed('GET');
    return getSettingsEndpoint(env);
  }

  if (parts[1] === 'auth' && parts.length === 3) {
    if (parts[2] === 'signup') {
      if (method !== 'POST') throw methodNotAllowed('POST');
      return authSignup(request, env);
    }
    if (parts[2] === 'login') {
      if (method !== 'POST') throw methodNotAllowed('POST');
      return authLogin(request, env);
    }
    if (parts[2] === 'logout') {
      if (method !== 'POST') throw methodNotAllowed('POST');
      return authLogout(request, env);
    }
    if (parts[2] === 'session') {
      if (method !== 'GET') throw methodNotAllowed('GET');
      return authSession(request, env);
    }
  }

  if (parts[1] === 'admin') {
    if (parts.length === 3 && parts[2] === 'overview') {
      if (method !== 'GET') throw methodNotAllowed('GET');
      return getAdminOverview(request, env);
    }
    if (parts.length === 3 && parts[2] === 'settings') {
      if (method !== 'PUT') throw methodNotAllowed('PUT');
      return updateSettings(request, env);
    }
    if (parts.length === 3 && parts[2] === 'videos') {
      if (method !== 'GET') throw methodNotAllowed('GET');
      return listAdminVideos(request, env, url);
    }
    if (parts.length === 4 && parts[2] === 'videos') {
      const id = parts[3];
      if (!ID_RE.test(id || '')) throw new HttpError(404, 'Video not found.', 'NOT_FOUND');
      if (method === 'PATCH') return updateAdminVideo(request, env, id);
      if (method === 'DELETE') return deleteVideo(request, env, id);
      throw methodNotAllowed('PATCH, DELETE');
    }
    throw new HttpError(404, 'API endpoint not found.', 'NOT_FOUND');
  }

  if (parts[1] === 'videos') {
    if (parts.length === 2) {
      if (method !== 'GET') throw methodNotAllowed('GET');
      return listVideos(env, url);
    }

    const id = parts[2];
    if (!ID_RE.test(id || '')) throw new HttpError(404, 'Not found.', 'NOT_FOUND');

    if (parts.length === 3) {
      if (method === 'GET') return getVideoDetail(env, id);
      throw methodNotAllowed('GET');
    }

    if (parts.length === 4) {
      const action = parts[3];
      if (action === 'stream') return handleStream(request, env, id);
      if (action === 'thumbnail') return handleThumbnail(request, env, id);
      if (action === 'view') {
        if (method !== 'POST') throw methodNotAllowed('POST');
        return recordView(env, id);
      }
      if (action === 'like') {
        if (method !== 'POST') throw methodNotAllowed('POST');
        return toggleLike(request, env, id);
      }
    }
  }

  if (parts[1] === 'uploads') {
    if (parts.length === 3 && parts[2] === 'init') {
      if (method !== 'POST') throw methodNotAllowed('POST');
      return initUpload(request, env, ctx);
    }

    const id = parts[2];
    if (!ID_RE.test(id || '')) throw new HttpError(404, 'Not found.', 'NOT_FOUND');

    if (parts.length === 3) {
      if (method !== 'DELETE') throw methodNotAllowed('DELETE');
      return abortUpload(request, env, id);
    }
    if (parts.length === 4 && parts[3] === 'complete') {
      if (method !== 'POST') throw methodNotAllowed('POST');
      return completeUpload(request, env, id);
    }
    if (parts.length === 5 && parts[3] === 'parts') {
      if (method !== 'PUT') throw methodNotAllowed('PUT');
      if (!/^\d{1,5}$/.test(parts[4])) throw new HttpError(400, 'Invalid part number.', 'INVALID_PART');
      return uploadPart(request, env, id, Number(parts[4]));
    }
  }

  throw new HttpError(404, 'API endpoint not found.', 'NOT_FOUND');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, ctx, url);
      } catch (error) {
        const isHead = request.method.toUpperCase() === 'HEAD';
        const isMedia = /\/(stream|thumbnail)$/.test(url.pathname);

        if (error instanceof HttpError) {
          if (isHead) {
            return new Response(null, {
              status: error.status,
              headers: { 'Cache-Control': 'no-store', ...error.headers },
            });
          }
          if (isMedia) {
            return new Response(error.message, {
              status: error.status,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'no-store',
                ...error.headers,
              },
            });
          }
          return json({ error: error.message, code: error.code }, error.status, error.headers);
        }

        console.error('Unhandled API error:', error && error.stack ? error.stack : error);
        if (isHead) return new Response(null, { status: 500 });
        if (isMedia) {
          return new Response('Internal Server Error', {
            status: 500,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
          });
        }
        return json(
          { error: 'Something went wrong on the server. Please try again.', code: 'INTERNAL_ERROR' },
          500
        );
      }
    }

    // Secret Creator Studio panel: intercepted before static assets so only a
    // valid admin session on /<ADMIN_PATH> ever receives studio files.
    const panel = adminPath(env);
    if (panel && (url.pathname === `/${panel}` || url.pathname.startsWith(`/${panel}/`))) {
      try {
        return await handleStudioPanel(request, env, url, panel);
      } catch (error) {
        console.error('Studio panel error:', error && error.stack ? error.stack : error);
        return new Response('Internal Server Error', {
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
    }

    // Home + watch documents get share-preview (Open Graph / Twitter) metadata.
    const documentResponse = await handlePublicDocument(request, env, url).catch((error) => {
      console.warn('Document metadata injection skipped:', error?.message || error);
      return null;
    });
    if (documentResponse) return documentResponse;

    // Static assets, SPA navigation fallback and any other non-API request.
    return env.ASSETS.fetch(request);
  },
};
