import { icon } from '/js/icons.js';
import { api, escapeHtml, showToast } from '/js/util.js';
import {
  DEFAULT_ACCENT_COLOR,
  DEFAULT_SETTINGS,
  applyAccentTokens,
  applySiteSettings,
  getAccentTokens,
  getCurrentSettings,
  heroTitleMarkup,
  normalizeAccentColor,
  setPageMeta,
} from '/js/shared.js';

const FIELDS = [
  {
    key: 'siteName',
    label: 'Site name',
    kind: 'input',
    full: false,
    placeholder: 'VidNest',
    hint: 'Brand in the header, footer, page titles and cover fallbacks.',
  },
  {
    key: 'tagline',
    label: 'Tagline',
    kind: 'input',
    full: false,
    placeholder: 'Free streaming · Powered by Cloudflare',
    hint: 'The small uppercase line above the hero headline.',
  },
  {
    key: 'heroTitle',
    label: 'Hero headline',
    kind: 'input',
    full: true,
    placeholder: 'Good stories, streaming from the edge.',
    hint: 'The last word is automatically painted in the accent colour.',
  },
  {
    key: 'heroLead',
    label: 'Hero intro',
    kind: 'textarea',
    rows: 2,
    full: true,
    placeholder: 'A short welcome for visitors…',
    hint: 'One or two sentences shown under the headline on the home page.',
  },
  {
    key: 'accentColor',
    label: 'Accent colour',
    kind: 'color',
    full: false,
    placeholder: '#ff6a3d',
    hint: 'Buttons, links, highlights and the studio accents. Pick any 6-digit hex colour.',
  },
  {
    key: 'announcementText',
    label: 'Announcement banner',
    kind: 'textarea',
    rows: 2,
    full: true,
    optional: true,
    placeholder: 'Optional — e.g. New videos every Friday!',
    hint: 'Shown at the very top of every public page. Leave empty to hide the banner; visitors can dismiss it.',
  },
  {
    key: 'footerAbout',
    label: 'Footer about text',
    kind: 'textarea',
    rows: 2,
    full: true,
    placeholder: 'A hand-picked video library…',
    hint: 'The short paragraph under the logo in the footer.',
  },
  {
    key: 'footerNote',
    label: 'Footer note',
    kind: 'input',
    full: true,
    placeholder: 'No servers to babysit. Just videos.',
    hint: 'The tiny line at the very bottom of every public page.',
  },
];

const FALLBACK_LIMITS = {
  siteName: 40,
  tagline: 90,
  heroTitle: 90,
  heroLead: 320,
  accentColor: 7,
  announcementText: 160,
  footerAbout: 180,
  footerNote: 140,
};

