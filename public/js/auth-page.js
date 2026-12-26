import { icon } from './icons.js';
import { api, escapeHtml, initials, showToast } from './util.js';
import { brandWordMarkup, getConfig, getCurrentSettings, setPageMeta } from './shared.js';
import {
  getCurrentUser,
  getPanelPath,
  isPanelPath,
  renderHeaderAuth,
  safeNextPath,
  setCurrentUser,
  setPanelPath,
  takeAuthNotice,
} from './auth.js';

/**
 * Public account pages: /signin and /signup.
 *
 * The form posts to the Worker, which decides the role and applies the rate
 * limit + optional Cloudflare Turnstile check. Admin accounts are taken to
 * the runtime studio path returned only to a verified admin session; normal
 * viewer accounts go back to the library.
 */

const BRAND_MARK = `<svg viewBox="0 0 24 24" width="20" height="20"><path d="M9 6.2v11.6a.7.7 0 0 0 1.1.6l8.6-5.8a.7.7 0 0 0 0-1.2L10.1 5.6A.7.7 0 0 0 9 6.2Z" fill="currentColor"/></svg>`;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN = 8;

function withNext(path, next) {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

function brandRow() {
  return `<span class="brand auth-brand">
    <span class="brand-mark" aria-hidden="true">${BRAND_MARK}</span>
    <span class="brand-word" data-brand-word>${brandWordMarkup(getCurrentSettings().siteName)}</span>
  </span>`;
}

// ---------------------------------------------------------------------------
// Cloudflare Turnstile (only shown when the Worker has both keys configured)
// ---------------------------------------------------------------------------

let turnstileScriptPromise = null;

function loadTurnstileScript() {
  if (window.turnstile?.render) return Promise.resolve(window.turnstile);
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-turnstile-script]');
    const script = existing || document.createElement('script');
    const cleanup = () => {
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };
    const onLoad = () => {
      cleanup();
      if (window.turnstile?.render) {
        resolve(window.turnstile);
      } else {
        turnstileScriptPromise = null;
        reject(new Error('Turnstile unavailable'));
      }
    };
    const onError = () => {
      cleanup();
      script.remove();
      turnstileScriptPromise = null;
      reject(new Error('Turnstile failed to load'));
    };
    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    if (!existing) {
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.dataset.turnstileScript = '';
      document.head.appendChild(script);
    }
  });
  return turnstileScriptPromise;
}

function asideMarkup(mode) {
  const points =
    mode === 'signin'
      ? [
          ['user', 'Viewers stay viewers', 'A normal account signs in and lands back on the library — watching, liking and sharing stay open to everyone.'],
          ['dashboard', 'Owners open the studio', 'Only the site-owner account is routed to the Creator Studio after sign-in.'],
          ['lock', 'Sessions live on the server', 'Your password is salted and hashed, and the session travels in a secure HttpOnly cookie.'],
        ]
      : [
          ['play', 'Watch freely', 'The whole library stays open to guests. An account simply gives you a name and avatar around the site.'],
          ['user', 'One account, viewer role', 'Accounts created here are always normal viewer accounts and never get studio access.'],
          ['lock', 'Private by default', 'Passwords are salted and hashed before storage, and sessions stay in a secure HttpOnly cookie.'],
        ];
  return `<p class="eyebrow">${mode === 'signin' ? 'How signing in works' : 'What you get'}</p>
    <h2 class="auth-aside__title">${mode === 'signin' ? 'One form, <em>two roles.</em>' : 'A face for the <em>community.</em>'}</h2>
    <ul class="auth-aside__list">
      ${points
        .map(
          ([iconName, title, text]) => `<li>
            <span class="auth-aside__icon" aria-hidden="true">${icon(iconName)}</span>
            <div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(text)}</span></div>
          </li>`
        )
        .join('')}
    </ul>`;
}

function passwordField({ id, label, placeholder, autocomplete, hint = '', describedBy = '' }) {
  return `<div class="field">
    <label for="${id}">${icon('lock')} ${escapeHtml(label)}</label>
    <div class="auth-password">
      <input id="${id}" name="${id === 'auth-password' ? 'password' : id === 'auth-confirm' ? 'confirm' : id}" type="password" maxlength="128" placeholder="${escapeHtml(placeholder)}" autocomplete="${autocomplete}" spellcheck="false" required${describedBy ? ` aria-describedby="${describedBy}"` : ''}>
      <button class="auth-eye" type="button" data-toggle-password="${id}" aria-label="Show password" aria-pressed="false">${icon('eye')}</button>
    </div>
    ${hint ? `<div class="field-meta"><span id="${id}-hint">${escapeHtml(hint)}</span></div>` : ''}
  </div>`;
}

