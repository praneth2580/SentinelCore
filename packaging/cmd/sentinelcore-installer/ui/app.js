"use strict";

// SentinelCore Setup page. Talks only to the installer that served it, with the token in the address.

const token = location.hash.slice(1);
const app = document.getElementById("app");
let info = null;

async function api(path, body) {
  const res = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-Setup-Token": token, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Setup didn't answer (" + res.status + ")");
  return data;
}

setInterval(() => { api("heartbeat", {}).catch(() => {}); }, 15000);

function show(id) {
  app.replaceChildren(document.getElementById(id).content.cloneNode(true));
  app.querySelector("h1")?.focus?.();
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function bundleVersion(path) {
  const m = /^sentinelcore-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-linux-/.exec(path.split(/[\\/]/).pop());
  return m ? m[1] : "";
}

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((x) => (isNaN(x) ? x : Number(x)));
  const pb = b.split(/[.-]/).map((x) => (isNaN(x) ? x : Number(x)));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

/** Radio buttons for where to install or update from. */
function sourceOptions(container, minVersion) {
  const options = [];
  for (const path of info.bundles) {
    const v = bundleVersion(path);
    if (minVersion && (!v || compareVersions(v, minVersion) <= 0)) continue;
    options.push({ kind: "file", path, label: v ? "Offline file, version " + v : "Offline file", hint: path });
  }
  if (info.online && (!minVersion || compareVersions(info.version, minVersion) > 0)) {
    options.push({ kind: "online", label: "Download version " + info.version + " from GitHub", hint: "Needs an internet connection." });
  }
  container.replaceChildren();
  if (!options.length) {
    container.append(el("p", { class: "muted" }, minVersion
      ? "No newer version was found. Put the newer offline file (.scbundle) next to this setup program, or in Downloads, and start setup again."
      : "No offline file (.scbundle) was found next to this setup program or in Downloads, and this setup can't download. Put the file next to it and start setup again."));
    return () => null;
  }
  options.forEach((o, i) => {
    container.append(el("label", { class: "option" },
      el("input", { type: "radio", name: "source", value: String(i), checked: i === 0 }),
      el("span", {}, o.label),
      el("span", { class: "hint" }, o.hint)));
  });
  return () => {
    const picked = container.querySelector("input[name=source]:checked");
    if (!picked) return null;
    const o = options[Number(picked.value)];
    return { kind: o.kind, path: o.path };
  };
}

// ---- screens ----

async function start() {
  if (!token) {
    app.replaceChildren(el("p", { class: "error" }, "Open setup from the address the installer printed."));
    return;
  }
  try {
    info = await api("info");
  } catch (err) {
    app.replaceChildren(el("p", { class: "error" }, err.message));
    return;
  }
  document.getElementById("version").textContent = "Version " + info.version;
  if (info.operation && !info.operation.done) return progressScreen(info.operation.name);
  if (info.existing) return existingScreen();
  checksScreen();
}

async function checksScreen() {
  show("tpl-checks");
  const list = app.querySelector("#checks");
  const next = app.querySelector("#next");
  const run = async () => {
    next.disabled = true;
    list.replaceChildren(el("li", { class: "pending" }, el("span", { class: "icon" }, "…"), el("span", {}, "Checking this computer")));
    try {
      const res = await api("checks", { ports: info.default_ports });
      renderChecks(list, res.checks);
      next.disabled = !res.ok;
    } catch (err) {
      list.replaceChildren(el("li", { class: "bad" }, el("span", { class: "icon" }, "!"), el("span", {}, err.message)));
    }
  };
  app.querySelector("#recheck").addEventListener("click", run);
  next.addEventListener("click", settingsScreen);
  await run();
}

function renderChecks(list, checks) {
  list.replaceChildren(...checks.map((c) => el("li", { class: c.ok ? (c.warn ? "warn" : "ok") : "bad" },
    el("span", { class: "icon", "aria-hidden": "true" }, c.ok ? (c.warn ? "!" : "✓") : "✕"),
    el("span", {}, c.label, el("span", { class: "visually-hidden" }, c.ok ? "" : " (needs attention)")),
    c.detail ? el("span", { class: "detail" }, c.detail) : null,
    !c.ok && c.fix ? el("span", { class: "fix" }, c.fix, c.link ? el("span", {}, " ", el("a", { href: c.link, target: "_blank", rel: "noreferrer" }, "How to install it")) : null) : null)));
}

function settingsScreen() {
  show("tpl-settings");
  const form = app.querySelector("#settings");
  const error = app.querySelector("#error");
  form.username.value = "admin";
  form.web.value = info.default_ports.web;
  form.rtsp.value = info.default_ports.rtsp;
  form.webrtc.value = info.default_ports.webrtc;
  form.tz.value = Intl.DateTimeFormat().resolvedOptions().timeZone || info.host_time_zone || "UTC";
  const pickSource = sourceOptions(app.querySelector("#sources"));
  app.querySelector("#back").addEventListener("click", checksScreen);
  form.username.focus();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.textContent = "";
    form.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
    const bad = (input, message) => { input.setAttribute("aria-invalid", "true"); input.focus(); error.textContent = message; };
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(form.username.value)) return bad(form.username, "The username must be 3 to 32 letters, digits, dots, dashes or underscores.");
    if (form.password.value.length < 10) return bad(form.password, "The password must be at least 10 characters.");
    if (form.password.value !== form.password2.value) return bad(form.password2, "The passwords don't match.");
    const ports = { web: Number(form.web.value), rtsp: Number(form.rtsp.value), webrtc: Number(form.webrtc.value) };
    if (new Set(Object.values(ports)).size !== 3) return bad(form.web, "Each port must be different.");
    const source = pickSource();
    if (!source) { error.textContent = "Choose where to install from."; return; }

    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const res = await api("checks", { ports });
      const busy = res.checks.find((c) => !c.ok);
      if (busy) {
        form.querySelector("details").open = true;
        error.textContent = busy.label.replace(/ is free, for (.*)$/, " (for $1) is already in use") + ". " + (busy.fix || "");
        button.disabled = false;
        return;
      }
      await api("install", { admin_username: form.username.value, admin_password: form.password.value, ports, time_zone: form.tz.value.trim(), source });
      progressScreen("installing");
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
    }
  });
}

