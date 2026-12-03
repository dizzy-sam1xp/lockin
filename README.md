# LockIn 🔒

A clean, dependency-free, **multi-user** to-do app. Everyone creates
their own account and sees only their own tasks. It ships with no
tasks and no accounts — it starts completely empty.

## Run it (Windows)

1. Install Node.js from https://nodejs.org if you don't have it
   (check with `node --version` in a terminal).
2. Unzip this folder anywhere, open a terminal in it.
3. Run:

   ```
   node server.js
   ```

   (or `npm start`)

4. Open **http://localhost:8788** in your browser, create an account,
   and import your list.

No `npm install` needed — there are no dependencies.

## Accounts & privacy

- **Register / log in** with a username and password (min 6 characters).
  Passwords are stored hashed (scrypt), never in plain text.
- Every account's tasks are stored separately and the API only ever
  returns the logged-in user's own tasks — another user logging in
  sees their own empty list, never yours.
- Sessions are a login cookie. Logging out, or a server restart,
  ends the session (accounts and tasks stay saved).
- In production, data lives in **MongoDB Atlas** (database `lockin`,
  collections `users` and `userTasks`) when the `MONGODB_URI`
  environment variable is set — accounts and tasks then survive
  deploys and restarts. Without it (local runs), the app falls back
  to two git-ignored files next to `server.js`: `users.json`
  (accounts) and `tasks.json` (tasks, grouped by user).

## Deploy it

Any Node host works (Render, Railway, a VPS, …):

- Build command: `npm install`
- Start command: `npm start` (runs `node server.js`)
- The server listens on `process.env.PORT` if set, otherwise 8788.
- Set the environment variable `MONGODB_URI` to your MongoDB Atlas
  connection string so accounts and tasks are stored in Atlas.

Note: without `MONGODB_URI`, data is stored in local files — on free
hosts with an ephemeral filesystem those reset when the host restarts
or redeploys, so Atlas is strongly recommended for real use. Either
way, exporting your list from the app is a good backup habit.

## Your tasks (your data, not the app's)

The app contains **no task list**. To load yours, log in and use the
**Import** button:

- **JSON** — a LockIn export, or any JSON array of task objects
  (title / subject / date / duration).
- **CSV** — with header row `title,subject,date,duration`
  (an optional `done` column also works).

On import you choose **Replace** all your current tasks or **Add** to
them. **Export JSON** downloads your current list (ticks included).

Task shape:

```json
{ "id": "…", "title": "Example task title", "subject": "Study",
  "date": "2026-12-03", "duration": "4 hrs", "done": false,
  "createdAt": "…" }
```

Category is a free-text field — type anything (Work, Study, Gym,
BCS-111, whatever fits your life). The same goes for imported lists:
the `subject` value in JSON/CSV can be any string. Typing exactly
`Important` highlights the task.

## Features

- Per-user accounts with login — your list is private to you
- Tasks grouped by date with per-day and overall progress bars
- Tick off tasks (strikethrough), add / edit / delete
- Filters: All / Today / Pending / Done, plus search
- Tasks marked `Important` are highlighted
- Import / export your own list (JSON / CSV)

## API

Base: `http://localhost:8788` (LAN: `http://<PC-IP>:8788`).
All task routes need a login session cookie — or the user's personal
API key as the `x-api-key` header (that's the ESP32 route).

| Route | What it does |
|---|---|
| `POST /api/auth/register` | Create account `{ username, password }` (also logs you in) |
| `POST /api/auth/login` | Log in |
| `POST /api/auth/logout` | Log out |
| `GET /api/auth/me` | Current user + their API key |
| `GET /api/tasks` | Your tasks |
| `GET /api/tasks?date=2026-12-03` | Your tasks for one date |
| `GET /api/tasks?today=true` | Your tasks for today |
| `POST /api/tasks` | Create a task (JSON body) |
| `PATCH /api/tasks/:id` | Update — e.g. `{"done": true}`, or `{"toggle": true}` |
| `DELETE /api/tasks/:id` | Delete a task |
| `DELETE /api/tasks` | Delete ALL of your tasks (your list only) |
| `POST /api/import` | Bulk import `{ tasks: [...], mode: "replace" \| "append" }` |

## ESP32 ticker (later)

A starter Arduino sketch and wiring plan live in `esp32/` — the ESP32
will fetch `/api/tasks?today=true` over Wi-Fi with its owner's
`x-api-key` header, show pending tasks on the OLED, scroll with
button 1, mark done with button 2 (PATCH), and beep the buzzer on
completion. Each user's key only ever unlocks their own list.