function formMarkup(mode, siteName, next) {
  const signup = mode === 'signup';
  const switchHref = withNext(signup ? '/signin' : '/signup', next);
  const switchText = signup
    ? `Already have an account? <a class="auth-link" href="${escapeHtml(switchHref)}" data-link>Sign in</a>`
    : `New to ${escapeHtml(siteName)}? <a class="auth-link" href="${escapeHtml(switchHref)}" data-link>Create an account</a>`;

  return `<section class="panel auth-card" aria-labelledby="auth-title">
    <div class="auth-card__brand">${brandRow()}</div>
    <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> ${signup ? 'Create an account' : 'Welcome back'}</p>
    <h1 class="auth-title" id="auth-title">${
      signup
        ? `Join <em>${escapeHtml(siteName)}.</em>`
        : `Sign in to <em>${escapeHtml(siteName)}.</em>`
    }</h1>
    <p class="auth-lead">${
      signup
        ? 'Create a free viewer account in a few seconds. Watching stays open to everyone — an account just gives you a name around the site.'
        : 'Enter your email and password. We check your account on the server and send viewers back to the library — and the site owner straight into the Creator Studio.'
    }</p>

    <form class="auth-form" id="auth-form" novalidate>
      ${
        signup
          ? `<div class="field">
              <label for="auth-name">${icon('user')} Name</label>
              <input id="auth-name" name="name" type="text" maxlength="60" placeholder="What should we call you?" autocomplete="name" required>
            </div>`
          : ''
      }

      <div class="field">
        <label for="auth-email">${icon('user')} Email</label>
        <input id="auth-email" name="email" type="email" maxlength="254" placeholder="you@example.com" autocomplete="${signup ? 'email' : 'username'}" inputmode="email" spellcheck="false" autocapitalize="off" required>
      </div>

      ${passwordField({
        id: 'auth-password',
        label: 'Password',
        placeholder: signup ? `At least ${PASSWORD_MIN} characters` : 'Your password',
        autocomplete: signup ? 'new-password' : 'current-password',
        hint: signup ? `Use at least ${PASSWORD_MIN} characters.` : '',
        describedBy: signup ? 'auth-password-hint' : '',
      })}

      ${
        signup
          ? passwordField({
              id: 'auth-confirm',
              label: 'Confirm password',
              placeholder: 'Type it once more',
              autocomplete: 'new-password',
            })
          : ''
      }

      <div class="turnstile-slot" id="turnstile-slot" aria-live="polite" hidden></div>

      <div class="form-error" id="auth-error" role="alert" hidden></div>

      <button class="btn btn-primary btn--lg auth-form__submit" type="submit" id="auth-submit">
        ${signup ? `${icon('plus')} <span>Create account</span>` : `${icon('login')} <span>Sign in</span>`}
      </button>
    </form>

    <p class="auth-switch">${switchText}</p>

    <p class="auth-owner-note">${icon('lock')} <span>${
      signup
        ? 'Owner accounts can’t be created here. If you run this site, <a class="auth-link" href="' +
          escapeHtml(withNext('/signin', next)) +
          '" data-link>sign in</a> with the owner credentials instead.'
        : 'Site owner? Use your owner email and your <code>ADMIN_KEY</code> as the password — the server recognises the admin role and opens the Creator Studio automatically.'
    }</span></p>
  </section>`;
}