function existingScreen() {
  show("tpl-existing");
  const ex = info.existing;
  app.querySelector("#ex-title").textContent = "SentinelCore " + (ex.version || "") + " is installed";
  app.querySelector("#ex-lead").textContent = ex.running
    ? "It's running" + (ex.web_port ? " at http://localhost:" + ex.web_port + "." : ".")
    : "It isn't running right now. Start it to use it again; your recordings and settings are kept.";
  const actions = app.querySelector("#ex-actions");
  if (ex.running && ex.web_port) {
    actions.append(el("button", { class: "primary", onclick: () => api("open", { url: "http://localhost:" + ex.web_port }) }, "Open SentinelCore"));
  }
  actions.append(el("button", { class: ex.running ? "secondary" : "primary", onclick: () => run("restart", {}, "restarting") }, ex.running ? "Restart" : "Start SentinelCore"));
  actions.append(el("button", { class: "ghost", onclick: () => api("quit", {}).then(closed) }, "Close setup"));

  const updateBox = app.querySelector("#ex-update");
  const pick = sourceOptions(app.querySelector("#ex-sources"), ex.version);
  const hasNewer = info.bundles.some((p) => bundleVersion(p) && compareVersions(bundleVersion(p), ex.version) > 0) || (info.online && info.newer);
  updateBox.hidden = !hasNewer;
  app.querySelector("#ex-update-go").addEventListener("click", () => {
    const source = pick();
    if (source) run("update", { source }, "updating");
  });

  const removeData = app.querySelector("#remove-data");
  const uninstall = app.querySelector("#uninstall");
  let armed = false;
  removeData.addEventListener("change", () => { armed = false; uninstall.textContent = "Remove SentinelCore"; });
  uninstall.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      uninstall.textContent = removeData.checked ? "Yes, delete SentinelCore and everything it stored" : "Yes, remove SentinelCore";
      return;
    }
    run("uninstall", { remove_data: removeData.checked }, "uninstalling");
  });
}

