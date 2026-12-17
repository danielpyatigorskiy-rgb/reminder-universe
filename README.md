# Reminder Universe 🔥

A multi-user task manager with a real backend and a living fire-spirit mascot.
Register with just a **name and password**, keep your tasks with categories,
priorities and due dates — and watch your personal fire spirit blink, watch the
cursor, celebrate completed tasks and grow a daily streak.

> **Note on language:** the application interface is in Russian. The code,
> comments and this README are written to be readable for an international
> audience.

---

## Main features

**Tasks**
- Quick add line + detailed dialog (title, description, category, priority, due date).
- Categories with autocomplete, priorities (low / medium / high), due-date reminders.
- Past-date protection: the calendar blocks already-gone dates, and both the
  client and the server reject them (with a friendly explanation).
- Search, status tabs (All / Active / Completed) with live counters, category
  and priority filters, three sortings plus direction toggle, grouping by status.
- Edit, complete / reopen, two-step delete confirmation, "clear completed" bulk action.
- Progress ring (% done) and a daily streak 🔥 with milestone celebrations.

**The mascot** 🌶️
- A fire spirit rendered from 25 hand-made sprites: front/back/side/top/bottom
  views, blinking, joy, shock, sadness, anger, embarrassment, fear, thinking,
  fatigue, sleep, inspiration, fright, love, run, jump, flight, sitting, playful.
- A state machine with idle animations, eye tracking, poke reactions, speech
  bubbles, and reactions to app events (task added/completed/deleted, errors).

**Accounts & security**
- Registration and login with **name + password only** (no email required).
  The name is the unique, case-insensitive login identifier
  (a «Мария»/«МАРИЯ» pair counts as one name).
- Passwords are never stored in plain text: each one is salted and hashed with
  `scrypt` (N=16384, r=8, p=1, 64-byte key, unique 16-byte salt per user).
- Sessions: 30 days, httpOnly `SameSite=Lax` cookie (optional `Secure` flag).
- Login responses do not reveal whether a name exists (same message and timing
  for "unknown name" and "wrong password").
- Every task operation is filtered by `user_id` on the server — one user can
  never read or modify another user's tasks, even with direct API calls.
- Rate limiting on auth endpoints (10 attempts / 10 min per IP), security
  headers, XSS-safe rendering (`textContent` everywhere).
- New users get a friendly onboarding card; users of the old single-user
  version are offered a one-click import of their previous tasks.

---

## Technologies

| Layer | Choice |
|---|---|
| Runtime | Node.js **22.5+** (uses the built-in `node:sqlite` module) |
| Backend | Express 5 — the **only** dependency |
| Database | SQLite (WAL mode), zero native addons, no separate DB server |
| Frontend | Vanilla HTML/CSS/JS — no build step, no frameworks |
| Styling | Hand-written design system, responsive (desktop / tablet / mobile) |

---

## Project structure

```
reminder-universe/
├── server.js              # Express server: API, static files, security guards
├── db.js                  # SQLite schema + automatic migrations
├── package.json           # scripts and the single dependency (express)
├── package-lock.json      # locked dependency versions
├── .gitignore             # keeps node_modules/, data/, logs, secrets out of git
└── public/                # the whole frontend (the only served folder)
    ├── index.html         # dashboard (requires login; otherwise redirects)
    ├── login.html         # login + registration page
    ├── style.css          # design system + mascot animations
    ├── script.js          # app logic (talks to /api/*)
    ├── auth.js            # login/registration page logic
    ├── mascot.js          # mascot state machine
    ├── tooltip.js         # CSS tooltips
    └── assets/mascot/     # 25 fire-spirit sprites
```

`data/app.db` (the SQLite database) is created automatically on first start and
is **not part of the repository** — see "Database" below.

---

## Requirements

- **Node.js 22.5 or newer** (Node 22 LTS or 24 LTS both work). The app relies
  on `node:sqlite`, which is built into Node — no native modules to compile.
- npm (comes with Node).
- That's all: there is no database server, no build tool and no other service.

Check your version:

```bash
node --version
```

---

## Installation

1. Get the project — either clone it:

   ```bash
   git clone https://github.com/<your-username>/reminder-universe.git
   cd reminder-universe
   ```

   … or download the ZIP from GitHub (**Code → Download ZIP**) and unpack it.

2. Install dependencies (one package — fast):

   ```bash
   npm install
   ```

---

## Environment variables

The app works with **no configuration at all** — both variables are optional:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `COOKIE_SECURE` | off | Set to `1` to add the `Secure` flag to session cookies — do this when running behind HTTPS |

Examples:

```bash
PORT=4000 npm start          # run on http://localhost:4000
COOKIE_SECURE=1 npm start    # force Secure cookies (HTTPS deployments)
```

> The app reads normal **shell environment variables**. It does not parse
> `.env` files, so a `.env.example` is intentionally not shipped. If you later
> add a `dotenv` loader, keep real `.env` files out of git (already covered by
> `.gitignore`).

---

## Running locally

```bash
npm start
```

Then open **http://localhost:3000** in your browser.

- You will be redirected to the login page.
- Switch to the **«Регистрация»** tab, enter a name (it becomes your login) and
  a password of at least 8 characters — and you are in.
- To stop the server, press `Ctrl + C` in the terminal.

---

## Database

- The SQLite file `data/app.db` and its folder are **created automatically**
  on first start. There is nothing to install or configure.
- The database holds every account and every task. It is listed in
  `.gitignore` and is **never uploaded to GitHub** — user data stays on your
  machine (or on your server's disk).
- `db.js` runs schema migrations at startup. If the database was created by an
  older version of the app (when email was required for registration), it is
  migrated automatically and safely: accounts, passwords and tasks are
  preserved, and users simply sign in with their name + old password.
- Backup = copy `data/app.db` (better: stop the server first). Deleting the
  `data/` folder resets the app to a fresh start.

---

## Authentication

- Sign-up and sign-in use **name + password only**; email is not collected.
- Two users cannot take the same name, even with different letter case — the
  check happens in the API and is enforced by a unique index in the database.
- Passwords are stored only as `scrypt` hashes with a per-user random salt.
- Errors are shown inline, right under the field that caused them, in a
  friendly form (e.g. "this name is already taken"), and stay visible until
  you start fixing the field.
- Sessions live 30 days; "Выйти" (top-right) signs out and clears the cookie.

---

## Deployment note (GitHub ≠ hosting)

Uploading this project to GitHub publishes the **source code** — it does not
put the application online. The app is a Node.js server with a database, so
running it for other people requires a host that executes Node.js
(Render, Railway, Fly.io, a VPS, etc.): deploy the repo there, run
`npm install && npm start`, set `PORT`/`COOKIE_SECURE` as the host advises,
and make sure the host provides a **persistent disk** for `data/app.db`
(keep backups — user accounts and tasks live in that file).

---

## License

No open-source license has been chosen yet. Without a `LICENSE` file the
default "all rights reserved" applies — add one (e.g. MIT) if you want to let
others reuse the code.