function alreadySignedInMarkup(user, mode, next) {
  const admin = user.role === 'admin';
  const name = String(user.name || user.email || 'Account');
  const panel = admin ? getPanelPath() : '';
  const dest = admin ? panel || '/' : next || '/';
  // Never carry the runtime studio path through a public sign-in URL after
  // the owner signs out to switch accounts.
  const switchNext = admin && isPanelPath(next) ? '' : next;
  return `<section class="panel auth-card" aria-labelledby="auth-title">
    <div class="auth-card__brand">${brandRow()}</div>
    <p class="eyebrow"><span class="pulse-dot pulse-dot--green" aria-hidden="true"></span> Already signed in</p>
    <h1 class="auth-title" id="auth-title">You’re signed in as <em>${escapeHtml(name)}.</em></h1>
    <p class="auth-lead">You don’t need to ${mode === 'signup' ? 'create another account' : 'sign in again'}. Continue where you left off, or switch to a different account.</p>

    <div class="auth-account">
      <span class="auth-account__avatar${admin ? ' auth-account__avatar--admin' : ''}" aria-hidden="true">${escapeHtml(initials(name))}</span>
      <div class="auth-account__meta">
        <strong>${escapeHtml(name)}</strong>
        <span>${escapeHtml(user.email || '')}</span>
      </div>
      <span class="auth-role${admin ? ' auth-role--admin' : ''}">${admin ? `${icon('sparkles')} Site owner · Admin` : `${icon('user')} Viewer`}</span>
    </div>

    <div class="auth-already__actions">
      <a class="btn btn-primary btn--lg" href="${escapeHtml(dest)}"${admin ? '' : ' data-link'}>${admin ? `${icon('dashboard')} <span>Open Creator Studio</span>` : `${icon('play')} <span>Continue browsing</span>`}</a>
      <button class="btn btn-ghost btn--lg" type="button" data-auth-switch data-next="${escapeHtml(switchNext)}">${icon('logOut')} <span>Sign out &amp; use another account</span></button>
    </div>
  </section>`;
}