async function run(path, body, name) {
  try {
    await api(path, body);
    progressScreen(name);
  } catch (err) {
    alertBox(err.message);
  }
}

function alertBox(message) {
  const p = el("p", { class: "error", role: "alert" }, message);
  app.prepend(p);
}

const TITLES = {
  installing: ["Installing SentinelCore", "SentinelCore is running", "Setup didn't finish"],
  updating: ["Updating SentinelCore", "SentinelCore is updated", "The update didn't finish"],
  restarting: ["Starting SentinelCore", "SentinelCore is running", "SentinelCore didn't start"],
  uninstalling: ["Removing SentinelCore", "SentinelCore was removed", "SentinelCore couldn't be removed"],
};

function progressScreen(name) {
  show("tpl-progress");
  const [busyTitle, doneTitle, failTitle] = TITLES[name] || TITLES.installing;
  const title = app.querySelector("#p-title");
  const message = app.querySelector("#p-message");
  const bar = app.querySelector("#p-bar");
  const steps = app.querySelector("#p-steps");
  const log = app.querySelector("#p-log");
  const errorBox = app.querySelector("#p-error");
  const actions = app.querySelector("#p-actions");
  title.textContent = busyTitle;
  message.textContent = "This takes a few minutes. Keep this page open.";

  const source = new EventSource("/api/events?token=" + encodeURIComponent(token));
  source.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === "progress") {
      const p = ev.data;
      if (p.message) message.textContent = p.message;
      if (p.percent > 0) { bar.hidden = false; bar.classList.remove("indeterminate"); bar.firstElementChild.style.width = p.percent + "%"; }
      else if (p.percent === -1) { bar.hidden = false; bar.classList.add("indeterminate"); }
      if (p.steps) {
        bar.hidden = true;
        steps.replaceChildren(...p.steps.map((s) => el("li", { class: s.state }, s.label)));
      }
      if (p.line) {
        log.textContent += p.line + "\n";
        log.scrollTop = log.scrollHeight;
      }
    } else if (ev.type === "done") {
      source.close();
      bar.hidden = true;
      title.textContent = doneTitle;
      finished(name, ev.url, message, actions);
    } else if (ev.type === "error") {
      source.close();
      bar.hidden = true;
      title.textContent = failTitle;
      message.textContent = "";
      errorBox.textContent = ev.message;
      app.querySelector("#p-logbox").open = true;
      actions.replaceChildren(el("button", { class: "primary", onclick: () => location.reload() }, "Start over"));
    }
  };
}

function finished(name, url, message, actions) {
  if (name === "uninstalling") {
    message.textContent = "You can close this page.";
    actions.replaceChildren(el("button", { class: "primary", onclick: () => api("quit", {}).then(closed) }, "Close setup"));
    return;
  }
  message.textContent = name === "installing" ? "Sign in with the Administrator account you just chose." : "";
  const port = url ? Number(new URL(url).port) : 0;
  const box = el("div", { class: "done-box" },
    el("div", {}, "On this computer: ", el("code", {}, url || "")),
    info.addresses.length ? el("div", { class: "muted spaced" }, "From phones and other computers on your network:") : null,
    info.addresses.length ? el("ul", {}, ...info.addresses.map((a) => el("li", {}, el("code", {}, "http://" + a + ":" + port)))) : null,
    el("p", { class: "muted small" }, "To use it away from home and install it as an app on your phone, see Access from anywhere in the README."));
  message.after(box);
  actions.replaceChildren(
    url ? el("button", { class: "primary", onclick: () => api("open", { url }) }, "Open SentinelCore") : "",
    el("button", { class: "ghost", onclick: () => api("quit", {}).then(closed) }, "Close setup"));
}

function closed() {
  app.replaceChildren(el("h1", {}, "Setup is closed"), el("p", { class: "lead" }, "You can close this tab."));
}

start();
