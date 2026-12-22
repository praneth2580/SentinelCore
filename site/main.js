// SentinelCore landing page: the clock on the camera wall, install tabs, download links, copy.
(() => {
  const REPO = "praneth2580/SentinelCore";
  const RELEASES = `https://github.com/${REPO}/releases/latest`;

  // ---- The camera wall's clock ----
  const clocks = document.querySelectorAll("[data-clock]");
  const pad = (n) => String(n).padStart(2, "0");
  const tick = () => {
    const d = new Date();
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    clocks.forEach((c) => (c.textContent = t));
  };
  tick();
  setInterval(tick, 1000);

  // ---- Which computer is this? ----
  function detectOS() {
    const ua = navigator.userAgent;
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
    if (/android|iphone|ipad|ipod/i.test(ua)) return "mobile";
    if (/win/i.test(platform) || /windows/i.test(ua)) return "windows";
    if (/mac/i.test(platform) || /mac os x/i.test(ua)) return "mac";
    if (/linux|x11/i.test(platform) || /linux/i.test(ua)) return "linux";
    return "windows";
  }
  const os = detectOS();

  // ---- Tabs ----
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  function select(tab, focus) {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab, false));
    tab.addEventListener("keydown", (e) => {
      let next = null;
      if (e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
      if (e.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
      if (e.key === "Home") next = tabs[0];
      if (e.key === "End") next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); select(next, true); }
    });
  });
  const start = tabs.find((t) => t.dataset.os === (os === "mobile" ? "windows" : os));
  if (start) select(start, false);

  // ---- The hero button names this computer ----
  const primary = document.querySelector("[data-download-primary]");
  const note = document.querySelector("[data-download-note]");
  const names = { windows: "Windows", mac: "Mac", linux: "Linux" };
  if (primary && names[os]) primary.textContent = `Download for ${names[os]}`;
  if (os === "mobile" && note) {
    note.textContent = "SentinelCore runs on a computer at home. Once it's set up, add the portal to your phone's home screen.";
  }

  // ---- Point the buttons straight at the files in the latest release ----
  const patterns = {
    "windows-x64": /windows-x64\.exe$/,
    "windows-arm64": /windows-arm64\.exe$/,
    "macos-apple-silicon": /macos-apple-silicon\.zip$/,
    "macos-intel": /macos-intel\.zip$/,
    "linux-x64": /linux-x64$/,
    "linux-arm64": /linux-arm64$/,
  };
  // Every Mac browser says "Intel Mac OS X", so Mac visitors are sent to the choice in the install section.
  const primaryAsset = { windows: "windows-x64", linux: "linux-x64" }[os];

  fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } })
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((release) => {
      const assets = release.assets || [];
      document.querySelectorAll("[data-asset]").forEach((a) => {
        const found = assets.find((x) => patterns[a.dataset.asset].test(x.name));
        if (found) a.href = found.browser_download_url;
      });
      if (note && os !== "mobile") {
        note.textContent = `Version ${String(release.tag_name).replace(/^v/, "")}. For Windows, Mac, Linux and Raspberry Pi. Needs Docker.`;
      }
      if (primary && primaryAsset) {
        const found = assets.find((x) => patterns[primaryAsset].test(x.name));
        if (found) primary.href = found.browser_download_url;
      }
    })
    .catch(() => {
      // No release yet, or GitHub's API limit: every button already points at the release page.
      document.querySelectorAll("[data-asset]").forEach((a) => (a.href = RELEASES));
    });

  // ---- Copy the server command ----
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = document.getElementById(btn.dataset.copy).textContent.trim();
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById(btn.dataset.copy));
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        btn.textContent = "Selected";
      }
      setTimeout(() => (btn.textContent = "Copy"), 2000);
    });
  });
})();