export function renderAuthPage({ root, mode, isActive, navigate }) {
  const settings = getCurrentSettings();
  const siteName = settings.siteName;
  const signup = mode === 'signup';
  setPageMeta(`${signup ? 'Create account' : 'Sign in'} — ${siteName}`);

  const params = new URLSearchParams(window.location.search);
  const next = safeNextPath(params.get('next'));
  const notice = takeAuthNotice();
  const focusNotice = Boolean(notice);
  let noticeActive = focusNotice;
  const current = getCurrentUser();

  root.innerHTML = `<div class="container auth-page">
    <div class="auth-grid">
      ${current ? alreadySignedInMarkup(current, mode, next) : formMarkup(mode, siteName, next)}
      <aside class="auth-aside" aria-label="About accounts">${asideMarkup(mode)}</aside>
    </div>
    <p class="auth-back"><a class="studio-link" href="/" data-link>${icon('arrowLeft')} Back to the public site</a></p>
  </div>`;

  if (current) return;

  const form = root.querySelector('#auth-form');
  const nameInput = root.querySelector('#auth-name');
  const emailInput = root.querySelector('#auth-email');
  const passwordInput = root.querySelector('#auth-password');
  const confirmInput = root.querySelector('#auth-confirm');
  const errorEl = root.querySelector('#auth-error');
  const submitBtn = root.querySelector('#auth-submit');
  const turnstileSlot = root.querySelector('#turnstile-slot');
  const submitLabel = submitBtn.innerHTML;
  let submitting = false;

  const clearError = () => {
    errorEl.hidden = true;
    errorEl.replaceChildren();
  };

  const showError = (message, focus = null) => {
    errorEl.innerHTML = `${icon('alert')}<span></span>`;
    errorEl.querySelector('span').textContent = message;
    errorEl.hidden = false;
    if (focus) focus.focus({ preventScroll: true });
  };

  const setBusy = (busy) => {
    submitting = busy;
    submitBtn.disabled = busy;
    submitBtn.classList.toggle('is-busy', busy);
    submitBtn.innerHTML = busy
      ? `<span class="spinner spinner--sm" aria-hidden="true"></span><span>${signup ? 'Creating account…' : 'Signing in…'}</span>`
      : submitLabel;
  };

  // --- Turnstile widget (rendered only when /api/config says it is enabled) --
  const turnstile = {
    required: false,
    token: '',
    widgetId: null,
    ready: Promise.resolve(),
    reset: () => {},
  };
  const resetTurnstile = () => {
    turnstile.token = '';
    if (window.turnstile && turnstile.widgetId !== null) {
      try {
        window.turnstile.reset(turnstile.widgetId);
      } catch {
        /* ignore */
      }
    }
  };
  turnstile.reset = resetTurnstile;

  turnstile.ready = getConfig()
    .then(async (config) => {
      if (!config?.turnstileEnabled || !config.turnstileSiteKey) return;
      if (!isActive()) return;
      turnstile.required = true;
      turnstileSlot.hidden = false;
      turnstileSlot.innerHTML = `<div class="turnstile-widget" data-turnstile-widget></div>
        <p class="turnstile-hint">Quick human check — it runs before you ${signup ? 'create your account' : 'sign in'}.</p>`;
      try {
        const turnstileApi = await loadTurnstileScript();
        if (!isActive()) return;
        turnstile.widgetId = turnstileApi.render(turnstileSlot.querySelector('[data-turnstile-widget]'), {
          sitekey: config.turnstileSiteKey,
          theme: 'dark',
          callback: (token) => {
            turnstile.token = token || '';
            if (!errorEl.hidden && !noticeActive) clearError();
          },
          'expired-callback': () => {
            turnstile.token = '';
          },
          'timeout-callback': () => {
            turnstile.token = '';
          },
          'error-callback': () => {
            turnstile.token = '';
          },
        });
      } catch {
        if (!isActive()) return;
        turnstileSlot.innerHTML = `<p class="turnstile-hint turnstile-hint--error">${icon('alert')} The human check couldn’t load. Check your connection and reload the page.</p>`;
      }
    })
    .catch(() => {
      /* Turnstile is optional; config failures fall through to the server check */
    });

  if (notice) showError(notice);
  noticeActive = false;

  root.querySelectorAll('[data-toggle-password]').forEach((toggle) => {
    const input = root.querySelector(`#${toggle.dataset.togglePassword}`);
    if (!input) return;
    toggle.addEventListener('click', () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggle.setAttribute('aria-pressed', String(!showing));
      toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      toggle.innerHTML = icon(showing ? 'eye' : 'eyeOff');
      input.focus({ preventScroll: true });
    });
  });

  [nameInput, emailInput, passwordInput, confirmInput].filter(Boolean).forEach((input) => {
    input.addEventListener('input', () => {
      if (!errorEl.hidden && !noticeActive) clearError();
    });
  });

  // Pressing Enter in an empty form should not jump straight to a server error.
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    const name = nameInput ? nameInput.value.replace(/\s+/g, ' ').trim() : '';
    const email = emailInput.value.trim().toLowerCase();
    const password = passwordInput.value;

    if (signup) {
      if (!name) {
        showError('Please tell us your name.', nameInput);
        return;
      }
      if (name.length > 60) {
        showError('Names can be at most 60 characters.', nameInput);
        return;
      }
    }
    if (!EMAIL_RE.test(email)) {
      showError('Enter a valid email address.', emailInput);
      return;
    }
    if (!password) {
      showError('Enter your password.', passwordInput);
      return;
    }
    if (signup) {
      if (password.length < PASSWORD_MIN) {
        showError(`Use at least ${PASSWORD_MIN} characters for your password.`, passwordInput);
        return;
      }
      if (confirmInput && confirmInput.value !== password) {
        showError('Those two passwords don’t match. Try again.', confirmInput);
        confirmInput.select();
        return;
      }
    }

    // Wait until we know whether Turnstile is enabled (and its widget is ready).
    await turnstile.ready;
    if (!isActive()) return;
    if (turnstile.required && !turnstile.token) {
      showError('Please complete the quick human check above, then try again.');
      return;
    }

    clearError();
    setBusy(true);
    let data;
    try {
      const payload = { email, password };
      if (signup) {
        payload.name = name;
      }
      if (turnstile.required) payload.turnstileToken = turnstile.token;
      data = await api(signup ? '/api/auth/signup' : '/api/auth/login', {
        method: 'POST',
        body: payload,
      });
    } catch (error) {
      if (!isActive()) return;
      resetTurnstile();
      setBusy(false);
      const message =
        error?.status === 401
          ? 'That email or password isn’t right. Check them and try again.'
          : error?.message || 'Something went wrong. Please try again.';
      showError(message, error?.status === 401 ? passwordInput : null);
      if (error?.status === 401) passwordInput.select();
      return;
    }
    if (!isActive()) return;

    const user = data?.user || null;
    if (!user) {
      setBusy(false);
      showError('Something went wrong while signing you in. Please try again.');
      return;
    }

    setCurrentUser(user);
    if (user.role === 'admin') setPanelPath(data?.panelPath);
    renderHeaderAuth();

    if (user.role === 'admin') {
      const panel = getPanelPath();
      const dest = panel && isPanelPath(next) ? next : panel || '/';
      showToast('Welcome back — Creator Studio unlocked.', 'success');
      navigate(dest, { replace: true });
      return;
    }

    showToast(signup ? 'Account created — you’re signed in.' : `Welcome back, ${user.name || 'friend'}!`, 'success');
    navigate(next || '/', { replace: true });
  });

  // Focus the first field that still needs attention.
  if (focusNotice) {
    (signup && nameInput ? nameInput : emailInput).focus({ preventScroll: true });
  } else if (signup && nameInput) {
    nameInput.focus({ preventScroll: true });
  } else {
    emailInput.focus({ preventScroll: true });
  }
}
