/* ============================================================
   Reminder Universe — server.js
   Express 5 + node:sqlite. Zero native dependencies.

   Security model:
   - Passwords hashed with scrypt (random 16-byte salt, N=16384,
     64-byte key); verification via timingSafeEqual. Plaintext
     passwords are never stored or logged.
   - Sessions: 48-byte random tokens stored in SQLite, delivered
     in an HttpOnly + SameSite=Lax cookie (+ Secure over HTTPS).
   - Every task query is scoped by user_id — permission is
     enforced on the server for every request.
   - Basic in-memory rate limiting on auth endpoints.
   - Friendly error messages never reveal whether an email exists.

   Run:  npm install && npm start   →  http://localhost:3000
   Env:  PORT (default 3000), COOKIE_SECURE=1 forces Secure cookie
   ============================================================ */

'use strict';

const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');
const { db } = require('./db');

const scrypt = promisify(crypto.scrypt);

const PORT = Number(process.env.PORT) || 3000;
const FORCE_SECURE_COOKIE = process.env.COOKIE_SECURE === '1';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 30 days
const COOKIE_NAME = 'ru_session';

const PRIORITIES = new Set(['low', 'medium', 'high']);

/* ---------- app setup ---------- */

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // honor X-Forwarded-Proto behind reverse proxies
app.use(express.json({ limit: '64kb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

/* ---------- password hashing (scrypt) ---------- */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = (await scrypt(password, salt, SCRYPT.keylen, SCRYPT)).toString('hex');
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${key}`;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, salt, key] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const derived = await scrypt(password, salt, Number(key.length) / 2, {
      N: Number(n), r: Number(r), p: Number(p),
    });
    const expected = Buffer.from(key, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch (err) {
    return false;
  }
}

/* ---------- sessions ---------- */

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function setSessionCookie(res, token, req) {
  const secure = FORCE_SECURE_COOKIE || req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

const selSession = db.prepare(`
  SELECT s.token, s.expires_at, u.id, u.name, u.email, u.onboarding_done
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token = ?`);
const insSession = db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)');
const delSession = db.prepare('DELETE FROM sessions WHERE token = ?');

function currentUser(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const row = selSession.get(token);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    delSession.run(token);
    return null;
  }
  return { id: row.id, name: row.name, email: row.email, onboardingDone: !!row.onboarding_done };
}

function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Требуется вход в аккаунт' });
  req.user = user;
  next();
}

async function startSession(res, req, userId) {
  const token = crypto.randomBytes(48).toString('hex');
  insSession.run(token, userId, Date.now(), Date.now() + SESSION_TTL_MS);
  setSessionCookie(res, token, req);
}

/* ---------- validation helpers ---------- */

function cleanText(v, maxLen) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, maxLen);
}

function validateRegistration(body) {
  const name = cleanText(body.name, 40);
  const password = String(body.password || '');
  if (!name) return { error: 'Укажите имя — как к вам обращаться?', field: 'name' };
  if (name.length < 2) return { error: 'Имя слишком короткое — минимум 2 символа.', field: 'name' };
  if (!password) return { error: 'Придумайте пароль — минимум 8 символов.', field: 'password' };
  if (password.length < 8) return { error: 'Пароль слишком короткий — минимум 8 символов.', field: 'password' };
  if (password.length > 200) return { error: 'Пароль слишком длинный (до 200 символов).', field: 'password' };
  return { name, password };
}

function startOfServerDay() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function validateTaskPayload(body, existingDueDate = null) {
  const title = cleanText(body.title, 120);
  if (!title) return { error: 'Название задачи не может быть пустым.' };
  const description = cleanText(body.description, 1000);
  const category = cleanText(body.category, 24) || 'Другое';
  const priority = PRIORITIES.has(body.priority) ? body.priority : 'medium';
  let dueDate = null;
  if (body.dueDate) {
    const raw = String(body.dueDate);
    const t = new Date(raw);
    if (Number.isNaN(t.getTime())) return { error: 'Некорректная дата напоминания.' };
    dueDate = raw;

    // Задачи с уже прошедшей датой остаются управляемыми: при правке,
    // пока дата не изменена, правило «не раньше сегодня» не применяется.
    const unchanged = existingDueDate !== null && existingDueDate === dueDate;
    if (!unchanged) {
      // Клиент присылает мгновенное значение даты и начало «сегодня» в СВОЕЙ
      // таймзоне — сервер сравнивает их напрямую, без сдвига поясов.
      // Если якорей нет (старый клиент / прямой вызов API) — оцениваем строку
      // по времени сервера.
      const dueTs = Number(body.dueDateTs);
      const todayStart = Number(body.clientTodayStart);
      const clientAnchors = Number.isFinite(dueTs)
        && Number.isFinite(todayStart)
        && todayStart > 1577836800000   // правдоподобный диапазон «сегодня»:
        && todayStart < 4102444800000;  // 2020…2100, отсекает мусорные значения
      const dueInstant = clientAnchors ? dueTs : t.getTime();
      const base = clientAnchors ? todayStart : startOfServerDay();
      if (dueInstant < base) {
        return { error: 'Дата напоминания уже прошла. Выберите сегодняшнюю дату или позже — и всё получится!' };
      }
    }
  }
  return { title, description, category, priority, dueDate };
}

/* ---------- rate limiting for auth endpoints ---------- */

const attempts = new Map(); // ip -> { count, resetAt }
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const rec = attempts.get(ip);
    if (!rec || rec.resetAt < now) {
      attempts.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    rec.count += 1;
    if (rec.count > max) {
      const secs = Math.ceil((rec.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(secs));
      return res.status(429).json({ error: `Слишком много попыток. Подождите ${secs} с.` });
    }
    next();
  };
}

/* ---------- auth routes ---------- */

/* Логин-идентификатор — имя без учета регистра. Сверка идёт по колонке
   name_key (имя, приведенное к нижнему регистру в JS: встроенный SQL
   lower() не обрабатывает кириллицу). Уникальность гарантирует индекс
   idx_users_name_key в db.js; для legacy-баз без индекса дубль всё равно
   отсекается здесь, на уровне API. */
const foldName = (name) => String(name).toLowerCase();
const selUserByNameKey = db.prepare('SELECT * FROM users WHERE name_key = ?');
const selUserById = db.prepare('SELECT id, name, email, created_at, onboarding_done FROM users WHERE id = ?');
const insUser = db.prepare('INSERT INTO users (name, name_key, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
const updOnboarding = db.prepare('UPDATE users SET onboarding_done = 1 WHERE id = ?');

// вычислительно тяжёлая «заглушка» для верификации, когда имени нет в базе:
// время ответа не выдаёт, существует ли аккаунт
const DUMMY_HASH = `scrypt$16384$8$1$${'a'.repeat(32)}$${'b'.repeat(128)}`;

function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email, onboardingDone: !!row.onboarding_done };
}

app.post('/api/auth/register', rateLimit(10, 10 * 60 * 1000), async (req, res) => {
  try {
    const v = validateRegistration(req.body || {});
    if (v.error) return res.status(400).json({ error: v.error, field: v.field });
    if (selUserByNameKey.get(foldName(v.name))) {
      return res.status(409).json({
        error: 'Это имя уже занято — попробуйте другое или войдите в аккаунт.',
        field: 'name',
      });
    }
    const hash = await hashPassword(v.password);
    let info;
    try {
      info = insUser.run(v.name, foldName(v.name), null, hash, Date.now()); // email больше не собирается
    } catch (err) {
      // гонка параллельных регистраций с одинаковым именем — уникальный индекс
      if (/unique/i.test(String(err.message))) {
        return res.status(409).json({
          error: 'Это имя уже занято — попробуйте другое или войдите в аккаунт.',
          field: 'name',
        });
      }
      throw err;
    }
    await startSession(res, req, Number(info.lastInsertRowid));
    const row = selUserById.get(Number(info.lastInsertRowid));
    res.status(201).json({ user: publicUser(row) });
  } catch (err) {
    console.error('register failed:', err);
    res.status(500).json({ error: 'Сервер не смог создать аккаунт. Попробуйте ещё раз.' });
  }
});

app.post('/api/auth/login', rateLimit(10, 10 * 60 * 1000), async (req, res) => {
  try {
    const name = cleanText(req.body?.name, 40);
    const password = String(req.body?.password || '');
    if (!name || !password) {
      return res.status(400).json({ error: 'Введите имя и пароль.' });
    }
    const rows = selUserByNameKey.all(foldName(name));
    if (!rows.length) await verifyPassword(password, DUMMY_HASH);
    let row = null;
    for (const candidate of rows) {
      if (await verifyPassword(password, candidate.password_hash)) { row = candidate; break; }
    }
    if (!row) {
      // одинаковое сообщение для всех случаев — не раскрываем, существует ли имя
      return res.status(401).json({ error: 'Неверное имя или пароль.' });
    }
    await startSession(res, req, row.id);
    res.json({ user: publicUser(row) });
  } catch (err) {
    console.error('login failed:', err);
    res.status(500).json({ error: 'Сервер не смог выполнить вход. Попробуйте ещё раз.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req)[COOKIE_NAME];
  if (token) delSession.run(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Требуется вход в аккаунт' });
  res.json({ user });
});

app.post('/api/auth/onboarding-complete', requireAuth, (req, res) => {
  updOnboarding.run(req.user.id);
  res.json({ ok: true });
});

/* ---------- tasks routes (always scoped to the signed-in user) ---------- */

const selTask = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?');
const selTasksByUser = db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC');
const insTask = db.prepare(`
  INSERT INTO tasks (user_id, title, description, category, due_date, priority, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`);
const updTask = db.prepare(`
  UPDATE tasks SET title = ?, description = ?, category = ?, due_date = ?, priority = ?
  WHERE id = ? AND user_id = ?`);
const updCompleted = db.prepare('UPDATE tasks SET completed = ?, completed_at = ? WHERE id = ? AND user_id = ?');
const updReminded = db.prepare('UPDATE tasks SET reminded = 1 WHERE id = ? AND user_id = ?');
const delTask = db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?');
const delDoneTasks = db.prepare('DELETE FROM tasks WHERE user_id = ? AND completed = 1');

function taskToJson(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    dueDate: row.due_date,
    priority: row.priority,
    completed: !!row.completed,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    reminded: !!row.reminded,
  };
}

app.get('/api/tasks', requireAuth, (req, res) => {
  const rows = selTasksByUser.all(req.user.id);
  res.json({ tasks: rows.map(taskToJson) });
});

app.post('/api/tasks', requireAuth, (req, res) => {
  const v = validateTaskPayload(req.body || {});
  if (v.error) return res.status(400).json({ error: v.error });
  const info = insTask.run(req.user.id, v.title, v.description, v.category, v.dueDate, v.priority, Date.now());
  res.status(201).json({ task: taskToJson(selTask.get(Number(info.lastInsertRowid), req.user.id)) });
});

app.put('/api/tasks/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректный идентификатор задачи.' });
  const existing = selTask.get(id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Задача не найдена.' });
  // старые задачи с прошедшей датой остаются управляемыми: пока дата не меняется,
  // проверка «не раньше сегодня» не применяется
  const v = validateTaskPayload(req.body || {}, existing.due_date);
  if (v.error) return res.status(400).json({ error: v.error });
  updTask.run(v.title, v.description, v.category, v.dueDate, v.priority, id, req.user.id);
  res.json({ task: taskToJson(selTask.get(id, req.user.id)) });
});

app.patch('/api/tasks/:id/completed', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const existing = selTask.get(id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Задача не найдена.' });
  const completed = req.body?.completed ? 1 : 0;
  updCompleted.run(completed, completed ? Date.now() : null, id, req.user.id);
  res.json({ task: taskToJson(selTask.get(id, req.user.id)) });
});

app.post('/api/tasks/:id/reminded', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  updReminded.run(id, req.user.id);
  res.json({ ok: true });
});

app.delete('/api/tasks/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const info = delTask.run(id, req.user.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Задача не найдена.' });
  res.json({ ok: true });
});

app.post('/api/tasks/clear-completed', requireAuth, (req, res) => {
  delDoneTasks.run(req.user.id);
  res.json({ ok: true });
});

/* ---------- stats (streak is computed from completedAt history) ---------- */

const selCompletedDates = db.prepare(`
  SELECT DISTINCT completed_at FROM tasks
  WHERE user_id = ? AND completed = 1 AND completed_at IS NOT NULL`);

function currentStreak(userId) {
  const days = new Set();
  for (const row of selCompletedDates.all(userId)) {
    const d = new Date(row.completed_at);
    days.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }
  let count = 0;
  const d = new Date();
  const key = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  if (!days.has(key(d))) d.setDate(d.getDate() - 1);
  while (days.has(key(d))) {
    count += 1;
    d.setDate(d.getDate() - 1);
  }
  return count;
}

app.get('/api/stats', requireAuth, (req, res) => {
  const rows = selTasksByUser.all(req.user.id);
  const total = rows.length;
  const completed = rows.filter((r) => r.completed).length;
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const completedToday = rows.filter((r) => r.completed_at && r.completed_at >= todayStart.getTime()).length;
  const categories = [...new Set(rows.map((r) => r.category))].sort((a, b) => a.localeCompare(b, 'ru'));
  res.json({
    total, completed, active: total - completed, completedToday,
    streak: currentStreak(req.user.id), categories,
  });
});

/* ---------- static frontend ---------- */

const PUBLIC_DIR = path.join(__dirname, 'public');
app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), { maxAge: '7d' }));
// html/css/js always revalidated (ETag → 304) so updates reach users instantly
app.use(express.static(PUBLIC_DIR, {
  index: false,
  dotfiles: 'ignore',
  setHeaders(res, filePath) {
    if (/\.(html|css|js)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  },
}));

const indexPage = path.join(PUBLIC_DIR, 'index.html');
const loginPage = path.join(PUBLIC_DIR, 'login.html');

app.get('/', (req, res) => {
  if (!currentUser(req)) return res.redirect('/login.html');
  res.sendFile(indexPage);
});

app.get('/login.html', (req, res) => {
  if (currentUser(req)) return res.redirect('/');
  res.sendFile(loginPage);
});

/* ---------- error handling ---------- */

app.use((req, res) => res.status(404).json({ error: 'Страница не найдена' }));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Некорректный формат запроса.' });
  }
  console.error('server error:', err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

app.listen(PORT, () => {
  console.log(`✦ Reminder Universe запущен: http://localhost:${PORT}`);
});
