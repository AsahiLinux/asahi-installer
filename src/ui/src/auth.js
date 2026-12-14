const $ = (selector) => document.querySelector(selector);

export function mountAuth({ t, tm, n, rpc }) {
  const form = $('#auth-form');
  const user = $('#auth-user');
  const password = $('#auth-password');
  const toggle = $('#auth-toggle');
  let state = null;
  let message = null;
  let busy = false;

  function render(next = state) {
    state = next;
    if (!state) return;
    const users = state.authUsers || [];
    if (users.join('\n') !== [...user.options].map((o) => o.value).join('\n')) {
      user.replaceChildren(...users.map((name) => new Option(name, name)));
    }
    const remaining = state.authAttemptsRemaining;
    $('#auth-attempts').textContent =
      remaining <= 2 ? t('auth.lastAttempts', { count: n(remaining) }) : t('auth.attempts', { count: n(remaining) });
    const error = $('#auth-error');
    error.textContent = message ? tm(message) : '';
    error.hidden = !message;
    toggle.textContent = t(toggle.getAttribute('aria-pressed') === 'true' ? 'auth.hide' : 'auth.show');
    $('#auth-submit').disabled = busy;
    $('#auth-submit').textContent = t(busy ? 'auth.checking' : 'auth.submit');
    form.setAttribute('aria-busy', String(busy));
  }

  toggle.addEventListener('click', () => {
    const shown = toggle.getAttribute('aria-pressed') !== 'true';
    toggle.setAttribute('aria-pressed', String(shown));
    password.type = shown ? 'text' : 'password';
    render();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!password.value) {
      message = { key: 'auth.required', vars: [] };
      password.setAttribute('aria-invalid', 'true');
      render();
      password.focus();
      return;
    }
    busy = true;
    message = null;
    password.removeAttribute('aria-invalid');
    render();
    try {
      await rpc.call('authenticate', { username: user.value, password: password.value });
      password.value = '';
    } catch (error) {
      message = error.data || { key: 'error.internal', vars: [] };
      password.value = '';
      password.setAttribute('aria-invalid', 'true');
    } finally {
      busy = false;
      render();
      if (message) password.focus();
    }
  });

  return {
    render,
    reset() {
      message = null;
      busy = false;
      password.value = '';
      password.removeAttribute('aria-invalid');
      toggle.setAttribute('aria-pressed', 'false');
      password.type = 'password';
    },
  };
}
