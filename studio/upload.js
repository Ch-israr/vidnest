import { getCurrentSettings } from '/js/shared.js';
import { api } from '/js/util.js';

const EXTENSION_MIME = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
};

const MAX_ATTEMPTS = 3;
const PART_TIMEOUT_MS = 180000;

const COVER_PALETTES = {
  Music: ['#ff5f6d', '#ffb347'],
  Tech: ['#4f7cff', '#25d0e8'],
  Gaming: ['#9b5cff', '#ff4fa3'],
  Education: ['#2b8cff', '#6d5cff'],
  Travel: ['#0f9b8e', '#8fd14f'],
  Food: ['#f26a2e', '#ffcf3f'],
  Comedy: ['#ff7a18', '#ff3d77'],
  Film: ['#6f4cff', '#2d8cff'],
  Sports: ['#0aa6c2', '#3ddc84'],
  Other: ['#ff6a3d', '#ffd166'],
};

export function abortError() {
  return new DOMException('Upload cancelled.', 'AbortError');
}

function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 20;
}

function isRetryable(error) {
  if (!error) return false;
  if (isAbortError(error)) return false;
  if (!error.status) return true; // network error / timeout
  return error.status === 408 || error.status === 429 || error.status >= 500;
}

function resolveMime(file) {
  const extension = (file.name.split('.').pop() || '').toLowerCase();
  return { declared: String(file.type || '').toLowerCase(), byExtension: EXTENSION_MIME[extension] || '' };
}

export function resolveVideoMime(file, allowedTypes = []) {
  const { declared, byExtension } = resolveMime(file);
  if (declared && (allowedTypes.length === 0 || allowedTypes.includes(declared))) return declared;
  if (byExtension && (allowedTypes.length === 0 || allowedTypes.includes(byExtension))) return byExtension;
  return '';
}

export function suggestTitleFromFilename(filename) {
  const base = String(filename || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return '';
  return base.slice(0, 120);
}

// ---------------------------------------------------------------------------
// Local video analysis: duration, dimensions and an automatic cover frame
// ---------------------------------------------------------------------------

function waitForMediaEvent(element, eventName, { timeout = 15000, rejectEvents = ['error'], timeoutMessage = 'The video took too long to load.' } = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      element.removeEventListener(eventName, onSuccess);
      rejectEvents.forEach((name) => element.removeEventListener(name, onFailure));
      if (error) reject(error);
      else resolve();
    };
    const onSuccess = () => finish();
    const onFailure = () => finish(new Error('This browser could not decode the video.'));
    const timer = window.setTimeout(() => finish(new Error(timeoutMessage)), timeout);
    element.addEventListener(eventName, onSuccess, { once: true });
    rejectEvents.forEach((name) => element.addEventListener(name, onFailure, { once: true }));
  });
}

async function seekVideo(video, time) {
  if (video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.05) return;
  const seeked = waitForMediaEvent(video, 'seeked', {
    timeout: 7000,
    timeoutMessage: 'Could not jump to the cover frame.',
  });
  try {
    video.currentTime = time;
  } catch (error) {
    seeked.catch(() => {});
    throw error;
  }
  await seeked;
  if (video.readyState < 2) {
    await waitForMediaEvent(video, 'loadeddata', {
      timeout: 5000,
      timeoutMessage: 'The cover frame is not ready.',
    });
  }
}

function drawVideoFrame(video) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) throw new Error('No video frame is available.');

  const width = 640;
  const height = 360;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');

  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const cropWidth = width / scale;
  const cropHeight = height / scale;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    video,
    (sourceWidth - cropWidth) / 2,
    (sourceHeight - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    width,
    height
  );

  const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('Could not encode the cover frame.');
  return dataUrl;
}

