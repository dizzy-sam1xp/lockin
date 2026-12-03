# LockIn 🔒

A clean, dependency-free to-do app. **It ships with no tasks at all** —
it starts empty, and you import your own list.

## Run it (Windows)

1. Install Node.js from https://nodejs.org if you don't have it
   (check with `node --version` in a terminal).
2. Unzip this folder anywhere, open a terminal in it.
3. Run:

   ```
   node server.js
   ```

   (or `npm start`)

4. Open **http://localhost:8788** in your browser.

No `npm install` needed — there are no dependencies.

## Deploy it

Any Node host works (Render, Railway, a VPS, …):

- Build command: none
- Start command: `npm start` (runs `node server.js`)
- The server listens on `process.env.PORT` if set, otherwise 8788.

Note: tasks are stored in `tasks.json` on the server's disk, so on a
free host with an ephemeral filesystem the list resets when the host
restarts. Export your list from the app to back it up.

## Your tasks (your data, not the app's)

The app contains **no task list**. On first run it creates an empty
`tasks.json` next to `server.js`; every tick, edit, add and delete is
saved there.

To load a list, use the **Import** button and upload:

- **JSON** — a LockIn export, or any JSON array of task objects
  (title / subject / date / duration).
- **CSV** — with header row `title,subject,date,duration`
  (an optional `done` column also works).

On import you choose **Replace** all current tasks or **Add** to them.
**Export JSON** downloads your current list (ticks included), so you
can back it up or move it to another PC.

Task shape:

```json
{ "id": "…", "title": "Example task title", "subject": "Study",
  "date": "2026-12-03", "duration": "4 hrs", "done": false,
  "createdAt": "…" }
```

Subjects: `BCS-111`, `Maths`, `Revision`, `Exam`, `Other`.

## Features

- Tasks grouped by date with per-day and overall progress bars
- Tick off tasks (strikethrough), add / edit / delete
- Filters: All / Today / Pending / Done, plus search
- Exam-day tasks (subject `Exam`) highlighted
- Works offline as a plain file too — but then data stays in the
  browser (localStorage cache); the server version is the real one.

## API (also what the ESP32 will use)

Base: `http://localhost:8788` (LAN: `http://<PC-IP>:8788`)

| Route | What it does |
|---|---|
| `GET /api/tasks` | All tasks |
| `GET /api/tasks?date=2026-12-03` | Tasks for one date |
| `GET /api/tasks?today=true` | Today's tasks (server's local date) |
| `POST /api/tasks` | Create a task (JSON body) |
| `PATCH /api/tasks/:id` | Update — e.g. `{"done": true}`, or `{"toggle": true}` |
| `DELETE /api/tasks/:id` | Delete a task |
| `POST /api/import` | Bulk import `{ tasks: [...], mode: "replace" \| "append" }` |

## ESP32 ticker (later)

A starter Arduino sketch and wiring plan live in `esp32/` — the ESP32
will fetch `/api/tasks?today=true` over Wi-Fi, show pending tasks on
the OLED, scroll with button 1, mark done with button 2 (PATCH), and
beep the buzzer on completion. The API is ready for it now; the
hardware hookup happens when the parts land.
