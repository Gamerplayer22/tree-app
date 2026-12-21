// Sign-in screen, and the one-time setup screen for the very first visit.
import { html, raw } from '../util.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { APP_NAME } from '../brand.js';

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
    <form class="auth-card" novalidate>
      <img class="auth-company" src="/logo.png" alt="${company || APP_NAME}" width="938" height="294">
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

// The first sign-in with a password someone else chose: nothing else opens until it's replaced.
export function showFirstPassword(root, me, onDone, signOut) {
  root.innerHTML = String(html`<main class="auth">
    <form class="auth-card" novalidate>
      <img class="auth-company" src="/logo.png" alt="${APP_NAME}" width="938" height="294">
      <h1>Choose your own password</h1>
      <p class="muted">Hi ${me.name.split(' ')[0]}. The password you were given only works once. Pick one that only you know; you’ll use it from now on with the username <b>${me.username}</b>.</p>
      <input type="text" name="username" value="${me.username}" autocomplete="username" hidden>
      <label class="field"><span>New password (8 or more characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="200" required aria-describedby="first-error"></label>
      <label class="field"><span>Type it again</span><input name="again" type="password" autocomplete="new-password" minlength="8" maxlength="200" required aria-describedby="first-error"></label>
      <label class="check"><input type="checkbox" data-show> Show what I’m typing</label>
      <p class="form-error" id="first-error" role="alert"></p>
      <button class="btn primary big" type="submit">Save and continue</button>
      <button class="link" type="button" data-out>Sign out</button>
    </form>
  </main>`);
  document.title = `Choose a password · ${APP_NAME}`;
  const form = root.querySelector('form');
  const { password, again } = form.elements;
  const error = form.querySelector('.form-error');
  const wrong = (message, field) => {
    error.textContent = message;
    field.focus();
  };
  password.focus();
  form.querySelector('[data-show]').onchange = (e) => {
    for (const f of [password, again]) f.type = e.target.checked ? 'text' : 'password';
  };
  form.querySelector('[data-out]').onclick = async () => {
    await api.post('logout').catch(() => localStorage.setItem('signout-pending', '1'));
    signOut();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = '';
    if (password.value.length < 8) return wrong('Use 8 or more characters.', password);
    if (password.value !== again.value) return wrong('The two passwords don’t match.', again);
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      await api.post('password', { password: password.value });
      onDone();
    } catch (err) {
      button.disabled = false;
      wrong(err.message, password);
    }
  };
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
      <p class="muted small">Owners: this can’t be done from here. Another owner can reset it, or whoever runs the app’s server can give you a new one (see “Locked out” in the README).</p>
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
      <img class="auth-company" src="/logo.png" alt="${APP_NAME}" width="938" height="294">
      <h1>Set up your company</h1>
      <p class="muted">You’ll be the owner. You can add your team after this.</p>
      <label class="field"><span>Company name</span><input name="company" value="${APP_NAME}" required maxlength="100" autocomplete="organization"></label>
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
