import { icon } from '/js/icons.js';
import {
  escapeHtml,
  formatBytes,
  formatDuration,
  showToast,
} from '/js/util.js';
import {
  analyzeVideoFile,
  resolveVideoMime,
  suggestTitleFromFilename,
  uploadVideo,
} from './upload.js';
import {
  fileSizeLimitLabel,
  getCurrentSettings,
  scrollBehavior,
  setPageMeta,
} from '/js/shared.js';

function uploadMarkup(config) {
  const maxLabel = fileSizeLimitLabel(config.maxFileSizeBytes);
  const categoryOptions = config.categories
    .map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`)
    .join('');

  return `<div class="upload-page studio-upload">
    <header class="page-head">
      <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> Creator Studio · Upload</p>
      <h1 class="page-head__title">Add something worth <em>watching.</em></h1>
      <p class="page-lead">Pick a video and add a few details. It uploads straight to Cloudflare R2 in resilient chunks, gets indexed in D1, and goes live for viewers the moment it finishes.</p>
    </header>

    <div class="upload-layout">
      <form class="panel upload-form" id="upload-form" novalidate>
        <div class="dropzone" id="dropzone" role="button" tabindex="0" aria-label="Choose a video file to upload">
          <input type="file" id="file-input" accept="video/mp4,video/webm,video/quicktime,video/x-m4v,video/ogg,.mp4,.webm,.mov,.m4v,.ogv" hidden>

          <div class="dropzone__empty" id="dropzone-empty">
            <span class="dropzone__icon" aria-hidden="true">${icon('upload')}</span>
            <h2 class="dropzone__title">Drop your video here</h2>
            <p class="dropzone__or">or <span class="dropzone__browse">browse files</span> from your device</p>
            <p class="dropzone__hint">MP4, WebM, MOV, M4V or OGV · up to ${escapeHtml(maxLabel)}</p>
          </div>

          <div class="dropzone__selected" id="dropzone-selected" hidden>
            <div class="preview-shell">
              <video id="local-preview" class="local-preview" controls playsinline preload="metadata"></video>
            </div>
            <div class="selected-file">
              <span class="file-badge" aria-hidden="true">${icon('film')}</span>
              <div class="selected-file__info">
                <strong id="selected-name"></strong>
                <span id="selected-meta"></span>
              </div>
              <button type="button" class="btn btn-ghost btn--sm" id="replace-file-btn">${icon('retry')} Replace</button>
            </div>
            <div class="analysis-status" id="analysis-status" role="status" aria-live="polite"></div>
          </div>
        </div>

        <div class="form-error" id="form-error" role="alert" hidden></div>

        <div class="form-grid">
          <div class="field field--full">
            <label for="title">Title <span class="req" aria-hidden="true">*</span></label>
            <input id="title" name="title" type="text" maxlength="${config.maxTitleLength}" placeholder="e.g. Sunset timelapse over the lake" autocomplete="off" required>
            <div class="field-meta"><span>A clear, catchy name works best.</span><span><span id="title-count">0</span>/${config.maxTitleLength}</span></div>
          </div>

          <div class="field">
            <label for="creator">Creator</label>
            <input id="creator" name="creator" type="text" maxlength="${config.maxCreatorLength}" placeholder="Your name or channel" autocomplete="name">
          </div>

          <div class="field">
            <label for="category">Category</label>
            <div class="select-wrap">
              <select id="category" name="category">${categoryOptions}</select>
              ${icon('arrowDown', 'select-chevron')}
            </div>
          </div>

          <div class="field field--full">
            <label for="description">Description</label>
            <textarea id="description" name="description" rows="4" maxlength="${config.maxDescriptionLength}" placeholder="Tell viewers what this video is about…"></textarea>
            <div class="field-meta"><span>Optional — shown on the watch page under the player.</span><span><span id="desc-count">0</span>/${config.maxDescriptionLength}</span></div>
          </div>

          <div class="field field--full">
            <label for="tags">Tags</label>
            <input id="tags" name="tags" type="text" maxlength="200" placeholder="travel, sunset, timelapse" autocomplete="off">
            <div class="field-meta"><span>Comma separated, up to ${config.maxTags} tags — they help visitors search.</span></div>
          </div>
        </div>

        <div class="upload-progress" id="upload-progress" hidden>
          <div class="progress-head">
            <div>
              <p class="eyebrow" id="progress-stage">STARTING</p>
              <h3 id="progress-title">Preparing your upload…</h3>
            </div>
            <span class="progress-percent" id="progress-percent">0%</span>
          </div>
          <div class="progress-track" id="progress-track" role="progressbar" aria-label="Upload progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
            <div class="progress-fill" id="progress-fill"></div>
          </div>
          <div class="progress-meta">
            <span id="progress-bytes">0 B / 0 B</span>
            <span id="progress-speed"></span>
            <span id="progress-parts"></span>
          </div>
          <div class="progress-error" id="progress-error" role="alert" hidden></div>
          <div class="progress-actions">
            <button type="button" class="btn btn-ghost" id="cancel-upload-btn">${icon('x')} <span>Cancel upload</span></button>
            <button type="button" class="btn btn-primary" id="retry-upload-btn" hidden>${icon('retry')} Try again</button>
          </div>
        </div>

        <div class="upload-submit" id="upload-submit">
          <button type="submit" class="btn btn-primary btn--lg" id="publish-btn" disabled>${icon('upload')} Publish video</button>
          <p class="upload-submit__note">${icon('lock')} Only you can publish — visitors of the public site can watch, like and share, but never upload.</p>
        </div>
      </form>

      <aside class="upload-aside" aria-label="Upload information">
        <section class="panel aside-card">
          <p class="eyebrow">Under the hood</p>
          <h2>What happens when you publish</h2>
          <ol class="pipeline-list">
            <li>
              <span class="pipeline-step">01</span>
              <div>
                <h3>${icon('upload')} Chunks to R2</h3>
                <p>Your file is split into 8 MB parts with automatic retries, then stored in Cloudflare R2 object storage.</p>
              </div>
            </li>
            <li>
              <span class="pipeline-step">02</span>
              <div>
                <h3>${icon('database')} Indexed in D1</h3>
                <p>Title, tags, duration, views and likes are saved in a serverless SQLite database at the edge.</p>
              </div>
            </li>
            <li>
              <span class="pipeline-step">03</span>
              <div>
                <h3>${icon('globe')} Streamed from the edge</h3>
                <p>Viewers get fast HTTP range requests straight from Cloudflare — so seeking works without transcoding.</p>
              </div>
            </li>
          </ol>
        </section>

        <section class="panel aside-card">
          <p class="eyebrow">Playback tips</p>
          <h2>Make it smooth for everyone</h2>
          <ul class="tip-list">
            <li>${icon('check')} <span><strong>MP4 (H.264 + AAC)</strong> plays in practically every browser.</span></li>
            <li>${icon('check')} <span>WebM, MOV, M4V and OGV work too, but playback depends on the viewer’s browser.</span></li>
            <li>${icon('check')} <span>The cover image is captured automatically from around 15% into the video.</span></li>
          </ul>
        </section>

        <section class="panel aside-card aside-card--accent">
          <span class="aside-card__icon" aria-hidden="true">${icon('zap')}</span>
          <div>
            <h2>Publish now, edit later</h2>
            <p>Made a typo or want a better title? Change any detail from the Videos tab in seconds.</p>
          </div>
        </section>
      </aside>
    </div>
  </div>`;
}

/**
 * Creator Studio uploader. Mounts inside the studio outlet; upload requests
 * ride on the signed-in admin session cookie (the Worker checks the role).
 */
export function renderAdminUpload(ctx) {
  const { outlet, isActive, addCleanup, setUploadActive, onAuthRequired, onUploaded, config } = ctx;
  setPageMeta(`Upload a video — Creator Studio — ${getCurrentSettings().siteName}`);
  setUploadActive(null);

  outlet.innerHTML = `<div class="upload-loading"><span class="spinner" aria-hidden="true"></span><p>Preparing the uploader…</p></div>`;

  if (!isActive()) return;
  outlet.innerHTML = uploadMarkup(config);
  setupUploadView({ outlet, config, isActive, addCleanup, setUploadActive, onAuthRequired, onUploaded });
}

function setupUploadView({ outlet, config, isActive, addCleanup, setUploadActive, onAuthRequired, onUploaded }) {
  const owner = Symbol('studio-upload-view');

  const form = outlet.querySelector('#upload-form');
  const dropzone = outlet.querySelector('#dropzone');
  const dropzoneEmpty = outlet.querySelector('#dropzone-empty');
  const dropzoneSelected = outlet.querySelector('#dropzone-selected');
  const fileInput = outlet.querySelector('#file-input');
  const localPreview = outlet.querySelector('#local-preview');
  const replaceBtn = outlet.querySelector('#replace-file-btn');
  const selectedName = outlet.querySelector('#selected-name');
  const selectedMeta = outlet.querySelector('#selected-meta');
  const analysisStatus = outlet.querySelector('#analysis-status');
  const errorEl = outlet.querySelector('#form-error');

  const titleInput = outlet.querySelector('#title');
  const creatorInput = outlet.querySelector('#creator');
  const categorySelect = outlet.querySelector('#category');
  const descriptionInput = outlet.querySelector('#description');
  const tagsInput = outlet.querySelector('#tags');
  const titleCount = outlet.querySelector('#title-count');
  const descCount = outlet.querySelector('#desc-count');
  const publishBtn = outlet.querySelector('#publish-btn');

  const progressPanel = outlet.querySelector('#upload-progress');
  const progressStage = outlet.querySelector('#progress-stage');
  const progressTitle = outlet.querySelector('#progress-title');
  const progressPercent = outlet.querySelector('#progress-percent');
  const progressTrack = outlet.querySelector('#progress-track');
  const progressFill = outlet.querySelector('#progress-fill');
  const progressBytes = outlet.querySelector('#progress-bytes');
  const progressSpeed = outlet.querySelector('#progress-speed');
  const progressParts = outlet.querySelector('#progress-parts');
  const progressError = outlet.querySelector('#progress-error');
  const cancelBtn = outlet.querySelector('#cancel-upload-btn');
  const retryBtn = outlet.querySelector('#retry-upload-btn');

  categorySelect.value = config.categories.includes('Other') ? 'Other' : config.categories[0] || 'Other';

  const state = {
    file: null,
    previewUrl: null,
    mime: '',
    meta: null,
    thumbnail: null,
    analyzing: false,
    uploading: false,
    locked: false,
    controller: null,
    selectedAt: 0,
    lastAutoTitle: '',
    pending: null,
  };
  let activeHandle = null;

  // -------------------------------------------------------------------------
  // Error & lock helpers
  // -------------------------------------------------------------------------

  function hideError() {
    errorEl.hidden = true;
    errorEl.replaceChildren();
  }

  function showError(message, { focus = null } = {}) {
    errorEl.innerHTML = `${icon('alert')}<span></span>`;
    errorEl.querySelector('span').textContent = message;
    errorEl.hidden = false;
    if (focus && typeof focus.focus === 'function') focus.focus({ preventScroll: true });
    errorEl.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }

  function syncPublish() {
    publishBtn.disabled = state.uploading || state.locked || state.analyzing || !state.file || !state.meta;
  }

  function setLocked(locked) {
    state.locked = locked;
    form
      .querySelectorAll('.form-grid input, .form-grid select, .form-grid textarea, #replace-file-btn, #file-input')
      .forEach((element) => {
        element.disabled = locked;
      });
    dropzone.classList.toggle('is-locked', locked);
    dropzone.setAttribute('aria-disabled', String(locked));
    if (locked) publishBtn.disabled = true;
    else syncPublish();
  }

  function updateCounters() {
    titleCount.textContent = String(titleInput.value.length);
    descCount.textContent = String(descriptionInput.value.length);
  }

  // -------------------------------------------------------------------------
  // Dropzone & file selection
  // -------------------------------------------------------------------------

  function revokePreview() {
    if (state.previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = null;
    }
    try {
      localPreview.pause();
      localPreview.removeAttribute('poster');
      localPreview.removeAttribute('src');
      localPreview.load();
    } catch {
      /* ignore */
    }
  }

  function showEmptyDropzone() {
    dropzoneEmpty.hidden = false;
    dropzoneSelected.hidden = true;
    dropzone.classList.remove('has-file', 'is-dragover');
    dropzone.setAttribute('role', 'button');
    dropzone.setAttribute('tabindex', '0');
    dropzone.setAttribute('aria-label', 'Choose a video file to upload');
  }

  function showSelectedDropzone() {
    dropzoneEmpty.hidden = true;
    dropzoneSelected.hidden = false;
    dropzone.classList.add('has-file');
    dropzone.classList.remove('is-dragover');
    dropzone.removeAttribute('role');
    dropzone.removeAttribute('tabindex');
    dropzone.removeAttribute('aria-label');
  }

  function clearSelection({ clearTitle = true } = {}) {
    state.selectedAt += 1;
    state.file = null;
    state.mime = '';
    state.meta = null;
    state.thumbnail = null;
    state.analyzing = false;
    revokePreview();
    selectedName.textContent = '';
    selectedMeta.textContent = '';
    analysisStatus.replaceChildren();
    analysisStatus.classList.remove('is-ready');
    fileInput.value = '';
    if (clearTitle && titleInput.value === state.lastAutoTitle) titleInput.value = '';
    state.lastAutoTitle = '';
    showEmptyDropzone();
    hideError();
    updateCounters();
    syncPublish();
  }

  async function handleFile(file) {
    if (!file || state.uploading || state.locked) return;
    hideError();

    const mime = resolveVideoMime(file, config.allowedMimeTypes);
    if (!mime) {
      showError('That file type isn’t supported here. Choose an MP4, WebM, MOV, M4V or OGV video.');
      fileInput.value = '';
      return;
    }
    if (file.size <= 0) {
      showError('This file is empty. Pick a video with something in it.');
      fileInput.value = '';
      return;
    }
    if (file.size > config.maxFileSizeBytes) {
      showError(
        `That file is ${formatBytes(file.size)}. The maximum upload size here is ${fileSizeLimitLabel(config.maxFileSizeBytes)}.`
      );
      fileInput.value = '';
      return;
    }

    // A new selection invalidates any analysis still running for the old one.
    const selection = ++state.selectedAt;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(file);
    state.file = file;
    state.mime = mime;
    state.meta = null;
    state.thumbnail = null;
    state.analyzing = true;

    showSelectedDropzone();
    localPreview.pause();
    localPreview.removeAttribute('poster');
    localPreview.src = state.previewUrl;
    localPreview.load();
    selectedName.textContent = file.name;
    selectedMeta.textContent = `${formatBytes(file.size)} · reading video details…`;
    analysisStatus.classList.remove('is-ready');
    analysisStatus.innerHTML = `<span class="spinner spinner--sm" aria-hidden="true"></span><span>Reading video &amp; choosing a cover frame…</span>`;

    const suggested = suggestTitleFromFilename(file.name) || 'Untitled video';
    if (!titleInput.value.trim() || titleInput.value === state.lastAutoTitle) {
      titleInput.value = suggested;
      state.lastAutoTitle = suggested;
    }
    updateCounters();
    syncPublish();

    try {
      const result = await analyzeVideoFile(file, categorySelect.value || 'Other');
      if (selection !== state.selectedAt || state.file !== file || !isActive()) return;

      state.meta = result;
      state.thumbnail = result.thumbnail;
      state.analyzing = false;
      localPreview.poster = result.thumbnail;
      selectedMeta.textContent = `${formatBytes(file.size)} · ${formatDuration(result.durationSeconds)} · ${result.width} × ${result.height}`;
      analysisStatus.classList.add('is-ready');
      analysisStatus.innerHTML = `${icon('check')}<span>Ready · cover frame picked automatically</span>`;
      syncPublish();
    } catch {
      if (selection !== state.selectedAt || !isActive()) return;
      clearSelection({ clearTitle: true });
      showError(
        'We couldn’t read this video in your browser. Try an MP4 (H.264/AAC) or WebM file — those play practically everywhere.',
        { focus: dropzone }
      );
    }
  }

  dropzone.addEventListener('click', () => {
    if (state.locked || state.uploading || state.file) return;
    fileInput.click();
  });

  dropzone.addEventListener('keydown', (event) => {
    if (event.target !== dropzone || state.locked || state.uploading || state.file) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) handleFile(file);
  });

  replaceBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.locked || state.uploading) return;
    fileInput.click();
  });

  const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');

  ['dragenter', 'dragover'].forEach((type) => {
    dropzone.addEventListener(type, (event) => {
      if (state.locked || state.uploading || !hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      dropzone.classList.add('is-dragover');
    });
  });
  dropzone.addEventListener('dragleave', (event) => {
    if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('is-dragover');
  });
  dropzone.addEventListener('drop', (event) => {
    if (state.locked || state.uploading) return;
    event.preventDefault();
    event.stopPropagation();
    dropzone.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });

  const preventWindowDrop = (event) => {
    if (hasFiles(event)) event.preventDefault();
  };
  window.addEventListener('dragover', preventWindowDrop);
  window.addEventListener('drop', preventWindowDrop);

  // -------------------------------------------------------------------------
  // Field events
  // -------------------------------------------------------------------------

  titleInput.addEventListener('input', () => {
    hideError();
    updateCounters();
    syncPublish();
  });
  descriptionInput.addEventListener('input', () => {
    hideError();
    updateCounters();
  });
  tagsInput.addEventListener('input', hideError);
  creatorInput.addEventListener('input', hideError);

  // -------------------------------------------------------------------------
  // Progress UI
  // -------------------------------------------------------------------------

  function updateProgress(progress) {
    const total = progress.totalBytes || state.file?.size || 0;
    const loaded = Math.min(progress.loadedBytes || 0, total);
    let percent = progress.percent ?? (total ? Math.round((loaded / total) * 100) : 0);

    if (progress.stage === 'initializing') percent = 0;
    else if (progress.stage === 'uploading' || progress.stage === 'retrying') percent = Math.min(percent, 99);
    else if (progress.stage === 'finalizing') percent = 99;
    else if (progress.stage === 'done') percent = 100;

    progressFill.style.width = `${percent}%`;
    progressTrack.setAttribute('aria-valuenow', String(percent));
    progressPercent.textContent = `${percent}%`;
    progressBytes.textContent = `${formatBytes(loaded)} / ${formatBytes(total)}`;

    if (progress.stage === 'initializing') {
      progressStage.textContent = 'STARTING';
      progressTitle.textContent = 'Preparing your upload…';
      progressSpeed.textContent = '';
      progressParts.textContent = '';
    } else if (progress.stage === 'uploading') {
      progressStage.textContent = progress.totalParts ? `CHUNK ${progress.partNumber} OF ${progress.totalParts}` : 'UPLOADING';
      progressTitle.textContent = 'Uploading to Cloudflare R2';
      progressSpeed.textContent = progress.speedBps > 0 ? `${formatBytes(progress.speedBps)}/s` : '';
      progressParts.textContent = progress.totalParts ? `Chunk ${progress.partNumber} / ${progress.totalParts}` : '';
    } else if (progress.stage === 'retrying') {
      progressStage.textContent = 'RETRYING';
      progressTitle.textContent = 'Connection hiccup — retrying this chunk…';
      progressSpeed.textContent = '';
      progressParts.textContent = progress.totalParts ? `Chunk ${progress.partNumber} / ${progress.totalParts}` : '';
    } else if (progress.stage === 'finalizing') {
      progressStage.textContent = 'FINALIZING';
      progressTitle.textContent = 'Assembling the video & saving details…';
      progressSpeed.textContent = '';
    } else if (progress.stage === 'done') {
      progressStage.textContent = 'PUBLISHED';
      progressTitle.textContent = 'You’re live!';
      progressSpeed.textContent = '';
    }
    progressPanel.classList.toggle('is-finalizing', progress.stage === 'finalizing' || progress.stage === 'done');
  }

  function resetProgress() {
    form.classList.remove('is-uploading');
    progressPanel.hidden = true;
    progressPanel.classList.remove('has-error', 'is-finalizing');
    progressError.hidden = true;
    progressError.replaceChildren();
    retryBtn.hidden = true;
    retryBtn.disabled = false;
    cancelBtn.hidden = false;
    cancelBtn.disabled = false;
    cancelBtn.innerHTML = `${icon('x')} <span>Cancel upload</span>`;
    progressFill.style.width = '0%';
    progressTrack.setAttribute('aria-valuenow', '0');
    progressPercent.textContent = '0%';
    progressStage.textContent = 'STARTING';
    progressTitle.textContent = 'Preparing your upload…';
    progressBytes.textContent = `0 B / ${formatBytes(state.file?.size || 0)}`;
    progressSpeed.textContent = '';
    progressParts.textContent = '';
    state.pending = null;
    setLocked(false);
  }

  // -------------------------------------------------------------------------
  // Upload
  // -------------------------------------------------------------------------

  async function startUpload(metadata) {
    if (state.uploading || !state.file || !state.meta) return;

    state.pending = { metadata };
    state.uploading = true;
    const controller = new AbortController();
    state.controller = controller;

    hideError();
    form.classList.add('is-uploading');
    progressPanel.hidden = false;
    progressPanel.classList.remove('has-error');
    progressError.hidden = true;
    progressError.replaceChildren();
    retryBtn.hidden = true;
    retryBtn.disabled = false;
    cancelBtn.hidden = false;
    cancelBtn.disabled = false;
    cancelBtn.innerHTML = `${icon('x')} <span>Cancel upload</span>`;
    setLocked(true);
    updateProgress({
      stage: 'initializing',
      loadedBytes: 0,
      totalBytes: state.file.size,
      percent: 0,
      speedBps: 0,
      partNumber: 0,
      totalParts: 0,
    });

    const handle = {
      isUploading: () => state.uploading,
      cancel: () => {
        try {
          controller.abort();
        } catch {
          /* ignore */
        }
      },
    };
    activeHandle = handle;
    setUploadActive(handle, owner);

    try {
      const video = await uploadVideo({
        file: state.file,
        metadata,
        thumbnail: state.thumbnail,
        signal: controller.signal,
        onProgress: (progress) => {
          if (state.controller === controller) updateProgress(progress);
        },
      });

      state.uploading = false;
      if (state.controller === controller) state.controller = null;
      if (activeHandle === handle) activeHandle = null;
      state.pending = null;
      setUploadActive(null, owner);
      localPreview.pause();
      showToast('Video published — it’s live!', 'success');
      if (typeof onUploaded === 'function') onUploaded(video);
    } catch (error) {
      state.uploading = false;
      if (state.controller === controller) state.controller = null;
      if (activeHandle === handle) activeHandle = null;
      setUploadActive(null, owner);

      if (error?.name === 'AbortError' || controller.signal.aborted) {
        state.pending = null;
        resetProgress();
        showToast('Upload cancelled. Nothing was published.', 'info');
        return;
      }

      const authProblem = error?.status === 401 || error?.status === 403 || error?.code === 'ADMIN_DISABLED';
      let message = error?.message || 'Something went wrong while uploading. Please try again.';
      if (authProblem) {
        message =
          error?.status === 401
            ? 'Your session ended. Sign in again to publish this video.'
            : error?.code === 'ADMIN_DISABLED'
              ? 'The Creator Studio has been switched off by the site owner.'
              : 'This account doesn’t have access to the Creator Studio.';
      }
      progressPanel.classList.add('has-error');
      progressPanel.classList.remove('is-finalizing');
      progressStage.textContent = authProblem ? 'SESSION CHECK' : 'UPLOAD STOPPED';
      progressTitle.textContent = 'Upload didn’t finish';
      progressError.innerHTML = `${icon('alert')}<span></span>`;
      progressError.querySelector('span').textContent = message;
      progressError.hidden = false;
      progressSpeed.textContent = '';
      retryBtn.hidden = false;
      retryBtn.disabled = false;
      cancelBtn.disabled = false;
      cancelBtn.innerHTML = `${icon('arrowLeft')} <span>Back to editor</span>`;

      if (authProblem && typeof onAuthRequired === 'function') {
        window.setTimeout(() => {
          if (isActive()) onAuthRequired(error);
        }, 900);
      }
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.uploading || state.locked) return;
    hideError();

    if (state.analyzing) {
      showError('Hold on a moment — we’re still reading the video and picking a cover frame.', { focus: dropzone });
      return;
    }
    if (!state.file || !state.meta) {
      showError('Choose a video first. We’ll read its duration and pick a cover frame automatically.', {
        focus: dropzone,
      });
      return;
    }

    const title = titleInput.value.replace(/\s+/g, ' ').trim();
    if (!title) {
      showError('Give your video a title before publishing.', { focus: titleInput });
      return;
    }
    const description = descriptionInput.value.trim();
    if (description.length > config.maxDescriptionLength) {
      showError(`Descriptions can be at most ${config.maxDescriptionLength} characters.`, {
        focus: descriptionInput,
      });
      return;
    }

    const metadata = {
      title,
      description,
      creator: creatorInput.value.replace(/\s+/g, ' ').trim(),
      category: config.categories.includes(categorySelect.value) ? categorySelect.value : 'Other',
      tags: tagsInput.value,
      filename: state.file.name,
      mimeType: state.mime,
      sizeBytes: state.file.size,
      durationSeconds: state.meta.durationSeconds,
      width: state.meta.width,
      height: state.meta.height,
    };
    startUpload(metadata);
  });

  cancelBtn.addEventListener('click', () => {
    if (state.uploading) {
      if (cancelBtn.disabled) return;
      cancelBtn.disabled = true;
      retryBtn.disabled = true;
      const label = cancelBtn.querySelector('span');
      if (label) label.textContent = 'Cancelling…';
      try {
        state.controller?.abort();
      } catch {
        /* ignore */
      }
      return;
    }
    // Error state: return to the editable form.
    state.pending = null;
    resetProgress();
  });

  retryBtn.addEventListener('click', () => {
    if (state.uploading || !state.pending) return;
    retryBtn.disabled = true;
    startUpload(state.pending.metadata);
  });

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------

  addCleanup(() => {
    window.removeEventListener('dragover', preventWindowDrop);
    window.removeEventListener('drop', preventWindowDrop);
    state.selectedAt += 1;
    if (state.controller) {
      try {
        state.controller.abort();
      } catch {
        /* ignore */
      }
      state.controller = null;
    }
    state.uploading = false;
    activeHandle = null;
    setUploadActive(null, owner);
    revokePreview();
  });

  updateCounters();
  syncPublish();
  void progressPanel;
}