function settingsMarkup(settings, limits) {
  const fields = FIELDS.map((field) => {
    const id = `setting-${field.key}`;
    const value = settings[field.key] ?? DEFAULT_SETTINGS[field.key] ?? '';
    const requiredMark = field.optional ? '' : ' <span class="req" aria-hidden="true">*</span>';

    let control;
    if (field.kind === 'textarea') {
      control = `<textarea id="${id}" name="${field.key}" rows="${field.rows || 2}" maxlength="${limits[field.key]}" placeholder="${escapeHtml(field.placeholder)}"${field.optional ? '' : ' required'}>${escapeHtml(value)}</textarea>`;
    } else if (field.kind === 'color') {
      const hex = normalizeAccentColor(value) || DEFAULT_ACCENT_COLOR;
      control = `<div class="color-field">
        <input id="${id}" name="${field.key}" type="color" value="${escapeHtml(hex)}" aria-describedby="${id}-hint" required>
        <code class="color-field__hex" data-color-hex="${field.key}">${escapeHtml(hex)}</code>
      </div>`;
    } else {
      control = `<input id="${id}" name="${field.key}" type="text" maxlength="${limits[field.key]}" value="${escapeHtml(value)}" placeholder="${escapeHtml(field.placeholder)}" autocomplete="off"${field.optional ? '' : ' required'}>`;
    }

    return `<div class="field${field.full ? ' field--full' : ''}">
      <label for="${id}">${escapeHtml(field.label)}${requiredMark}</label>
      ${control}
      <div class="field-meta"><span id="${id}-hint">${escapeHtml(field.hint)}</span><span><span data-setting-count="${field.key}">0</span>/${limits[field.key]}</span></div>
    </div>`;
  }).join('');

  return `<header class="studio-head">
    <div class="studio-head__copy">
      <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> Site content</p>
      <h1 class="studio-title">The look and words of your <em>front page.</em></h1>
      <p class="studio-lead">Rename the site, rewrite the hero headline, pick an accent colour, post an announcement and update the footer. Visitors see your changes the moment you save.</p>
    </div>
  </header>

  <div class="studio-settings-layout">
    <form class="panel studio-settings-form" id="settings-form" novalidate>
      <div class="form-grid">${fields}</div>

      <div class="form-error" id="settings-error" role="alert" hidden></div>

      <div class="studio-settings-actions">
        <button class="btn btn-primary btn--lg" type="submit" id="settings-save">${icon('check')} <span>Save changes</span></button>
        <button class="btn btn-ghost" type="button" id="settings-reset">${icon('retry')} Restore defaults</button>
        <span class="studio-settings-dirty" id="settings-dirty" role="status" hidden><span class="pulse-dot" aria-hidden="true"></span> Unsaved changes</span>
      </div>
      <p class="studio-settings-note">${icon('info')} <span>Saved text is collapsed to single spaces, so line breaks in multi-line fields become spaces on the live site.</span></p>
    </form>

    <aside class="studio-settings-preview" aria-label="Live preview">
      <div class="studio-preview" aria-hidden="true">
        <div class="studio-preview__bar">
          <span class="studio-preview__dots"><i></i><i></i><i></i></span>
          <span class="studio-preview__url">your-site <span>/</span> home</span>
        </div>
        <p class="studio-preview__banner" data-preview="announcementText" hidden></p>
        <div class="studio-preview__body">
          <p class="eyebrow"><span class="pulse-dot"></span> <span data-preview="tagline"></span></p>
          <p class="studio-preview__title" data-preview="heroTitle"></p>
          <p class="studio-preview__lead" data-preview="heroLead"></p>
          <span class="studio-preview__cta">${icon('play')} Browse the library</span>
        </div>
        <div class="studio-preview__foot">
          <div class="studio-preview__brand">
            <strong data-preview="siteName"></strong>
            <span data-preview="footerAbout"></span>
          </div>
          <em data-preview="footerNote"></em>
        </div>
      </div>
      <p class="studio-preview__caption">${icon('eye')} <span>Live preview — the public site changes only when you press <strong>Save changes</strong>.</span></p>
      <p class="studio-preview__accent"><i class="studio-preview__dot" aria-hidden="true"></i> <span>Accent colour</span> <code data-preview="accentColor"></code></p>
    </aside>
  </div>`;
}

const isAuthError = (error) => error?.status === 401 || error?.status === 403 || error?.code === 'ADMIN_DISABLED';

