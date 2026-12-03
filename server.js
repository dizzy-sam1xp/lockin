// LockIn — to-do server.
// Plain Node http server, no npm packages. Run: node server.js
// Serves the frontend from ./public and a JSON API backed by ./tasks.json.
// NO task list ships with this app: it starts empty and the user imports
// their own list (JSON/CSV) through the app, or via POST /api/import.
//   tasks.json — the working file, created empty on first run; every
//   tick, edit, add and delete is saved here.
// Listens on 0.0.0.0 (PORT env or 8788) so an ESP32 on the same
// Wi-Fi/LAN can reach the API later, and so it can be deployed as-is.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 8788;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_FILE = path.join(ROOT, "tasks.json");

// ---------- data layer ----------

function loadTasks() {
  if (!fs.existsSync(DATA_FILE)) {
    saveTasks([]);
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveTasks(tasks) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(tasks, null, 2), "utf8");
}

function localToday() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function newId() {
  return "t-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
}

// ---------- helpers ----------

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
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

  // ----- API -----
  if (pathname === "/api/tasks" && req.method === "GET") {
    let tasks = loadTasks();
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
      id: newId(),
      title: body.title.trim(),
      subject: body.subject || "Other",
      date: body.date || localToday(),
      duration: body.duration || "",
      done: Boolean(body.done),
      createdAt: new Date().toISOString(),
    };
    const tasks = loadTasks();
    tasks.push(task);
    saveTasks(tasks);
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
        id: typeof t.id === "string" && t.id ? t.id : newId(),
        title: t.title.trim(),
        subject: t.subject || "Other",
        date: t.date || localToday(),
        duration: t.duration || "",
        done: Boolean(t.done),
        createdAt: t.createdAt || new Date().toISOString(),
      }));
    const tasks = body.mode === "append" ? loadTasks().concat(incoming) : incoming;
    saveTasks(tasks);
    return sendJSON(res, 200, tasks);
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
    const tasks = loadTasks();
    const task = tasks.find((t) => t.id === id);
    if (!task) return sendJSON(res, 404, { error: "Task not found" });
    if (body.toggle === true) task.done = !task.done;
    if (typeof body.done === "boolean") task.done = body.done;
    if (typeof body.title === "string" && body.title.trim()) task.title = body.title.trim();
    if (typeof body.subject === "string") task.subject = body.subject;
    if (typeof body.date === "string") task.date = body.date;
    if (typeof body.duration === "string") task.duration = body.duration;
    saveTasks(tasks);
    return sendJSON(res, 200, task);
  }

  if (idMatch && req.method === "DELETE") {
    const id = decodeURIComponent(idMatch[1]);
    const tasks = loadTasks();
    const next = tasks.filter((t) => t.id !== id);
    if (next.length === tasks.length) return sendJSON(res, 404, { error: "Task not found" });
    saveTasks(next);
    return sendJSON(res, 200, { ok: true, id });
  }

  if (pathname.startsWith("/api/")) return sendJSON(res, 404, { error: "Unknown API route" });

  // ----- static frontend -----
  if (req.method === "GET") return serveStatic(req, res, pathname);
  res.writeHead(405, { "Content-Type": "text/plain" });
  res.end("Method not allowed");
});

server.listen(PORT, "0.0.0.0", () => {
  loadTasks(); // first run: create an empty tasks.json
  console.log(`LockIn is running: http://localhost:${PORT}`);
  console.log(`API for ESP32 later: http://<this-PC-LAN-IP>:${PORT}/api/tasks?today=true`);
});
