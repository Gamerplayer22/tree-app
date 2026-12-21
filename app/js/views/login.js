// Sign-in screen, and the one-time setup screen for the very first visit.
import { html, raw } from '../util.js';
import { icon } from '../icons.js';
import { api } from '../api.js';

export function showLogin(root, { setup, needsKey, company }, onDone) {
  root.innerHTML = String(setup ? setupForm(needsKey) : loginForm(company));
  const form = root.querySelector('form');
  const error = root.querySelector('.form-error');
  const button = form.querySelector('button[type=submit]');
  form.querySelector('input').focus();
  form.querySelector('[data-request]')?.addEventListener('click', () => {
    showRequest(root, () => showLogin(root, { setup, needsKey, company }, onDone));
  });
  form.querySelector('[data-forgot]')?.addEventListener('click', () => {
    showForgot(root, () => showLogin(root, { setup, needsKey, company }, onDone));
  });

  form.addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-show-pass]');
    if (!toggle) return;
    const input = form.querySelector('input[name=password]');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(show));
    toggle.innerHTML = icon(show ? 'x' : 'key', 18) + `<span class="sr">${show ? 'Hide' : 'Show'} password</span>`;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    error.textContent = '';
    button.disabled = true;
    try {
      const res = await api.post(setup ? 'setup' : 'login', data);
      onDone(res.me);
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
      form.querySelector(setup ? 'input' : 'input[name=password]').select?.();
    }
  });
}

const passField = (label, autocomplete) => html`<div class="field">
  <label for="password">${label}</label>
  <span class="pass">
    <input id="password" name="password" type="password" autocomplete="${autocomplete}" required minlength="${autocomplete === 'new-password' ? 8 : 1}">
    <button type="button" class="icon-btn" data-show-pass aria-pressed="false">${raw(icon('key', 18))}<span class="sr">Show password</span></button>
  </span>
</div>`;

function loginForm(company) {
  return html`<main class="auth">
    <header class="auth-brand"><span class="auth-logo">${raw(icon('tree', 30))}</span><b>${company || 'Tree App'}</b></header>
    <form class="auth-card" novalidate>
      <h1>Sign in</h1>
      <label class="field"><span>Username</span>
        <input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
      </label>
      ${passField('Password', 'current-password')}
      <p class="form-error" role="alert"></p>
      <button class="btn primary big" type="submit">Sign in</button>
      <div class="auth-links">
        <button class="link" type="button" data-forgot>Forgot password?</button>
        <button class="link" type="button" data-request>Request an account</button>
      </div>
    </form>
  </main>`;
}

// Forgot password: asks the owner or a supervisor to set a new one (they see it in Settings → Team).
function showForgot(root, back) {
  root.innerHTML = String(html`<main class="auth">
    <form class="auth-card">
      <button class="link" type="button" data-back>${raw(icon('left', 18))} Back to sign in</button>
      <h1>Forgot your password?</h1>
      <p class="muted">Enter your username. Your owner or supervisor gets the request, sets a new password and tells you in person.</p>
      <label class="field"><span>Username</span><input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="40" required></label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary big" type="submit">Ask for a new password</button>
      <p class="muted small">Owners: if you’re locked out, contact whoever set up the app.</p>
    </form>
  </main>`);
  const form = root.querySelector('form');
  form.querySelector('[data-back]').onclick = back;
  form.querySelector('input').focus();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    const username = form.elements.username.value.trim();
    if (!username) {
      form.querySelector('.form-error').textContent = 'Enter your username.';
      return;
    }
    button.disabled = true;
    try {
      await api.post('password-request', { username });
      form.innerHTML = String(html`<div class="auth-mark">${raw(icon('check', 28))}</div>
        <h1 role="status">Request sent</h1>
        <p>If that username is on the team, your owner or supervisor will see your request and give you a new password.</p>
        <button class="btn primary big" type="button">Back to sign in</button>`);
      form.querySelector('button').onclick = back;
      form.querySelector('button').focus();
    } catch (err) {
      form.querySelector('.form-error').textContent = err.message;
      button.disabled = false;
    }
  };
}

function showRequest(root, back) {
  root.innerHTML = String(html`<main class="auth">
    <form class="auth-card">
      <button class="link" type="button" data-back>${raw(icon('left', 18))} Back to sign in</button>
      <h1>Request an account</h1>
      <p class="muted">The owner will review your request and give you your sign-in details.</p>
      <label class="field"><span>First name</span><input name="first" autocomplete="given-name" autocapitalize="words" maxlength="40" required></label>
      <label class="field"><span>Last name</span><input name="last" autocomplete="family-name" autocapitalize="words" maxlength="40" required></label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary big" type="submit">Send request</button>
    </form>
  </main>`);
  const form = root.querySelector('form');
  form.querySelector('[data-back]').onclick = back;
  form.querySelector('input').focus();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      await api.post('account-request', Object.fromEntries(new FormData(form)));
      form.innerHTML = String(html`<div class="auth-mark">${raw(icon('check', 28))}</div>
        <h1 role="status">Request sent</h1>
        <p>The owner will give you a username and password once approved.</p>
        <button class="btn primary big" type="button">Back to sign in</button>`);
      form.querySelector('button').onclick = back;
      form.querySelector('button').focus();
    } catch (err) {
      form.querySelector('.form-error').textContent = err.message;
      button.disabled = false;
    }
  };
}

function setupForm(needsKey) {
  return html`<main class="auth">
    <form class="auth-card" novalidate>
      <div class="auth-mark">${raw(icon('tree', 28))}</div>
      <h1>Set up your company</h1>
      <p class="muted">You’ll be the owner. You can add your team after this.</p>
      <label class="field"><span>Company name</span><input name="company" required maxlength="100" autocomplete="organization"></label>
      <label class="field"><span>Your name</span><input name="name" required maxlength="80" autocomplete="name"></label>
      <label class="field"><span>Username</span>
        <input name="username" required autocapitalize="none" spellcheck="false" autocomplete="username" pattern="[A-Za-z0-9._\\-]{2,40}">
        <small class="muted">Letters and numbers, no spaces. You’ll use it to sign in.</small>
      </label>
      ${passField('Password (8 or more characters)', 'new-password')}
      ${needsKey ? html`<label class="field"><span>Setup code</span><input name="key" required autocomplete="off"></label>` : ''}
      <p class="form-error" role="alert"></p>
      <button class="btn primary big" type="submit">Create company</button>
    </form>
  </main>`;
}
