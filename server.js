// LockIn — multi-user to-do server.
// Plain Node http server, no npm packages. Run: node server.js
// Serves the frontend from ./public and a JSON API.
//
// Multi-user model:
//   users.json  — accounts: { id, username, passHash (scrypt), apiKey, createdAt }
//   tasks.json  — tasks grouped by owner: { "<userId>": [ ...tasks ] }
// Every /api/tasks* route requires a login session cookie, OR the
// user's personal API key (header "x-api-key") — the API key is how
// the ESP32 ticker will fetch its owner's tasks later.
// Sessions live in memory, so a server restart logs everyone out
// (tasks and accounts are on disk and survive).
// Listens on 0.0.0.0 (PORT env or 8788).

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 8788;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const TASKS_FILE = path.join(ROOT, "tasks.json");
const USERS_FILE = path.join(ROOT, "users.json");
const SESSION_COOKIE = "lockin_session";

// ---------- storage ----------

function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function loadUsers() {
  const users = readJSON(USERS_FILE, []);
  return Array.isArray(users) ? users : [];
}
function saveUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), "utf8");
}

// Tasks are stored as { userId: [tasks] }. A legacy plain array
// (single-user versions of LockIn) is migrated to an unowned bucket
// that no account can see, rather than leaking it to the next signup.
function loadTaskStore() {
  const raw = readJSON(TASKS_FILE, {});
  if (Array.isArray(raw)) {
    const store = { _legacy_unowned: raw };
    saveTaskStore(store);
    return store;
  }
  return raw && typeof raw === "object" ? raw : {};
}
function saveTaskStore(store) {
  fs.writeFileSync(TASKS_FILE, JSON.stringify(store, null, 2), "utf8");
}
function loadTasks(userId) {
  const store = loadTaskStore();
  return Array.isArray(store[userId]) ? store[userId] : [];
}
function saveTasks(userId, tasks) {
  const store = loadTaskStore();
  store[userId] = tasks;
  saveTaskStore(store);
}

// ---------- auth ----------

const sessions = new Map(); // token -> userId

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}
function makePasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + hashPassword(password, salt);
}
function checkPassword(password, record) {
  const [salt, expected] = String(record).split(":");
  if (!salt || !expected) return false;
  const actual = Buffer.from(hashPassword(password, salt), "hex");
  const want = Buffer.from(expected, "hex");
  return actual.length === want.length && crypto.timingSafeEqual(actual, want);
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function publicUser(user) {
  return { id: user.id, username: user.username, apiKey: user.apiKey };
}

// Returns the logged-in user, or null. Accepts the session cookie
// (browser) or the x-api-key header (ESP32 / scripts).
function authUser(req) {
  const users = loadUsers();
  const apiKey = req.headers["x-api-key"];
  if (apiKey) {
    return users.find((u) => u.apiKey && u.apiKey === apiKey) || null;
  }
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token && sessions.has(token)) {
    return users.find((u) => u.id === sessions.get(token)) || null;
  }
  return null;
}

function newId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
}

function localToday() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// ---------- helpers ----------

