// LockIn — multi-user to-do server.
// Plain Node http server. Run: node server.js
// Serves the frontend from ./public and a JSON API.
//
// Storage:
//   If MONGODB_URI is set (production on Render), accounts and tasks
//   live in MongoDB Atlas (database "lockin", collections "users" and
//   "userTasks") and survive deploys and restarts.
//   Without MONGODB_URI (local runs), it falls back to files next to
//   this script: users.json and tasks.json. On hosts with a temporary
//   disk (Render free) those files are wiped on every deploy — that
//   is exactly why production uses Atlas.
//   users: { id, username, passHash (scrypt), apiKey, createdAt }
//   tasks are stored per user: one document { _id: userId, tasks: [] }
//
// Every /api/tasks* route requires a login session cookie, OR the
// user's personal API key (header "x-api-key") — the API key is how
// the ESP32 ticker fetches its owner's tasks.
// Sessions live in memory, so a server restart logs everyone out
// (accounts and tasks are in the database and survive).
// Listens on 0.0.0.0 (PORT env or 8788).

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

let MongoClient = null;
try {
  ({ MongoClient } = require("mongodb"));
} catch {
  MongoClient = null;
}

const PORT = process.env.PORT || 8788;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const TASKS_FILE = path.join(ROOT, "tasks.json");
const USERS_FILE = path.join(ROOT, "users.json");
const SESSION_COOKIE = "lockin_session";
const MONGO_URI = process.env.MONGODB_URI || "";

// ---------- storage ----------

let usersCol = null;
let tasksCol = null;
let storageMode = "files";

async function initStore() {
  if (MONGO_URI && MongoClient) {
    const client = new MongoClient(MONGO_URI);
    await client.connect();
    const db = client.db("lockin");
    usersCol = db.collection("users");
    tasksCol = db.collection("userTasks");
    await usersCol.createIndex({ username: 1 }, { unique: true });
    storageMode = "mongodb";
    console.log("Storage: MongoDB Atlas (database: lockin)");
  } else {
    if (MONGO_URI && !MongoClient) {
      console.error("MONGODB_URI is set but the mongodb package is missing — run npm install. Falling back to files.");
    }
    storageMode = "files";
    console.log("Storage: local files (users.json / tasks.json)");
  }
}

function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function loadUsersFile() {
  const users = readJSON(USERS_FILE, []);
  return Array.isArray(users) ? users : [];
}

// Tasks file shape: { userId: [tasks] }. A legacy plain array
// (single-user versions of LockIn) is migrated to an unowned bucket
// that no account can see, rather than leaking it to the next signup.
function loadTaskStoreFile() {
  const raw = readJSON(TASKS_FILE, {});
  if (Array.isArray(raw)) {
    const store = { _legacy_unowned: raw };
    fs.writeFileSync(TASKS_FILE, JSON.stringify(store, null, 2), "utf8");
    return store;
  }
  return raw && typeof raw === "object" ? raw : {};
}

async function findUserByUsername(username) {
  if (storageMode === "mongodb") return usersCol.findOne({ username });
  return loadUsersFile().find((u) => u.username === username) || null;
}
async function findUserById(id) {
  if (storageMode === "mongodb") return usersCol.findOne({ id });
  return loadUsersFile().find((u) => u.id === id) || null;
}
async function findUserByApiKey(apiKey) {
  if (storageMode === "mongodb") return usersCol.findOne({ apiKey });
  return loadUsersFile().find((u) => u.apiKey && u.apiKey === apiKey) || null;
}
async function insertUser(user) {
  if (storageMode === "mongodb") {
    await usersCol.insertOne({ ...user });
    return;
  }
  const users = loadUsersFile();
  users.push(user);
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), "utf8");
}

async function loadTasks(userId) {
  if (storageMode === "mongodb") {
    const doc = await tasksCol.findOne({ _id: userId });
    return doc && Array.isArray(doc.tasks) ? doc.tasks : [];
  }
  const store = loadTaskStoreFile();
  return Array.isArray(store[userId]) ? store[userId] : [];
}
async function saveTasks(userId, tasks) {
  if (storageMode === "mongodb") {
    await tasksCol.replaceOne({ _id: userId }, { _id: userId, tasks }, { upsert: true });
    return;
  }
  const store = loadTaskStoreFile();
  store[userId] = tasks;
  fs.writeFileSync(TASKS_FILE, JSON.stringify(store, null, 2), "utf8");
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
async function authUser(req) {
  const apiKey = req.headers["x-api-key"];
  if (apiKey) return findUserByApiKey(apiKey);
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token && sessions.has(token)) return findUserById(sessions.get(token));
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
  let rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\//, "");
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

  if (pathname === "/api/health" && req.method === "GET") {
    return sendJSON(res, 200, { ok: true, storage: storageMode });
  }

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
    if (await findUserByUsername(username)) {
      return sendJSON(res, 409, { error: "That username is taken" });
    }
    const user = {
      id: newId("u"),
      username,
      passHash: makePasswordRecord(password),
      apiKey: crypto.randomBytes(24).toString("hex"),
      createdAt: new Date().toISOString(),
    };
    try {
      await insertUser(user);
    } catch (e) {
      if (e && e.code === 11000) return sendJSON(res, 409, { error: "That username is taken" });
      throw e;
    }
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
    const user = await findUserByUsername(username);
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
    const user = await authUser(req);
    if (!user) return sendJSON(res, 401, { error: "Not logged in" });
    return sendJSON(res, 200, publicUser(user));
  }

  // ----- task API (login required; every user sees only their own) -----
  if (pathname.startsWith("/api/tasks") || pathname === "/api/import") {
    const user = await authUser(req);
    if (!user) return sendJSON(res, 401, { error: "Login required" });

    if (pathname === "/api/tasks" && req.method === "GET") {
      let tasks = await loadTasks(user.id);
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
      const tasks = await loadTasks(user.id);
      tasks.push(task);
      await saveTasks(user.id, tasks);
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
      const tasks = body.mode === "append" ? (await loadTasks(user.id)).concat(incoming) : incoming;
      await saveTasks(user.id, tasks);
      return sendJSON(res, 200, tasks);
    }

    // Clear the user's ENTIRE list (their tasks only).
    if (pathname === "/api/tasks" && req.method === "DELETE") {
      await saveTasks(user.id, []);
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
      const tasks = await loadTasks(user.id);
      const task = tasks.find((t) => t.id === id);
      if (!task) return sendJSON(res, 404, { error: "Task not found" });
      if (body.toggle === true) task.done = !task.done;
      if (typeof body.done === "boolean") task.done = body.done;
      if (typeof body.title === "string" && body.title.trim()) task.title = body.title.trim();
      if (typeof body.subject === "string") task.subject = body.subject;
      if (typeof body.date === "string") task.date = body.date;
      if (typeof body.duration === "string") task.duration = body.duration;
      await saveTasks(user.id, tasks);
      return sendJSON(res, 200, task);
    }

    if (idMatch && req.method === "DELETE") {
      const id = decodeURIComponent(idMatch[1]);
      const tasks = await loadTasks(user.id);
      const next = tasks.filter((t) => t.id !== id);
      if (next.length === tasks.length) return sendJSON(res, 404, { error: "Task not found" });
      await saveTasks(user.id, next);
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

initStore()
  .then(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`LockIn is running: http://localhost:${PORT}`);
      console.log(`ESP32 for a user: GET http://<this-PC-LAN-IP>:${PORT}/api/tasks?today=true with header x-api-key: <user's key>`);
    });
  })
  .catch((e) => {
    console.error("Could not connect to the database:", e.message);
    process.exit(1);
  });
