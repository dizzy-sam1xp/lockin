// LockIn frontend — vanilla JS, multi-user.
// Nothing is shown until the user logs in; the server keeps every
// account's tasks separate and only ever returns the logged-in
// user's own list. There is no built-in task list anywhere.

let tasks = [];
let currentUser = null;
let currentFilter = "all";
let searchText = "";
let authMode = "login"; // or "register"

const $ = (id) => document.getElementById(id);

// ---------- date helpers (dates + durations only, no clock scheduling) ----------
function todayStr() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}
function prettyDate(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}

// ---------- API ----------
async function api(path, opts) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    showAuth();
    throw new Error("Login required");
  }
  if (!res.ok) {
    let msg = "Request failed (" + res.status + ")";
    try {
      const j = await res.json();
      if (j && j.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
  return res.json();
}

// ---------- auth ----------
function showAuth() {
  currentUser = null;
  tasks = [];
  $("authView").classList.remove("hidden");
  $("appView").classList.add("hidden");
  $("userBar").classList.add("hidden");
}
function showApp() {
  $("authView").classList.add("hidden");
  $("appView").classList.remove("hidden");
  $("userBar").classList.remove("hidden");
  $("whoami").textContent = "👤 " + currentUser.username;
}

function setAuthMode(mode) {
  authMode = mode;
  const login = mode === "login";
  $("authTitle").textContent = login ? "Log in to LockIn" : "Create your LockIn account";
  $("authSubmit").textContent = login ? "Log in" : "Create account";
  $("authSwitchText").textContent = login ? "New here?" : "Already have an account?";
  $("authSwitchBtn").textContent = login ? "Create an account" : "Log in";
  $("authError").classList.add("hidden");
  $("aPassword").setAttribute("autocomplete", login ? "current-password" : "new-password");
}
$("authSwitchBtn").addEventListener("click", () => setAuthMode(authMode === "login" ? "register" : "login"));

$("togglePass").addEventListener("click", () => {
  const input = $("aPassword");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("togglePass").textContent = show ? "🙈" : "👁";
  input.focus();
});

$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = $("aUsername").value.trim();
  const password = $("aPassword").value;
  if (!username || !password) return;
  try {
    currentUser = await api("/api/auth/" + (authMode === "login" ? "login" : "register"), {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    $("aPassword").value = "";
    showApp();
    await loadTasks();
  } catch (err) {
    const el = $("authError");
    el.textContent = err.message;
    el.classList.remove("hidden");
  }
});

$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {}
  showAuth();
});

// ---------- tasks ----------
async function loadTasks() {
  tasks = await api("/api/tasks");
  render();
}

async function createTask(data) {
  const t = await api("/api/tasks", { method: "POST", body: JSON.stringify(data) });
  tasks.push(t);
  render();
}

async function updateTask(id, patch) {
  const t = await api("/api/tasks/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) });
  tasks = tasks.map((x) => (x.id === id ? t : x));
  render();
}

async function removeTask(id) {
  await api("/api/tasks/" + encodeURIComponent(id), { method: "DELETE" });
  tasks = tasks.filter((x) => x.id !== id);
  render();
}

// ---------- rendering ----------
function visibleTasks() {
  const today = todayStr();
  return tasks.filter((t) => {
    if (currentFilter === "today" && t.date !== today) return false;
    if (currentFilter === "pending" && t.done) return false;
    if (currentFilter === "done" && !t.done) return false;
    if (searchText && !t.title.toLowerCase().includes(searchText)) return false;
    return true;
  });
}

function render() {
  const list = $("taskList");
  list.innerHTML = "";

  const doneCount = tasks.filter((t) => t.done).length;
  $("counts").textContent = `${doneCount} / ${tasks.length} done`;
  const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
  $("progressFill").style.width = pct + "%";
  $("progressLabel").textContent = `${pct}% complete — ${tasks.length - doneCount} tasks to go`;

  $("importPrompt").classList.toggle("hidden", tasks.length > 0);

  const vis = visibleTasks();
  $("emptyMsg").classList.toggle("hidden", vis.length > 0 || tasks.length === 0);

  const byDate = {};
  for (const t of vis) (byDate[t.date] = byDate[t.date] || []).push(t);
  const dates = Object.keys(byDate).sort();

  for (const date of dates) {
    const dayTasks = byDate[date];
    const allForDay = tasks.filter((t) => t.date === date);
    const dayDone = allForDay.filter((t) => t.done).length;
    const dayPct = allForDay.length ? Math.round((dayDone / allForDay.length) * 100) : 0;

    const group = document.createElement("section");
    group.className = "day-group";
    const head = document.createElement("div");
    head.className = "day-head";
    head.innerHTML = `<h2>${prettyDate(date)}</h2><span class="day-progress">${dayDone}/${allForDay.length} done</span>`;
    const bar = document.createElement("div");
    bar.className = "day-bar";
    bar.innerHTML = `<div style="width:${dayPct}%"></div>`;
    group.appendChild(head);
    group.appendChild(bar);

    for (const t of dayTasks) {
      const row = document.createElement("div");
      row.className = "task" + (t.done ? " done" : "") + (t.subject === "Important" ? " important" : "");

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = t.done;
      cb.setAttribute("aria-label", "Mark done");
      cb.addEventListener("change", () => updateTask(t.id, { done: cb.checked }));

      const main = document.createElement("div");
      main.className = "task-main";
      const title = document.createElement("div");
      title.className = "task-title";
      title.textContent = t.title;
      const meta = document.createElement("div");
      meta.className = "task-meta";
      const chip = document.createElement("span");
      chip.className = "chip " + t.subject;
      chip.textContent = t.subject;
      meta.appendChild(chip);
      if (t.duration) {
        const dur = document.createElement("span");
        dur.textContent = "⏱ " + t.duration;
        meta.appendChild(dur);
      }
      main.appendChild(title);
      main.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "task-actions";
      const editBtn = document.createElement("button");
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", async () => {
        const newTitle = prompt("Task title:", t.title);
        if (newTitle === null) return;
        const newDuration = prompt("Duration (e.g. 2 hrs):", t.duration || "");
        if (newDuration === null) return;
        await updateTask(t.id, { title: newTitle.trim() || t.title, duration: newDuration });
      });
      const delBtn = document.createElement("button");
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        if (confirm("Delete this task?")) await removeTask(t.id);
      });
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);

      row.appendChild(cb);
      row.appendChild(main);
      row.appendChild(actions);
      group.appendChild(row);
    }
    list.appendChild(group);
  }
}