function sendJSON(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Api-Key",
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function serveStatic(req, res, urlPath) {
  let rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("Not found");
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

// ---------- server ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (req.method === "OPTIONS") return sendJSON(res, 204, {});

  // ----- auth API -----
  if (pathname === "/api/auth/register" && req.method === "POST") {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return sendJSON(res, 400, { error: "Invalid JSON" });
    }
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (username.length < 3) return sendJSON(res, 400, { error: "Username must be at least 3 characters" });
    if (!/^[a-z0-9_.-]+$/.test(username)) return sendJSON(res, 400, { error: "Username: letters, numbers, _ . - only" });
    if (password.length < 6) return sendJSON(res, 400, { error: "Password must be at least 6 characters" });
    const users = loadUsers();
    if (users.some((u) => u.username === username)) {
      return sendJSON(res, 409, { error: "That username is taken" });
    }
    const user = {
      id: newId("u"),
      username,
      passHash: makePasswordRecord(password),
      apiKey: crypto.randomBytes(24).toString("hex"),
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    saveUsers(users);
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, user.id);
    return sendJSON(res, 201, publicUser(user), {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`,
    });
  }

  if (pathname === "/api/auth/login" && req.method === "POST") {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return sendJSON(res, 400, { error: "Invalid JSON" });
    }
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    const user = loadUsers().find((u) => u.username === username);
    if (!user || !checkPassword(password, user.passHash)) {
      return sendJSON(res, 401, { error: "Wrong username or password" });
    }
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, user.id);
    return sendJSON(res, 200, publicUser(user), {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`,
    });
  }

  if (pathname === "/api/auth/logout" && req.method === "POST") {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) sessions.delete(token);
    return sendJSON(res, 200, { ok: true }, {
      "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
    });
  }

  if (pathname === "/api/auth/me" && req.method === "GET") {
    const user = authUser(req);
    if (!user) return sendJSON(res, 401, { error: "Not logged in" });
    return sendJSON(res, 200, publicUser(user));
  }

  // ----- task API (login required; every user sees only their own) -----
  if (pathname.startsWith("/api/tasks") || pathname === "/api/import") {
    const user = authUser(req);
    if (!user) return sendJSON(res, 401, { error: "Login required" });

    if (pathname === "/api/tasks" && req.method === "GET") {
      let tasks = loadTasks(user.id);
      if (url.searchParams.get("today") === "true") {
        const today = localToday();
        tasks = tasks.filter((t) => t.date === today);
      } else if (url.searchParams.get("date")) {
        const date = url.searchParams.get("date");
        tasks = tasks.filter((t) => t.date === date);
      }
      return sendJSON(res, 200, tasks);
    }

    if (pathname === "/api/tasks" && req.method === "POST") {
      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJSON(res, 400, { error: "Invalid JSON" });
      }
      if (!body.title || typeof body.title !== "string") {
        return sendJSON(res, 400, { error: "title is required" });
      }
      const task = {
        id: newId("t"),
        title: body.title.trim(),
        subject: body.subject || "Other",
        date: body.date || localToday(),
        duration: body.duration || "",
        done: Boolean(body.done),
        createdAt: new Date().toISOString(),
      };
      const tasks = loadTasks(user.id);
      tasks.push(task);
      saveTasks(user.id, tasks);
      return sendJSON(res, 201, task);
    }

    // Bulk import: body { tasks: [...], mode: "replace" | "append" }
    if (pathname === "/api/import" && req.method === "POST") {
      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJSON(res, 400, { error: "Invalid JSON" });
      }
      if (!Array.isArray(body.tasks)) return sendJSON(res, 400, { error: "tasks array is required" });
      const incoming = body.tasks
        .filter((t) => t && typeof t.title === "string" && t.title.trim())
        .map((t) => ({
          id: typeof t.id === "string" && t.id ? t.id : newId("t"),
          title: t.title.trim(),
          subject: t.subject || "Other",
          date: t.date || localToday(),
          duration: t.duration || "",
          done: Boolean(t.done),
          createdAt: t.createdAt || new Date().toISOString(),
        }));
      const tasks = body.mode === "append" ? loadTasks(user.id).concat(incoming) : incoming;
      saveTasks(user.id, tasks);
      return sendJSON(res, 200, tasks);
    }

    // Clear the user's ENTIRE list (their tasks only).
    if (pathname === "/api/tasks" && req.method === "DELETE") {
      saveTasks(user.id, []);
      return sendJSON(res, 200, { ok: true });
    }

    const idMatch = pathname.match(/^\/api\/tasks\/(.+)$/);
    if (idMatch && req.method === "PATCH") {
      const id = decodeURIComponent(idMatch[1]);
      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJSON(res, 400, { error: "Invalid JSON" });
      }
      const tasks = loadTasks(user.id);
      const task = tasks.find((t) => t.id === id);
      if (!task) return sendJSON(res, 404, { error: "Task not found" });
      if (body.toggle === true) task.done = !task.done;
      if (typeof body.done === "boolean") task.done = body.done;
      if (typeof body.title === "string" && body.title.trim()) task.title = body.title.trim();
      if (typeof body.subject === "string") task.subject = body.subject;
      if (typeof body.date === "string") task.date = body.date;
      if (typeof body.duration === "string") task.duration = body.duration;
      saveTasks(user.id, tasks);
      return sendJSON(res, 200, task);
    }

    if (idMatch && req.method === "DELETE") {
      const id = decodeURIComponent(idMatch[1]);
      const tasks = loadTasks(user.id);
      const next = tasks.filter((t) => t.id !== id);
      if (next.length === tasks.length) return sendJSON(res, 404, { error: "Task not found" });
      saveTasks(user.id, next);
      return sendJSON(res, 200, { ok: true, id });
    }

    return sendJSON(res, 404, { error: "Unknown API route" });
  }

  if (pathname.startsWith("/api/")) return sendJSON(res, 404, { error: "Unknown API route" });

  // ----- static frontend -----
  if (req.method === "GET") return serveStatic(req, res, pathname);
  res.writeHead(405, { "Content-Type": "text/plain" });
  res.end("Method not allowed");
});

server.listen(PORT, "0.0.0.0", () => {
  loadUsers();
  loadTaskStore();
  console.log(`LockIn is running: http://localhost:${PORT}`);
  console.log(`ESP32 for a user: GET http://<this-PC-LAN-IP>:${PORT}/api/tasks?today=true with header x-api-key: <user's key>`);
});
