import { storageGet, storageSet } from './util.js';

/**
 * Continue Watching — device-local watch progress.
 *
 * Only the video id, playback position and durations are stored (in
 * localStorage). No account data is saved here. Progress older than 45 days
 * and finished videos are dropped automatically.
 */

const STORAGE_KEY = 'vidnest:continue-watching:v1';
const MAX_ENTRIES = 12;
const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9]{8,32}$/;
const MIN_START_SECONDS = 2;
const NEAR_END_SECONDS = 5;

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const position = Number(raw.position);
  const duration = Number(raw.duration);
  const updatedAt = Number(raw.updatedAt);
  if (!ID_RE.test(id)) return null;
  if (!Number.isFinite(position) || position < 0) return null;
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  return {
    id,
    position: Math.min(position, duration),
    duration,
    updatedAt,
  };
}

function writeEntries(entries) {
  const list = entries
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_ENTRIES);
  storageSet(STORAGE_KEY, JSON.stringify(list));
  return list;
}

function readEntries() {
  let parsed = null;
  try {
    parsed = JSON.parse(storageGet(STORAGE_KEY) || '[]');
  } catch {
    parsed = [];
  }
  if (!Array.isArray(parsed)) return [];
  const now = Date.now();
  const seen = new Set();
  const entries = [];
  for (const raw of parsed) {
    const entry = normalizeEntry(raw);
    if (!entry || seen.has(entry.id)) continue;
    if (now - entry.updatedAt > MAX_AGE_MS) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  return entries.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_ENTRIES);
}

/** All unfinished videos, most recently watched first. */
export function getContinueEntries() {
  const entries = readEntries();
  // Drop finished entries that might come from an older browser tab.
  return entries.filter(
    (entry) => entry.position >= MIN_START_SECONDS && entry.position < entry.duration * 0.97 && entry.duration - entry.position > NEAR_END_SECONDS
  );
}

/** Saved progress for one video, or null. */
export function getContinueProgress(id) {
  if (!ID_RE.test(String(id || ''))) return null;
  return readEntries().find((entry) => entry.id === id) || null;
}

/** Persists progress while a video plays; finished clips are removed. */
export function saveContinueProgress({ id, position, duration }) {
  const videoId = String(id || '');
  const total = Number(duration);
  const current = Number(position);
  if (!ID_RE.test(videoId) || !Number.isFinite(total) || total <= 0 || !Number.isFinite(current)) return null;
  const pos = Math.max(0, Math.min(current, total));
  const entries = readEntries();
  const index = entries.findIndex((entry) => entry.id === videoId);

  const finished = pos >= total * 0.97 || total - pos <= NEAR_END_SECONDS;
  if (finished) {
    if (index >= 0) {
      entries.splice(index, 1);
      writeEntries(entries);
    }
    return null;
  }

  // Ignore the first instant of playback unless the video was already saved
  // (prevents a plain page visit from filling Continue Watching).
  if (pos < MIN_START_SECONDS && index < 0) return null;

  const entry = { id: videoId, position: pos, duration: total, updatedAt: Date.now() };
  if (index >= 0) entries[index] = entry;
  else entries.push(entry);
  writeEntries(entries);
  return entry;
}

/** Removes one video from Continue Watching. */
export function clearContinueProgress(id) {
  const videoId = String(id || '');
  if (!ID_RE.test(videoId)) return;
  const entries = readEntries();
  const next = entries.filter((entry) => entry.id !== videoId);
  if (next.length !== entries.length) writeEntries(next);
}