// ---------- events ----------
document.querySelectorAll(".filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentFilter = btn.dataset.filter;
    render();
  });
});

$("search").addEventListener("input", (e) => {
  searchText = e.target.value.trim().toLowerCase();
  render();
});

$("fDate").value = todayStr();
$("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("fTitle").value.trim();
  if (!title) return;
  await createTask({
    title,
    subject: $("fSubject").value,
    date: $("fDate").value || todayStr(),
    duration: $("fDuration").value.trim(),
  });
  $("fTitle").value = "";
  $("fDuration").value = "";
});

$("exportBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(tasks, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "lockin-tasks.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

$("clearBtn").addEventListener("click", async () => {
  if (tasks.length === 0) { alert("Your list is already empty."); return; }
  if (!confirm(`Delete ALL ${tasks.length} of your tasks? This cannot be undone.`)) return;
  if (!confirm("Are you really sure? Export first if you might want them back.")) return;
  await api("/api/tasks", { method: "DELETE" });
  tasks = [];
  render();
});

$("apiKeyBtn").addEventListener("click", () => {
  const el = $("apiKeyNote");
  if (!currentUser) return;
  el.textContent = "Your ESP32 API key (keep it private): " + currentUser.apiKey +
    " — the ticker sends it as the x-api-key header and only ever sees your tasks.";
  el.classList.toggle("hidden");
});

// ---------- import (JSON or CSV) ----------
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name) => header.indexOf(name);
  const out = [];
  for (const r of rows.slice(1)) {
    const get = (name) => (idx(name) >= 0 ? (r[idx(name)] || "").trim() : "");
    if (!get("title")) continue;
    out.push({
      title: get("title"),
      subject: get("subject") || "Other",
      date: get("date") || todayStr(),
      duration: get("duration"),
      done: ["true", "yes", "1", "done"].includes(get("done").toLowerCase()),
    });
  }
  return out;
}

async function importTasks(imported) {
  if (!Array.isArray(imported) || imported.length === 0) {
    alert("That file didn't contain any tasks.");
    return;
  }
  const replace = tasks.length === 0 || confirm(
    `Import ${imported.length} tasks?\nOK = replace all your current tasks\nCancel = add to your current tasks`
  );
  const mode = replace ? "replace" : "append";
  tasks = await api("/api/import", { method: "POST", body: JSON.stringify({ tasks: imported, mode }) });
  render();
}

async function handleImportFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const isCSV = /\.csv$/i.test(file.name) || (!/^\s*[[{]/.test(text) && text.includes(","));
    const imported = isCSV ? parseCSV(text) : JSON.parse(text);
    await importTasks(imported);
  } catch {
    alert("Import failed: use a LockIn JSON export, a JSON array of tasks, or a CSV with title,subject,date,duration columns.");
  }
}

$("importFile").addEventListener("change", async (e) => { await handleImportFile(e.target.files[0]); e.target.value = ""; });
$("importFileTop").addEventListener("change", async (e) => { await handleImportFile(e.target.files[0]); e.target.value = ""; });

// ---------- start ----------
(async function init() {
  setAuthMode("login");
  try {
    currentUser = await api("/api/auth/me");
    showApp();
    await loadTasks();
  } catch {
    showAuth();
  }
})();
