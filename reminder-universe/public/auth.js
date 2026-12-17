/* ============================================================
   Reminder Universe — auth.js
   Login / registration page. Talks to /api/auth/*; on success
   redirects to the app. Вход и регистрация — по имени (без email).
   Ошибки: точечные — под полем, которое вызвало проблему; общие —
   в плашке над формой. Ничего не прячется «само»: ошибка живёт,
   пока пользователь не начнёт исправлять поле.
   ============================================================ */

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const tabs = { login: $('tabLogin'), register: $('tabRegister') };
  const forms = { login: $('formLogin'), register: $('formRegister') };
  const errorBox = $('authError');
  const submitButtons = { login: $('loginSubmit'), register: $('registerSubmit') };

  /* ---------- errors: общая плашка + точечные под полями ---------- */

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function clearError() {
    errorBox.hidden = true;
    errorBox.textContent = '';
  }

  const fieldErrors = {
    loginName: $('loginNameError'),
    loginPassword: $('loginPasswordError'),
    regName: $('regNameError'),
    regPassword: $('regPasswordError'),
  };

  function showFieldError(inputId, message) {
    const slot = fieldErrors[inputId];
    if (!slot) return;
    slot.textContent = message;
    slot.hidden = false;
    $(inputId).classList.add('is-invalid');
  }

  function clearFieldError(inputId) {
    const slot = fieldErrors[inputId];
    if (!slot) return;
    slot.hidden = true;
    slot.textContent = '';
    $(inputId).classList.remove('is-invalid');
  }

  function clearAllFieldErrors() {
    Object.keys(fieldErrors).forEach(clearFieldError);
  }

  // ошибка исчезает, когда пользователь начал исправлять поле
  Object.keys(fieldErrors).forEach((inputId) => {
    $(inputId).addEventListener('input', () => clearFieldError(inputId));
  });

  /* ---------- tabs / toggles ---------- */

  function setMode(mode) {
    clearError();
    clearAllFieldErrors();
    Object.entries(tabs).forEach(([key, tab]) => {
      const active = key === mode;
      tab.classList.toggle('selected', active);
      tab.setAttribute('aria-selected', String(active));
    });
    Object.entries(forms).forEach(([key, form]) => { form.hidden = key !== mode; });
    try { history.replaceState(null, '', mode === 'register' ? '#register' : '#login'); } catch (e) { /* file:// */ }
  }

  tabs.login.addEventListener('click', () => setMode('login'));
  tabs.register.addEventListener('click', () => setMode('register'));
  document.querySelectorAll('[data-switch]').forEach((btn) =>
    btn.addEventListener('click', () => setMode(btn.dataset.switch)));

  // password visibility toggles
  document.querySelectorAll('.password-toggle').forEach((btn) =>
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.target);
      input.type = input.type === 'password' ? 'text' : 'password';
    }));

  function setLoading(mode, loading) {
    const btn = submitButtons[mode];
    btn.disabled = loading;
    btn.querySelector('.btn-label').hidden = loading;
    btn.querySelector('.btn-spinner').hidden = !loading;
  }

  function redirectToApp() {
    window.location.replace('/');
  }

  // already signed in → go straight to the app
  fetch('/api/auth/me', { credentials: 'same-origin' })
    .then((res) => { if (res.ok) redirectToApp(); })
    .catch(() => { /* stay on the auth page */ });

  // opened as a local file → the API is unreachable; say it right away, not on submit
  if (window.location.protocol === 'file:') {
    showError('Приложению нужен сервер: запустите «npm start» в папке проекта и откройте http://localhost:3000 (не открывайте HTML как файл).');
  }

  // ?registered=1 → open the register tab; session expired notice
  const params = new URLSearchParams(window.location.search);
  if (params.get('message')) {
    showError(params.get('message'));
  }
  if (params.get('mode') === 'register' || window.location.hash === '#register') {
    setMode('register');
  }

  const API_TIMEOUT_MS = 15000;
  const NETWORK_ERROR_MSG = 'Не удалось связаться с сервером. Убедитесь, что сервер запущен, и попробуйте ещё раз.';

  async function postJSON(url, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      throw new Error(NETWORK_ERROR_MSG);
    } finally {
      clearTimeout(timer);
    }
    let data = {};
    try { data = await res.json(); } catch (e) { /* non-JSON */ }
    if (!res.ok) {
      const e = new Error(data.error || 'Что-то пошло не так. Попробуйте ещё раз.');
      e.field = data.field;
      throw e;
    }
    return data;
  }

  /* ---------- login: имя + пароль ---------- */

  $('formLogin').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();
    clearAllFieldErrors();
    const name = $('loginName').value.trim();
    const password = $('loginPassword').value;
    let bad = false;
    if (!name) { showFieldError('loginName', 'Введите имя — оно является вашим логином.'); bad = true; }
    if (!password) { showFieldError('loginPassword', 'Введите пароль.'); bad = true; }
    if (bad) return;
    setLoading('login', true);
    try {
      await postJSON('/api/auth/login', { name, password });
      redirectToApp();
    } catch (err) {
      // неверные данные входа касаются формы целиком — показываем в общей плашке
      showError(err.message);
      setLoading('login', false);
    }
  });

  /* ---------- register: только имя + пароль ---------- */

  $('formRegister').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();
    clearAllFieldErrors();
    const name = $('regName').value.trim();
    const password = $('regPassword').value;
    let bad = false;
    if (!name) { showFieldError('regName', 'Укажите имя — как к вам обращаться?'); bad = true; }
    else if (name.length < 2) { showFieldError('regName', 'Имя слишком короткое — минимум 2 символа.'); bad = true; }
    if (password.length < 8) { showFieldError('regPassword', 'Пароль слишком короткий — минимум 8 символов.'); bad = true; }
    if (bad) return;
    setLoading('register', true);
    try {
      await postJSON('/api/auth/register', { name, password });
      redirectToApp();
    } catch (err) {
      if (err.field === 'name') showFieldError('regName', err.message);
      else if (err.field === 'password') showFieldError('regPassword', err.message);
      else showError(err.message);
      setLoading('register', false);
    }
  });
})();