/** Designed fallback cover, used only if the browser cannot grab a video frame. */
export function makePlaceholderCover(category = 'Other') {
  const palette = COVER_PALETTES[category] || COVER_PALETTES.Other;
  const width = 640;
  const height = 360;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');

  const background = context.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, palette[0]);
  background.addColorStop(1, palette[1]);
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);

  const glow = context.createRadialGradient(width * 0.76, height * 0.2, 10, width * 0.76, height * 0.2, width * 0.75);
  glow.addColorStop(0, 'rgba(255,255,255,0.34)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, width, height);

  context.strokeStyle = 'rgba(255,255,255,0.16)';
  context.lineWidth = 2;
  for (let i = -height; i < width; i += 56) {
    context.beginPath();
    context.moveTo(i, height);
    context.lineTo(i + height, 0);
    context.stroke();
  }

  context.fillStyle = 'rgba(10,10,12,0.28)';
  context.beginPath();
  context.arc(width * 0.5, height * 0.5, 62, 0, Math.PI * 2);
  context.fill();

  context.fillStyle = '#ffffff';
  context.beginPath();
  context.moveTo(width * 0.5 - 18, height * 0.5 - 28);
  context.lineTo(width * 0.5 - 18, height * 0.5 + 28);
  context.lineTo(width * 0.5 + 34, height * 0.5);
  context.closePath();
  context.fill();

  context.font = '700 21px sans-serif';
  context.textBaseline = 'alphabetic';
  context.fillStyle = 'rgba(255,255,255,0.94)';
  context.fillText(String(category).toUpperCase(), 30, height - 32);
  context.font = '600 13px sans-serif';
  context.textAlign = 'right';
  context.fillStyle = 'rgba(255,255,255,0.7)';
  const coverBrand = String(getCurrentSettings().siteName || 'VidNest').toUpperCase().slice(0, 24);
  context.fillText(coverBrand, width - 30, height - 32);

  return canvas.toDataURL('image/jpeg', 0.82);
}

/**
 * Reads a local video file in the browser. Resolves with duration, dimensions
 * and a JPEG cover (data URL). Rejects if the browser cannot decode the file,
 * so we never publish a video that visitors would not be able to play.
 */
export async function analyzeVideoFile(file, category = 'Other') {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;

  try {
    const metadataLoaded = waitForMediaEvent(video, 'loadedmetadata', {
      timeout: 20000,
      timeoutMessage: 'Reading this video took too long.',
    });
    video.src = objectUrl;
    video.load();
    await metadataLoaded;

    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error('Could not read the video duration.');
    }
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) throw new Error('Could not read the video dimensions.');

    let thumbnail = null;
    const targetTime = duration > 2 ? Math.min(Math.max(duration * 0.15, 0.5), 8, duration - 0.1) : duration * 0.3;

    for (const attemptTime of [targetTime, 0]) {
      try {
        await seekVideo(video, attemptTime);
        thumbnail = drawVideoFrame(video);
        if (thumbnail) break;
      } catch {
        // Try the next candidate frame, then fall back to the designed cover.
      }
    }
    if (!thumbnail) thumbnail = makePlaceholderCover(category);

    return {
      durationSeconds: Math.round(duration * 100) / 100,
      width,
      height,
      thumbnail,
      file,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    try {
      video.load();
    } catch {
      /* ignore */
    }
    URL.revokeObjectURL(objectUrl);
  }
}

// ---------------------------------------------------------------------------
// Multipart upload client
// ---------------------------------------------------------------------------

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function putPart({ id, uploadId, partNumber, chunk, signal, onChunkProgress }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open(
      'PUT',
      `/api/uploads/${encodeURIComponent(id)}/parts/${partNumber}?uploadId=${encodeURIComponent(uploadId)}`
    );
    xhr.responseType = 'text';
    xhr.timeout = PART_TIMEOUT_MS;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');

    const onAbort = () => xhr.abort();
    const cleanup = () => signal?.removeEventListener('abort', onAbort);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onChunkProgress?.(event.loaded, event.total);
    };

    xhr.onload = () => {
      cleanup();
      let data = null;
      try {
        data = JSON.parse(xhr.responseText || 'null');
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.etag) {
        resolve(data);
        return;
      }
      const error = new Error(data?.error || `Part ${partNumber} could not be uploaded (HTTP ${xhr.status}).`);
      error.status = xhr.status;
      error.code = data?.code;
      reject(error);
    };

    xhr.onerror = () => {
      cleanup();
      const error = new Error('Network problem while uploading. Retrying may help.');
      error.isNetwork = true;
      reject(error);
    };

    xhr.ontimeout = () => {
      cleanup();
      const error = new Error('A chunk of the upload timed out.');
      error.isTimeout = true;
      reject(error);
    };

    xhr.onabort = () => {
      cleanup();
      reject(abortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.send(chunk);
  });
}