export function renderAdminSettings(ctx) {
  const { outlet, isActive, adminFetch, addCleanup, config } = ctx;
  setPageMeta(`Site content — Creator Studio — ${getCurrentSettings().siteName}`);

  const limits = { ...FALLBACK_LIMITS, ...(config.settingLimits || {}) };
  const state = { disposed: false, saving: false, baseline: '' };
  addCleanup(() => {
    state.disposed = true;
  });

  outlet.innerHTML = `<div class="upload-loading"><span class="spinner" aria-hidden="true"></span><p>Loading site content…</p></div>`;

  const showLoadError = (message) => {
    outlet.innerHTML = `<div class="empty-state empty-state--error" role="alert">
      <span class="empty-state__icon">${icon('alert')}</span>
      <h3>We couldn’t load the site content.</h3>
      <p>${escapeHtml(message)}</p>
      <button class="btn btn-primary" type="button" data-retry-settings>${icon('retry')} Try again</button>
    </div>`;
    outlet.querySelector('[data-retry-settings]')?.addEventListener('click', () => renderAdminSettings(ctx));
  };

  api('/api/settings')
    .then((data) => {
      if (!isActive() || state.disposed) return;
      mount({ ...DEFAULT_SETTINGS, ...(data?.settings || {}) });
    })
    .catch((error) => {
      if (!isActive() || state.disposed) return;
      showLoadError(error?.message || 'Please check your connection and try again.');
    });

  function mount(initial) {
    outlet.innerHTML = settingsMarkup(initial, limits);

    const form = outlet.querySelector('#settings-form');
    const errorEl = outlet.querySelector('#settings-error');
    const saveBtn = outlet.querySelector('#settings-save');
    const resetBtn = outlet.querySelector('#settings-reset');
    const dirtyEl = outlet.querySelector('#settings-dirty');
    const previewShell = outlet.querySelector('.studio-settings-preview');
    const preview = outlet.querySelector('.studio-preview');
    const saveLabel = saveBtn.innerHTML;

    const inputs = {};
    for (const field of FIELDS) inputs[field.key] = outlet.querySelector(`#setting-${field.key}`);

    const plain = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

    const getPlainValues = () => {
      const values = {};
      for (const field of FIELDS) {
        values[field.key] =
          field.kind === 'color' ? String(inputs[field.key].value || '').toLowerCase() : plain(inputs[field.key].value);
      }
      return values;
    };

    function hideError() {
      errorEl.hidden = true;
      errorEl.replaceChildren();
    }

    function showError(message, focus = null) {
      errorEl.innerHTML = `${icon('alert')}<span></span>`;
      errorEl.querySelector('span').textContent = message;
      errorEl.hidden = false;
      if (focus) focus.focus({ preventScroll: true });
      errorEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    function syncCounters() {
      for (const field of FIELDS) {
        const counter = outlet.querySelector(`[data-setting-count="${field.key}"]`);
        if (counter) counter.textContent = String(inputs[field.key].value.length);
        if (field.kind === 'color') {
          const hexEl = outlet.querySelector(`[data-color-hex="${field.key}"]`);
          if (hexEl) hexEl.textContent = String(inputs[field.key].value || DEFAULT_ACCENT_COLOR).toLowerCase();
        }
      }
    }

    function syncPreview() {
      const accent = getAccentTokens(inputs.accentColor?.value).accent;
      if (previewShell) previewShell.style.setProperty('--preview-accent', accent);
      if (preview) applyAccentTokens(preview.style, accent);
      for (const el of outlet.querySelectorAll('[data-preview]')) {
        const key = el.dataset.preview;
        const value = plain(inputs[key]?.value ?? '');
        if (key === 'heroTitle') {
          el.innerHTML = heroTitleMarkup(value || DEFAULT_SETTINGS.heroTitle);
        } else if (key === 'accentColor') {
          el.textContent = accent;
        } else {
          el.textContent = value || DEFAULT_SETTINGS[key] || '';
          if (key === 'announcementText') el.hidden = !value;
        }
      }
    }

    function refreshDirty() {
      const dirty = JSON.stringify(getPlainValues()) !== state.baseline;
      saveBtn.disabled = !dirty || state.saving;
      dirtyEl.hidden = !dirty;
      return dirty;
    }

    function setSaving(saving) {
      state.saving = saving;
      resetBtn.disabled = saving;
      for (const field of FIELDS) inputs[field.key].readOnly = saving;
      // `readOnly` does not lock colour inputs in every browser.
      if (inputs.accentColor) inputs.accentColor.disabled = saving;
      if (saving) {
        saveBtn.disabled = true;
        saveBtn.innerHTML = `<span class="spinner spinner--sm" aria-hidden="true"></span><span>Saving…</span>`;
      } else {
        saveBtn.innerHTML = saveLabel;
        refreshDirty();
      }
    }

    function writeValues(values) {
      for (const field of FIELDS) {
        const next = values[field.key] ?? '';
        if (field.kind === 'color') {
          const hex = normalizeAccentColor(next) || DEFAULT_ACCENT_COLOR;
          inputs[field.key].value = hex;
        } else {
          inputs[field.key].value = next;
        }
      }
      syncCounters();
      syncPreview();
    }

    state.baseline = JSON.stringify(getPlainValues());
    syncCounters();
    syncPreview();
    refreshDirty();

    form.addEventListener('input', () => {
      if (!errorEl.hidden) hideError();
      syncCounters();
      syncPreview();
      refreshDirty();
    });

    resetBtn.addEventListener('click', () => {
      if (state.saving) return;
      writeValues(DEFAULT_SETTINGS);
      hideError();
      refreshDirty();
      inputs.siteName.focus({ preventScroll: true });
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (state.saving) return;
      hideError();

      const values = getPlainValues();
      for (const field of FIELDS) {
        const value = values[field.key];
        if (!value && !field.optional) {
          showError(`${field.label} can’t be empty.`, inputs[field.key]);
          return;
        }
        if (field.kind === 'color' && !normalizeAccentColor(value)) {
          showError(`${field.label} must be a 6-digit hex colour like ${DEFAULT_ACCENT_COLOR}.`, inputs[field.key]);
          return;
        }
        if (value.length > limits[field.key]) {
          showError(`${field.label} can be at most ${limits[field.key]} characters.`, inputs[field.key]);
          return;
        }
      }

      setSaving(true);
      try {
        const result = await adminFetch('/api/admin/settings', { method: 'PUT', body: values });
        const saved = { ...DEFAULT_SETTINGS, ...(result?.settings || values) };
        // Update the live cache + header/footer/accent/banner immediately so
        // the studio and public pages stay in sync without a reload.
        applySiteSettings(saved);
        writeValues(saved);
        state.baseline = JSON.stringify(getPlainValues());
        setSaving(false);
        if (isActive() && !state.disposed) {
          showToast('Site content saved — it’s live for visitors.', 'success');
        }
      } catch (error) {
        setSaving(false);
        if (isAuthError(error) || !isActive() || state.disposed) return;
        showError(error?.message || 'Could not save the site content. Please try again.');
      }
    });
  }
}
