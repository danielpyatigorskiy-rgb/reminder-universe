/* ============================================================
   Reminder Universe — db.js
   SQLite via node:sqlite (built into Node 22.5+, no native deps).
   Schema: users, sessions, tasks. The database file lives in
   ./data/ which is NOT served statically by the server.
   Логин-идентификатор пользователя — ИМЯ (case-insensitive, unique).
   email остался как необязательная legacy-колонка: старые аккаунты
   сохраняют свои адреса, ничего не удаляется и не конвертируется.
   ============================================================ */

'use strict';

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    name_key        TEXT    NOT NULL DEFAULT '',
    email           TEXT,
    password_hash   TEXT    NOT NULL,
    created_at      INTEGER NOT NULL,
    onboarding_done INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS tasks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        TEXT    NOT NULL,
    description  TEXT    NOT NULL DEFAULT '',
    category     TEXT    NOT NULL DEFAULT 'Другое',
    due_date     TEXT,
    priority     TEXT    NOT NULL DEFAULT 'medium'
                 CHECK (priority IN ('low', 'medium', 'high')),
    completed    INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    completed_at INTEGER,
    reminded     INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);
`);

/* ---------- migration: имя становится логином ----------

   Старая схема требовала уникальный email и разрешала дубли имён.
   Новая: регистрация и вход по имени + паролю.

   Миграция идемпотентна (проверяет схему при каждом запуске) и
   безопасна для существующих данных:
   - rebuild таблицы users ТОЛЬКО если email был NOT NULL (старая
     схема); все строки переносятся как есть — id, имена, хеши
     паролей, email-адреса legacy-аккаунтов сохраняются;
   - задачи остаются привязанными к тем же user_id (FK ссылается
     по имени таблицы, которое восстанавливается при переименовании);
   - добавляется колонка name_key — имя, приведённое к нижнему
     регистру В JS (встроенный SQL lower() не знает кириллицу и
     пропустил бы пару «Мария»/«МАРИЯ»), и уникальный индекс по ней.
     Если в legacy-данных есть дубликаты имён, индекс не создаётся,
     пишется предупреждение: такие аккаунты продолжают работать,
     а новые регистрации с занятым именем отклоняются на уровне API. */

const foldName = (name) => String(name).toLowerCase();

function migrateUsersToNameLogin() {
  const cols = db.prepare('PRAGMA table_info(users)').all();
  if (!cols.length) return; // пустая база — CREATE выше уже создал новую схему
  const emailCol = cols.find((c) => c.name === 'email');
  if (!emailCol) return; // неизвестная схема — ничего не трогаем
  const hasNameKey = cols.some((c) => c.name === 'name_key');

  if (emailCol.notnull === 1) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE users_new (
          id              INTEGER PRIMARY KEY AUTOINCREMENT,
          name            TEXT    NOT NULL,
          name_key        TEXT    NOT NULL DEFAULT '',
          email           TEXT,
          password_hash   TEXT    NOT NULL,
          created_at      INTEGER NOT NULL,
          onboarding_done INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO users_new (id, name, name_key, email, password_hash, created_at, onboarding_done)
          SELECT id, name, '', email, password_hash, created_at, onboarding_done FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      console.error('users table migration failed:', err);
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
    const broken = db.prepare('PRAGMA foreign_key_check').all();
    if (broken.length) console.error('foreign_key_check after migration:', broken);
  } else if (!hasNameKey) {
    db.exec("ALTER TABLE users ADD COLUMN name_key TEXT NOT NULL DEFAULT '';");
  }

  // заполнение name_key построчно в JS — с полноценным Unicode-toLowerCase
  const updKey = db.prepare('UPDATE users SET name_key = ? WHERE id = ?');
  for (const row of db.prepare('SELECT id, name FROM users WHERE name_key = ?').all('')) {
    updKey.run(foldName(row.name), row.id);
  }

  // прежний ASCII-индекс не нужен, заменяем на name_key
  db.exec('DROP INDEX IF EXISTS idx_users_name_lower;');
  const idx = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_users_name_key'").get();
  if (!idx) {
    try {
      db.exec('CREATE UNIQUE INDEX idx_users_name_key ON users(name_key);');
    } catch (err) {
      console.warn('migration: в данных есть дубликаты имён (без учета регистра) — ' +
        'уникальный индекс на имя не создан. Существующие аккаунты продолжают ' +
        'работать; новые регистрации с уже занятым именем отклоняются на уровне API.');
    }
  }
}
migrateUsersToNameLogin();

/* housekeeping: drop expired sessions once an hour (does not keep the
   process alive — timer is unref'd) */
const cleanup = db.prepare('DELETE FROM sessions WHERE expires_at < ?');
setInterval(() => {
  try { cleanup.run(Date.now()); } catch (err) { console.error('session cleanup failed:', err); }
}, 60 * 60 * 1000).unref();

module.exports = { db };