async function abortUploadSession(id, uploadId) {
  await api(`/api/uploads/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: { uploadId },
  });
}

/**
 * Uploads a video to R2 in multipart chunks via the Worker.
 *
 * @param {object} options
 * @param {File} options.file
 * @param {object} options.metadata  title, description, category, tags, creator, filename, mimeType, sizeBytes, durationSeconds, width, height
 * @param {string|null} options.thumbnail JPEG data URL
 * @param {(progress: object) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<object>} The published video
 */
export async function uploadVideo({ file, metadata, thumbnail, onProgress, signal }) {
  let session = null;
  let completedBytes = 0;
  let speed = 0;
  let lastTime = performance.now();
  let lastBytes = 0;
  let currentPart = 0;
  let totalParts = Math.ceil(file.size / (8 * 1024 * 1024));

  const report = (stage, loadedBytes, extra = {}) => {
    if (typeof onProgress !== 'function') return;
    const clamped = Math.max(0, Math.min(file.size, loadedBytes));
    onProgress({
      stage,
      loadedBytes: clamped,
      totalBytes: file.size,
      percent: Math.round((clamped / file.size) * 100),
      speedBps: Math.max(0, Math.round(speed)),
      partNumber: currentPart,
      totalParts,
      ...extra,
    });
  };

  const sampleSpeed = (absoluteBytes) => {
    const now = performance.now();
    const elapsed = (now - lastTime) / 1000;
    if (elapsed >= 0.35) {
      const instant = Math.max(0, (absoluteBytes - lastBytes) / elapsed);
      speed = speed > 0 ? speed * 0.55 + instant * 0.45 : instant;
      lastTime = now;
      lastBytes = absoluteBytes;
    }
  };

  try {
    report('initializing', 0);
    session = await api('/api/uploads/init', {
      method: 'POST',
      body: metadata,
      signal,
    });

    const { id, uploadId, partSizeBytes } = session;
    totalParts = Math.ceil(file.size / partSizeBytes);
    lastTime = performance.now();
    lastBytes = 0;

    const uploadedParts = [];

    for (let index = 0; index < totalParts; index++) {
      if (signal?.aborted) throw abortError();
      currentPart = index + 1;
      const start = index * partSizeBytes;
      const end = Math.min(file.size, start + partSizeBytes);
      const chunk = file.slice(start, end);
      let uploadedPart = null;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        report('uploading', start, { attempt });
        try {
          uploadedPart = await putPart({
            id,
            uploadId,
            partNumber: currentPart,
            chunk,
            signal,
            onChunkProgress: (loaded) => {
              const absolute = start + Math.min(loaded, chunk.size);
              sampleSpeed(absolute);
              report('uploading', absolute, { attempt });
            },
          });
          break;
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw abortError();
          if (!isRetryable(error) || attempt === MAX_ATTEMPTS) throw error;
          report('retrying', start, { attempt, retryInMs: 700 * attempt });
          await wait(700 * attempt, signal);
        }
      }

      completedBytes = end;
      uploadedParts.push({ partNumber: uploadedPart.partNumber, etag: uploadedPart.etag });
      lastTime = performance.now();
      lastBytes = completedBytes;
      report('uploading', completedBytes, { attempt: 1 });
    }

    report('finalizing', completedBytes);
    const result = await api(`/api/uploads/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      body: { uploadId, parts: uploadedParts, thumbnail: thumbnail || null },
      signal,
    });

    speed = 0;
    report('done', file.size);
    return result.video;
  } catch (error) {
    if (session?.id && session?.uploadId) {
      try {
        await abortUploadSession(session.id, session.uploadId);
      } catch {
        // The draft expires automatically on the server if abort fails.
      }
    }
    if (signal?.aborted || isAbortError(error)) throw abortError();
    throw error;
  }
}
