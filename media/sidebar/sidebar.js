(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const MIN = 12;
  const kept = vscode.getState() || {};

  let state = null;
  let nextId = 1;
  const pending = new Map();
  const ui = {
    tab: kept.tab || "workspace",
    route: { name: "home" },
    routeKey: "home",
    filter: "",
    open: null,
    toast: null,
    error: "",
    busy: false,
    connecting: false,
    step: "",
    pass: "",
    confirm: "",
    custom: false,
    suggested: "",
    show: false,
    saved: false,
    autoPush: true,
    selected: new Set(),
    seen: new Set(),
    details: {},
    cloudFiles: {},
    plan: null,
    choices: {},
    rename: true,
    linkBusy: false,
    linkError: "",
  };

  //Helpers
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const send = (type, data = {}) => vscode.postMessage({ type, ...data });
  const act = (name, data = {}) => send("action", { name, ...data });
  const $ = (id) => document.getElementById(id);

  function request(type, data) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      vscode.postMessage({ type, id, ...data });
    });
  }

  function relTime(iso) {
    if (!iso) return "";
    const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (seconds < 45) return "just now";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} hr ago`;
    const days = Math.round(hours / 24);
    if (days === 1) return "yesterday";
    if (days < 30) return `${days} days ago`;
    return new Date(iso).toLocaleDateString();
  }

  function size(bytes) {
    return bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`;
  }

  function hue(name) {
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `hue${h % 6}`;
  }

  function initials(name) {
    const parts = String(name)
      .replace(/\.local$/i, "")
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean);
    return ((parts[0] || "?")[0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
  }

  function split(path) {
    const index = path.lastIndexOf("/");
    return index < 0 ? { dir: "", name: path } : { dir: path.slice(0, index + 1), name: path.slice(index + 1) };
  }

  //Icons
  const svg = (paths, cls = "") => `<svg class="i ${cls}" viewBox="0 0 16 16" aria-hidden="true">${paths}</svg>`;
  const CLOUD = '<path d="M4.5 12.5H4a3 3 0 0 1-.4-6 4.5 4.5 0 0 1 8.8 1A2.5 2.5 0 0 1 12 12.5h-.5"/>';
  const I = {
    logo: '<svg class="i fill sm" viewBox="0 0 1000 1000" aria-hidden="true"><path d="M222 117H391L276 550C350 515 450 488 540 477L637 117H806L710 476C800 485 890 510 978 555C983 558 981 566 975 564C880 543 780 545 686 563L602 882H432L499 627C380 683 280 765 187 882H17Z"/></svg>',
    refresh: (cls = "") => svg('<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/>', cls),
    more: '<svg class="i fill" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>',
    back: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    chev: svg('<path d="m6 4 4 4-4 4"/>', "sm chev"),
    up: (cls = "") => svg(`${CLOUD}<path d="M8 14V8.5m-2 2 2-2 2 2"/>`, cls),
    down: (cls = "") => svg(`${CLOUD}<path d="M8 8.5V14m-2-2 2 2 2-2"/>`, cls),
    cloud: svg('<path d="M4.5 12.5H4a3 3 0 0 1-.4-6 4.5 4.5 0 0 1 8.8 1A2.5 2.5 0 0 1 12 12.5H4.5z"/>'),
    offline: svg(`${CLOUD}<path d="m2 2 12 12"/>`),
    check: svg('<circle cx="8" cy="8" r="6.5"/><path d="m5.2 8.2 1.9 1.9 3.7-3.9"/>'),
    tick: svg('<path d="m3.5 8.5 3 3 6-7"/>', "sm"),
    warn: svg('<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3M8 11.6v.1"/>'),
    error: svg('<circle cx="8" cy="8" r="6.5"/><path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4"/>'),
    file: svg('<path d="M4 1.5h5.5L12.5 4.5v10h-8.5z"/><path d="M9.5 1.5v3h3"/>', "sm"),
    folder: svg('<path d="M1.5 4.5v8h13v-6.5h-7l-1.5-1.5z"/>', "sm"),
    link: svg('<path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.1-2.1a3 3 0 0 0-4.2-4.2l-.7.7"/><path d="M9.5 6.5a3 3 0 0 0-4.2 0L3.2 8.6a3 3 0 0 0 4.2 4.2l.7-.7"/>'),
    lock: svg('<rect x="3.5" y="7" width="9" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
    unlock: svg('<rect x="3.5" y="7" width="9" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.7"/>'),
    gear: svg('<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>'),
    history: (cls = "") => svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>', cls),
    search: svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>', "sm"),
    spin: svg('<path d="M14 8a6 6 0 1 1-6-6"/>', "spin"),
    laptop: svg('<rect x="2" y="3" width="12" height="8" rx="1.2"/><path d="M1 13.5h14"/>'),
    desktop: svg('<rect x="3" y="2" width="10" height="8" rx="1"/><path d="M6 13.5h4M8 10v3.5"/>'),
    shield: svg('<path d="M8 1.8 13 3.6v4c0 3-2.2 5.3-5 6.6-2.8-1.3-5-3.6-5-6.6v-4z"/><path d="M6 8l1.5 1.5L10.2 7"/>'),
    sync: svg('<path d="M13 8a5 5 0 0 1-8.6 3.5M3 8a5 5 0 0 1 8.6-3.5M11.8 2v2.7H9.1M4.2 14v-2.7h2.7"/>'),
    eye: svg('<path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><circle cx="8" cy="8" r="1.8"/>'),
    eyeOff: svg('<path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><path d="M3 13 13 3"/>'),
    arrow: svg('<path d="M2.5 8h11m-4-4 4 4-4 4"/>'),
    info: svg('<circle cx="8" cy="8" r="6"/><path d="M8 7.3v3.5M8 5.2v.2"/>'),
  };

  const STATUS = {
    synced: { word: "Backed up", icon: () => I.check },
    pending: { word: "Waiting", icon: () => I.up() },
    uploading: { word: "Uploading", icon: () => I.spin },
    downloading: { word: "Downloading", icon: () => I.spin },
    remoteNewer: { word: "Newer in Drive", icon: () => I.down() },
    conflict: { word: "Conflict", icon: () => I.warn },
    missingLocal: { word: "In Drive", icon: () => I.down() },
    untracked: { word: "Not backed up", icon: () => I.eyeOff },
    error: { word: "Failed", icon: () => I.error },
  };

  //Data
  const allFiles = () => (state ? state.projects.flatMap((project) => project.files.map((file) => ({ ...file, folder: project.folder, projectName: project.name }))) : []);
  const findFile = (key) => allFiles().find((file) => file.key === key);
  const count = (files, ...statuses) => files.filter((file) => statuses.includes(file.status)).length;

  function navigate(route) {
    ui.route = route;
    ui.routeKey = JSON.stringify(route);
    if (route.name === "link") {
      ui.plan = null;
      ui.choices = {};
      ui.linkError = "";
      ui.linkBusy = false;
    }
    render(true);
  }

  //Shell
  function render(resetScroll) {
    if (!state) return;
    const active = document.activeElement;
    const focus = active && active.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    const scroll = resetScroll ? 0 : document.scrollingElement.scrollTop;
    app.innerHTML = state.mode === "setup" ? setupView() : homeShell();
    document.scrollingElement.scrollTop = scroll;
    if (focus && $(focus.id)) {
      const el = $(focus.id);
      el.focus();
      if (typeof focus.start === "number" && el.setSelectionRange) el.setSelectionRange(focus.start, focus.end);
    }
    updateSetupControls();
    afterRender();
  }

  function afterRender() {
    if (state.mode !== "home") return;
    if (ui.route.name === "file") ensureDetail();
    if (ui.route.name === "link") ensurePlan();
  }

  function header(back) {
    const busy = state.loading;
    return `<header class="top">
      ${back ? `<button class="ib" data-action="home" aria-label="Back">${I.back}</button>` : `<span class="logo">${I.logo}</span>`}
      <span class="title ell">${back ? esc(back) : "Hush"}</span>
      <button class="ib" data-action="refresh" aria-label="${busy ? "Checking Google Drive" : "Check Google Drive now"}" title="Check Google Drive now" ${busy ? "disabled" : ""}>${I.refresh(busy ? "spin" : "")}</button>
      <button class="ib" data-action="moreMenu" aria-label="More actions">${I.more}</button>
    </header>`;
  }

  function footer() {
    return `<footer class="foot">
      <span class="avatar" aria-hidden="true">${esc(initials(state.email || "H")[0])}</span>
      <div class="who"><span class="ell">${esc(state.email || "Google Drive")}</span><span class="small muted">Google Drive · vault unlocked</span></div>
      <button class="ib" data-action="lock" aria-label="Lock vault" title="Lock vault">${I.unlock}</button>
      <button class="ib" data-action="accountMenu" aria-label="Account and vault settings" title="Account">${I.gear}</button>
    </footer>`;
  }

  function homeShell() {
    let body;
    if (ui.route.name === "file") body = fileView();
    else if (ui.route.name === "link") body = linkView();
    else body = homeView();
    return `${body}${footer()}`;
  }

  function toastBlock() {
    if (!ui.toast) return "";
    return `<div class="banner ${ui.toast.kind === "ok" ? "ok" : "warn"}" role="status">${ui.toast.kind === "ok" ? I.check : I.warn}<span class="grow">${esc(ui.toast.text)}</span></div>`;
  }

  function offlineBlock() {
    if (!state.offline) return "";
    return `<div class="banner">${I.offline}<span class="grow">Offline. Changes upload when you reconnect.</span><button class="link" data-action="refresh">Retry</button></div>`;
  }

  //Home
  function homeView() {
    const files = allFiles();
    const firstLoad = state.loading && !state.loadedOnce;
    return `${header()}
      <div class="content">
        ${offlineBlock()}${toastBlock()}
        ${firstLoad ? `<div class="sk hero-sk"></div>` : hero(files)}
        <div class="tabs" role="tablist">
          ${tabButton("workspace", "Workspace", files.length)}
          ${tabButton("drive", "Drive", state.cloud.length)}
          ${tabButton("activity", "Activity", weekCount())}
        </div>
        ${firstLoad ? skeletonTiles() : ui.tab === "drive" ? driveTab() : ui.tab === "activity" ? activityTab() : workspaceTab()}
      </div>`;
  }

  function tabButton(id, label, n) {
    return `<button class="tab ${ui.tab === id ? "on" : ""}" role="tab" aria-selected="${ui.tab === id}" data-action="tab" data-tab="${id}">${label}<span class="count">${n}</span></button>`;
  }

  function skeletonTiles() {
    return `<div class="stack"><div class="sk line w60"></div><div class="grid2"><div class="sk tile-sk"></div><div class="sk tile-sk"></div><div class="sk tile-sk"></div><div class="sk tile-sk"></div></div></div>`;
  }

  function hero(files) {
    if (!state.hasWorkspace) {
      return `<div class="hero"><div class="hero-text"><strong>Open a folder</strong><span class="small muted">Hush backs up the .env files of the folder you open. Your other projects are in the Drive tab.</span><div><button class="btn primary" data-action="openFolder">Open folder</button></div></div></div>`;
    }
    const tracked = files.filter((file) => file.tracked || !file.exists);
    const total = tracked.length;
    const synced = count(tracked, "synced");
    const busy = count(tracked, "uploading", "downloading", "pending");
    const bad = count(tracked, "conflict", "error");
    const restore = count(tracked, "missingLocal", "remoteNewer");
    const C = 2 * Math.PI * 30;
    const seg = (n) => (total ? (n / total) * C : 0);
    let title = "Protected";
    if (!total) title = "Nothing to back up yet";
    else if (bad) title = `${plural(bad, "file")} need attention`;
    else if (busy) title = "Backing up…";
    else if (synced < total) title = "Almost there";
    const parts = [];
    if (busy) parts.push(`${busy} uploading`);
    if (restore) parts.push(`${restore} to pull`);
    if (bad) parts.push(`${bad} need attention`);
    if (!parts.length && total) parts.push("Every file is backed up");
    if (!total) parts.push("New .env files are backed up when you save them");
    const checked = state.loading ? "Checking Google Drive…" : state.lastChecked ? `Checked ${relTime(state.lastChecked)}` : "";
    const devices = state.devices || [];
    return `<div class="hero">
      <div class="ring">
        <svg viewBox="0 0 74 74" role="img" aria-label="${synced} of ${total} files backed up">
          <circle class="track" cx="37" cy="37" r="30"/>
          ${total ? `<circle class="good" cx="37" cy="37" r="30" stroke-dasharray="${seg(synced)} ${C}"/>` : ""}
          ${busy ? `<circle class="busy" cx="37" cy="37" r="30" stroke-dasharray="${seg(busy)} ${C}" stroke-dashoffset="${-seg(synced)}"/>` : ""}
          ${bad ? `<circle class="bad" cx="37" cy="37" r="30" stroke-dasharray="${seg(bad)} ${C}" stroke-dashoffset="${-seg(synced + busy)}"/>` : ""}
        </svg>
        <div class="ring-label"><b>${synced}/${total}</b><span class="small muted">files</span></div>
      </div>
      <div class="hero-text">
        <strong>${esc(title)}</strong>
        <span class="small muted">${esc(parts.join(" · "))}${checked ? `. ${esc(checked)}` : ""}</span>
        <div class="devices" title="${esc(devices.join(", "))}">
          <span class="dots">${devices
            .slice(0, 3)
            .map((device) => `<span class="dev ${hue(device)}">${esc(initials(device))}</span>`)
            .join("")}</span>
          <span class="small muted">${devices.length === 1 ? "This device" : plural(devices.length, "device")}</span>
        </div>
      </div>
    </div>`;
  }

  function workspaceTab() {
    if (!state.hasWorkspace) return `<div class="empty">${I.folder}<span>No folder is open.</span></div>`;
    return state.projects.map(projectBlock).join("") || `<div class="empty">${I.folder}<span>No folder is open.</span></div>`;
  }

  function projectBlock(project) {
    const how = {
      remote: { tag: "git", cls: "brand", text: project.identity },
      folder: { tag: "folder", cls: "", text: "Matched by folder name" },
      link: { tag: "linked", cls: "blue", text: project.driveName ? `Linked to ${project.driveName}` : "Linked to a Drive project" },
      alias: { tag: "linked", cls: "blue", text: project.driveName ? `Linked to ${project.driveName}` : "Linked to a Drive project" },
      new: { tag: "new", cls: "", text: "No backup yet" },
    }[project.matchedBy];
    const renamed = project.driveName && project.driveName !== project.name && project.matchedBy !== "link" && project.matchedBy !== "alias";
    const attention = project.files.filter((file) => file.status === "conflict" || file.status === "error");
    const ignored = project.files.filter((file) => file.exists && file.gitIgnored === false);
    return `<section class="stack">
      <div class="proj">
        <span class="tile-i ${hue(project.name)}">${esc(initials(project.name)[0])}</span>
        <div class="who"><strong class="ell">${esc(project.name)}</strong><span class="small muted ell">${esc(how.text)}${renamed ? ` · saved in Drive as ${esc(project.driveName)}` : ""}</span></div>
        <span class="tag ${how.cls}">${how.tag}</span>
        <button class="ib" data-action="projectMenu" data-folder="${esc(project.folder)}" aria-label="Project actions">${I.more}</button>
      </div>
      ${project.suggestion ? suggestionCard(project) : ""}
      ${attention.map(attentionCard).join("")}
      ${
        project.files.length
          ? `<div class="grid2">${project.files.map(fileTile).join("")}</div>`
          : `<div class="empty">${I.file}<span>${state.loading ? "Looking for .env files…" : "No .env files here yet. New ones are backed up when you save them."}</span></div>`
      }
      ${
        project.files.length
          ? `<div class="grid3">
        <button class="qa" data-action="pushAll" data-folder="${esc(project.folder)}">${I.up("up")}Push all</button>
        <button class="qa" data-action="pullAll" data-folder="${esc(project.folder)}">${I.down("down")}Pull all</button>
        <button class="qa" data-action="tab" data-tab="activity">${I.history("hist")}Activity</button>
      </div>`
          : ""
      }
      ${ignored
        .map(
          (file) =>
            `<div class="card dashed"><div class="row">${I.warn}<span class="grow small"><span class="mono">${esc(file.path)}</span> isn't in .gitignore and could be committed.</span><button class="btn tiny" data-action="gitignore" data-key="${esc(file.key)}">Fix</button></div></div>`,
        )
        .join("")}
    </section>`;
  }

  function suggestionCard(project) {
    const s = project.suggestion;
    return `<div class="card suggest">
      <div class="row">${I.link}<strong class="grow">Is this ${esc(s.name)}?</strong></div>
      <span class="small muted">This folder has no backup yet, but ${s.matched} of ${s.total} file paths match ${esc(s.name)} in your Drive. Renamed or moved the folder? Link it to keep one backup.</span>
      <div class="actions">
        <button class="btn primary" data-action="link" data-project="${esc(s.projectId)}" data-folder="${esc(project.folder)}">Review and link</button>
        <button class="btn" data-action="dismiss" data-project="${esc(s.projectId)}" data-folder="${esc(project.folder)}">Not this one</button>
      </div>
    </div>`;
  }

  function attentionCard(file) {
    if (file.status === "conflict") {
      return `<div class="card attention s-conflict">
        <div class="row">${I.warn}<span class="mono grow ell">${esc(file.path)}</span><span class="tag warn">Conflict</span></div>
        <span class="small muted">Changed here and in Drive${file.device && file.device !== state.host ? ` on ${esc(file.device)}` : ""}. Auto backup is paused for this file.</span>
        <div class="actions"><button class="btn" data-action="compare" data-key="${esc(file.key)}">Compare</button><button class="btn primary" data-action="keepLocal" data-key="${esc(file.key)}">Keep mine</button><button class="btn" data-action="useCloud" data-key="${esc(file.key)}">Use cloud</button></div>
      </div>`;
    }
    return `<div class="card attention s-error">
      <div class="row">${I.error}<span class="mono grow ell">${esc(file.path)}</span><span class="tag err">Failed</span></div>
      <span class="small muted">${esc(file.detail)}</span>
      <div class="actions"><button class="btn" data-action="push" data-key="${esc(file.key)}">Try again</button></div>
    </div>`;
  }

  function fileTile(file) {
    const meta = STATUS[file.status] || STATUS.pending;
    const { dir, name } = split(file.path);
    const when = file.status === "synced" ? relTime(file.syncedAt) : file.status === "missingLocal" ? "Not on this device" : file.label;
    return `<button class="tile s-${file.status}" data-action="file" data-key="${esc(file.key)}" title="${esc(file.path)} · ${esc(file.detail)}">
      <span class="head"><span class="badge-i">${meta.icon()}</span><span class="state">${esc(meta.word)}</span></span>
      <span class="name ell">${esc(name)}</span>
      <span class="dir ell">${dir ? esc(dir) : "root"} · ${esc(when)}</span>
    </button>`;
  }

  //Drive
  function driveTab() {
    const term = ui.filter.trim().toLowerCase();
    const list = state.cloud.filter((cloud) => !term || cloud.name.toLowerCase().includes(term) || cloud.identity.toLowerCase().includes(term));
    if (!state.cloud.length) {
      return `<div class="empty">${I.cloud}<span>${state.loading ? "Loading your Drive projects…" : "Projects you back up from other folders or computers show up here, ready to restore or link."}</span></div>`;
    }
    return `<div class="stack">
      <label class="search">${I.search}<input id="filter" placeholder="Search ${plural(state.cloud.length, "project")}" aria-label="Search projects" value="${esc(ui.filter)}"></label>
      ${list.map(cloudCard).join("") || `<div class="empty"><span>No project matches “${esc(ui.filter)}”.</span></div>`}
    </div>`;
  }

  function cloudCard(cloud) {
    const open = ui.open === cloud.projectId;
    const source = cloud.identity && !cloud.identity.startsWith("folder:") ? cloud.identity : "Folder";
    return `<div class="cloud ${open ? "open" : ""}">
      <button class="cloud-head" data-action="toggleCloud" data-project="${esc(cloud.projectId)}" aria-expanded="${open}">
        <span class="tile-i ${hue(cloud.name)}">${esc(initials(cloud.name)[0])}</span>
        <span class="who"><span class="row"><strong class="ell">${esc(cloud.name)}</strong>${cloud.duplicate ? `<span class="tag warn">same name</span>` : ""}</span><span class="small muted ell">${plural(cloud.fileCount, "file")} · ${esc(relTime(cloud.updatedAt))}</span></span>
        ${I.chev}
      </button>
      ${open ? `<div class="cloud-body"><span class="small muted ell">${esc(source)}</span>${cloudFilesBlock(cloud)}
        <div class="actions">
          ${state.hasWorkspace ? `<button class="btn primary" data-action="link" data-project="${esc(cloud.projectId)}">${I.link}Link here</button>` : ""}
          <button class="btn" data-action="cloudRestore" data-project="${esc(cloud.projectId)}">Restore to…</button>
          <button class="btn" data-action="rename" data-project="${esc(cloud.projectId)}">Rename</button>
          <button class="btn" data-action="cloudDelete" data-project="${esc(cloud.projectId)}">Delete</button>
        </div></div>` : ""}
    </div>`;
  }

  function cloudFilesBlock(cloud) {
    const entry = ui.cloudFiles[cloud.projectId];
    if (!entry || entry.sig !== cloud.updatedAt) {
      ui.cloudFiles[cloud.projectId] = { sig: cloud.updatedAt, loading: true };
      request("request", { kind: "cloudFiles", projectId: cloud.projectId }).then(
        (files) => {
          ui.cloudFiles[cloud.projectId] = { sig: cloud.updatedAt, files };
          render();
        },
        (error) => {
          ui.cloudFiles[cloud.projectId] = { sig: cloud.updatedAt, error: error.message };
          render();
        },
      );
      return `<div class="waiting">${I.spin}Decrypting file list…</div>`;
    }
    if (entry.loading) return `<div class="waiting">${I.spin}Decrypting file list…</div>`;
    if (entry.error) return `<span class="small hint bad">${esc(entry.error)}</span>`;
    return entry.files
      .map((file) => `<div class="row">${I.file}<span class="mono grow ell">${esc(file.path)}</span><span class="small muted">${esc(relTime(file.modifiedTime))}</span></div>`)
      .join("");
  }

  //Activity
  function days() {
    const result = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      result.push({ day, label: day.toLocaleDateString(undefined, { weekday: "narrow" }), n: 0 });
    }
    for (const event of state.activity) {
      if (!["push", "pull", "restore"].includes(event.kind)) continue;
      const at = new Date(event.at);
      const slot = result.find((item) => item.day.toDateString() === at.toDateString());
      if (slot) slot.n++;
    }
    return result;
  }

  function weekCount() {
    return state ? days().reduce((sum, item) => sum + item.n, 0) : 0;
  }

  function activityTab() {
    if (!state.activity.length) return `<div class="empty">${I.history()}<span>Backups, pulls and conflicts show up here.</span></div>`;
    const week = days();
    const max = Math.max(1, ...week.map((item) => item.n));
    const bars = week
      .map((item, index) => {
        const h = Math.max(2, Math.round((item.n / max) * 44));
        const x = index * 40 + 6;
        return `<rect class="${index === 6 ? "today" : ""}" x="${x}" y="${48 - h}" width="28" height="${h}" rx="3"><title>${item.n} on ${item.day.toLocaleDateString()}</title></rect><text x="${x + 14}" y="62">${esc(item.label)}</text>`;
      })
      .join("");
    return `<div class="stack">
      <div class="card chart">
        <div class="section-head"><strong class="small">Backups this week</strong><strong>${weekCount()}</strong></div>
        <svg viewBox="0 0 280 64" preserveAspectRatio="none" role="img" aria-label="Backups per day this week">${bars}</svg>
      </div>
      <div class="timeline">${state.activity
        .slice(0, 30)
        .map(
          (event) => `<div class="event k-${esc(event.kind)}"><div class="rail"><span class="dot"></span><span class="line"></span></div>
          <div class="body"><span class="small">${esc(event.text)}</span><span class="small muted">${[event.project, event.device && event.device !== state.host ? event.device : "", relTime(event.at)].filter(Boolean).map(esc).join(" · ")}</span></div></div>`,
        )
        .join("")}</div>
    </div>`;
  }

  //File detail
  function detailSig(file) {
    return [file.status, file.remoteTime, file.syncedAt].join("|");
  }

  function ensureDetail() {
    const file = findFile(ui.route.key);
    if (!file) return;
    const sig = detailSig(file);
    const entry = ui.details[file.key];
    if (entry && entry.sig === sig) return;
    if (file.status === "uploading" || file.status === "downloading") return;
    ui.details[file.key] = { sig, loading: true };
    request("request", { kind: "detail", key: file.key }).then(
      (data) => {
        ui.details[file.key] = { sig, data };
        render();
      },
      (error) => {
        ui.details[file.key] = { sig, error: error.message };
        render();
      },
    );
  }

  function fileView() {
    const file = findFile(ui.route.key);
    if (!file) {
      ui.route = { name: "home" };
      return homeView();
    }
    const entry = ui.details[file.key] || { loading: true };
    const detail = entry.data;
    const sub = [file.projectName, detail ? plural(detail.keys.length, "key") : "", detail && detail.size ? size(detail.size) : ""].filter(Boolean).join(" · ");
    return `<header class="top">
        <button class="ib" data-action="home" aria-label="Back">${I.back}</button>
        <div class="who"><span class="mono ell"><strong>${esc(file.path)}</strong></span><span class="small muted ell">${esc(sub)}</span></div>
        <button class="ib" data-action="fileMenu" data-key="${esc(file.key)}" aria-label="More file actions">${I.more}</button>
      </header>
      <div class="content">
        ${offlineBlock()}
        <div class="card">${syncMap(file, detail)}${statusBanner(file)}</div>
        <div class="section-head"><span class="cap">Keys</span>${file.exists ? `<button class="link" data-action="openEditor" data-key="${esc(file.key)}">Open editor</button>` : ""}</div>
        ${keysBlock(entry)}
        <div class="section-head"><span class="cap">Version history</span></div>
        ${historyBlock(file, entry)}
      </div>
      <div class="bottom grid3">
        <button class="btn" data-action="compare" data-key="${esc(file.key)}" ${file.hasRemote && file.exists ? "" : "disabled"}>Compare</button>
        ${file.exists ? `<button class="btn" data-action="open" data-key="${esc(file.key)}">Open</button>` : `<button class="btn" data-action="pull" data-key="${esc(file.key)}">Restore</button>`}
        ${file.tracked ? `<button class="btn" data-action="untrack" data-key="${esc(file.key)}" ${file.exists ? "" : "disabled"}>Stop</button>` : `<button class="btn" data-action="track" data-key="${esc(file.key)}">Back up</button>`}
      </div>`;
  }

  function syncMap(file, detail) {
    const localText = {
      synced: "in sync",
      pending: "edited, not uploaded",
      uploading: "uploading…",
      downloading: "downloading…",
      remoteNewer: "older copy",
      conflict: "edited here",
      missingLocal: "not on this device",
      untracked: "not backed up",
      error: "upload failed",
    }[file.status];
    const wire = {
      synced: ["s-synced", ""],
      pending: ["s-pending", "dashed"],
      uploading: ["s-pending", "dashed"],
      downloading: ["s-pending", "dashed"],
      remoteNewer: ["s-remoteNewer", "dashed"],
      conflict: ["s-conflict", "dashed"],
      missingLocal: ["s-missingLocal", "dashed"],
      untracked: ["s-untracked", "dashed"],
      error: ["s-error", "dashed"],
    }[file.status];
    const other = detail && detail.remoteDevice && detail.remoteDevice !== state.host ? detail.remoteDevice : "";
    const drive = file.hasRemote ? `v${detail ? detail.revisions.length || 1 : "…"} · ${relTime(file.remoteTime)}` : "no copy yet";
    return `<div class="sync-map">
      <div class="node"><span class="disc hue1">${I.laptop}</span><span>This device</span><span class="small muted">${esc(localText)}</span></div>
      <div class="wire ${wire[0]} ${wire[1]}"><span></span></div>
      <div class="node"><span class="disc hue0">${I.cloud}</span><span>Drive</span><span class="small muted">${esc(drive)}</span></div>
      ${other ? `<div class="wire s-synced"><span></span></div><div class="node"><span class="disc hue2">${I.desktop}</span><span class="ell">${esc(other)}</span><span class="small muted">last upload</span></div>` : ""}
    </div>`;
  }

  function statusBanner(file) {
    const k = esc(file.key);
    switch (file.status) {
      case "pending":
        return `<div class="banner warn">${I.up()}<span class="grow">Changes here aren't in Drive yet.</span><button class="btn primary tiny" data-action="push" data-key="${k}">Push</button></div>`;
      case "remoteNewer":
        return `<div class="banner">${I.down()}<span class="grow">A newer version is in Drive.</span><button class="btn primary tiny" data-action="pull" data-key="${k}">Pull</button></div>`;
      case "conflict":
        return `<div class="banner warn">${I.warn}<span class="grow">Changed here and in Drive.</span></div><div class="actions"><button class="btn" data-action="compare" data-key="${k}">Compare</button><button class="btn primary" data-action="keepLocal" data-key="${k}">Keep mine</button><button class="btn" data-action="useCloud" data-key="${k}">Use cloud</button></div>`;
      case "missingLocal":
        return `<div class="banner">${I.down()}<span class="grow">This file is only in Drive.</span><button class="btn primary tiny" data-action="pull" data-key="${k}">Restore</button></div>`;
      case "error":
        return `<div class="banner err">${I.error}<span class="grow">${esc(file.detail)}</span><button class="btn tiny" data-action="push" data-key="${k}">Retry</button></div>`;
      case "untracked":
        return `<div class="banner">${I.eyeOff}<span class="grow">Hush isn't backing up this file.</span><button class="btn primary tiny" data-action="track" data-key="${k}">Back up</button></div>`;
      case "synced":
        return `<div class="banner ok">${I.check}<span class="grow">Backed up ${esc(relTime(file.syncedAt))}.</span></div>`;
      default:
        return `<div class="banner">${I.spin}<span class="grow">${esc(file.detail)}</span></div>`;
    }
  }

  function keysBlock(entry) {
    if (entry.error) return `<div class="banner err">${I.error}<span class="grow">${esc(entry.error)}</span></div>`;
    if (!entry.data) return `<div class="keys"><div class="key"><span class="sk line w80"></span></div><div class="key"><span class="sk line w60"></span></div><div class="key"><span class="sk line w40"></span></div></div>`;
    if (!entry.data.keys.length) return `<div class="empty"><span>No KEY=value lines in this file.</span></div>`;
    const words = { changed: "changed", added: "new", removed: "removed", same: "" };
    return `<div class="keys">${entry.data.keys
      .map(
        (key) =>
          `<div class="key ks-${key.state}"><span class="pip"></span><span class="mono grow ell small">${esc(key.name)}</span><span class="mask">••••••</span><span class="what">${words[key.state]}</span></div>`,
      )
      .join("")}</div><span class="small muted">Values stay hidden. Tags compare this device with Drive.</span>`;
  }

  function historyBlock(file, entry) {
    if (!file.hasRemote) return `<div class="empty"><span>No versions in Drive yet.</span></div>`;
    if (!entry.data) return entry.error ? "" : `<div class="waiting">${I.spin}Loading versions…</div>`;
    const revisions = entry.data.revisions;
    if (!revisions.length) return `<div class="empty"><span>No versions in Drive yet.</span></div>`;
    return `<div class="timeline">${revisions
      .slice(0, 12)
      .map(
        (revision, index) => `<div class="event ${index === 0 ? "k-push" : "k-none"}"><div class="rail"><span class="dot"></span><span class="line"></span></div>
        <div class="body"><div class="row"><span class="grow small">${index === 0 ? `Current · v${revisions.length}` : `v${revisions.length - index}`}${revision.keepForever ? " · kept" : ""}</span>${
          index === 0 ? "" : `<button class="link" data-action="restoreVersion" data-key="${esc(file.key)}" data-revision="${esc(revision.id)}">Restore</button>`
        }</div><span class="small muted">${esc(new Date(revision.modifiedTime).toLocaleString())}</span></div></div>`,
      )
      .join("")}</div>`;
  }

  //Link wizard
  function linkFolder() {
    if (ui.route.folder) return ui.route.folder;
    return state.projects.length === 1 ? state.projects[0].folder : null;
  }

  function ensurePlan() {
    const folder = linkFolder();
    if (!folder || ui.plan) return;
    ui.plan = { loading: true };
    request("request", { kind: "plan", folder, projectId: ui.route.projectId }).then(
      (data) => {
        ui.plan = { data };
        ui.rename = data.folderName !== data.name;
        ui.choices = {};
        for (const file of data.files) if (file.state === "differs") ui.choices[file.path] = "local";
        render();
      },
      (error) => {
        ui.plan = { error: error.message };
        render();
      },
    );
  }

  function linkView() {
    const cloud = state.cloud.find((item) => item.projectId === ui.route.projectId);
    const top = header("Link project");
    const folder = linkFolder();
    if (!folder) {
      return `${top}<div class="content"><span class="cap">Which folder should use ${esc(cloud ? cloud.name : "these backups")}?</span>${state.projects
        .map((project) => `<button class="card cloud-head" data-action="linkFolder" data-folder="${esc(project.folder)}">${I.folder}<strong class="grow">${esc(project.name)}</strong>${I.chev}</button>`)
        .join("")}</div>`;
    }
    if (!ui.plan || ui.plan.loading) return `${top}<div class="content">${stepper(1)}<div class="waiting">${I.spin}Checking the folder structure…</div></div>`;
    if (ui.plan.error) return `${top}<div class="content">${stepper(1)}<div class="banner err">${I.error}<span class="grow">${esc(ui.plan.error)}</span></div><button class="btn" data-action="home">Back</button></div>`;
    const plan = ui.plan.data;
    const total = plan.files.length;
    const placed = plan.files.filter((file) => file.state !== "noFolder").length;
    const percent = total ? Math.round((placed / total) * 100) : 0;
    const C = 2 * Math.PI * 26;
    const same = percent >= 50;
    const pulls = linkPulls(plan);
    return `${top}
      <div class="content">
        ${stepper(2)}
        <div class="pair">
          <div class="card"><span class="tile-i ${hue(plan.name)}">${esc(initials(plan.name)[0])}</span><strong class="ell">${esc(plan.name)}</strong><span class="small muted">In Drive · ${plural(total, "file")}</span></div>
          ${I.arrow}
          <div class="card"><span class="tile-i ${hue(plan.folderName)}">${esc(initials(plan.folderName)[0])}</span><strong class="ell">${esc(plan.folderName)}</strong><span class="small muted">This folder</span></div>
        </div>
        <div class="hero">
          <div class="ring"><svg viewBox="0 0 74 74" role="img" aria-label="Structure match ${percent} percent"><circle class="track" cx="37" cy="37" r="26"/><circle class="${same ? "good" : "bad"}" cx="37" cy="37" r="26" stroke-dasharray="${(percent / 100) * C} ${C}"/></svg><div class="ring-label"><b>${percent}%</b></div></div>
          <div class="hero-text"><strong>${same ? "Looks like the same project" : "The folder layout is different"}</strong><span class="small muted">${
            plan.folders.total ? `${plan.folders.existing} of ${plural(plan.folders.total, "folder")} exist here.` : "All files sit at the top of the folder."
          } ${plan.files.filter((file) => file.state === "same").length} already identical.</span></div>
        </div>
        ${plan.ownBackups ? `<div class="banner warn">${I.warn}<span class="grow">This folder's own ${plural(plan.ownBackups, "backup")} stay in Drive as a separate project. You can delete them from the Drive tab.</span></div>` : ""}
        <div class="section-head"><span class="cap">Folder map</span><span class="small muted mono">${esc(plan.folderName)}/</span></div>
        ${treeBlock(plan)}
        ${plan.extra ? `<span class="small muted">${plural(plan.extra, "other .env file")} here will be backed up to this project too.</span>` : ""}
        <label class="card switch"><span class="who"><span class="small">Rename in Drive to <strong>${esc(plan.folderName)}</strong></span><span class="small muted">“${esc(plan.name)}” stays as an alias, so other computers still match.</span></span><input type="checkbox" id="rename" ${ui.rename ? "checked" : ""} ${plan.folderName === plan.name ? "disabled" : ""}><span class="knob"></span></label>
        ${ui.linkError ? `<div class="banner err">${I.error}<span class="grow">${esc(ui.linkError)}</span></div>` : ""}
      </div>
      <div class="bottom">
        <div class="grid2">
          <button class="btn" data-action="home" ${ui.linkBusy ? "disabled" : ""}>Cancel</button>
          <button class="btn primary" data-action="confirmLink" ${ui.linkBusy ? "disabled" : ""}>${ui.linkBusy ? `${I.spin}Linking…` : pulls ? `Link and pull ${plural(pulls, "file")}` : "Link folder"}</button>
        </div>
        <span class="small muted">Nothing on this computer changes until you confirm.</span>
      </div>`;
  }

  function stepper(active) {
    const item = (n, label) => `<li class="${n < active ? "done" : n === active ? "on" : ""}"><span class="num">${n < active ? I.tick : n}</span>${label}</li>`;
    return `<ol class="stepper" aria-label="Link steps">${item(1, "Check")}<li class="bar ${active > 1 ? "done" : ""}"></li>${item(2, "Review")}<li class="bar ${active > 2 ? "done" : ""}"></li>${item(3, "Pull")}</ol>`;
  }

  function linkPulls(plan) {
    return plan.files.filter((file) => file.state === "new" || (file.state === "noFolder" && ui.choices[file.path] === "pull") || (file.state === "differs" && ui.choices[file.path] === "cloud")).length;
  }

  function treeBlock(plan) {
    const rows = [];
    const seen = new Set();
    const tags = { new: ["New", "brand"], same: ["Same", ""], differs: ["Differs", "warn"], noFolder: ["No folder", "err"] };
    for (const file of [...plan.files].sort((a, b) => a.path.localeCompare(b.path))) {
      const parts = file.path.split("/");
      for (let depth = 0; depth < parts.length - 1; depth++) {
        const dir = parts.slice(0, depth + 1).join("/");
        if (seen.has(dir)) continue;
        seen.add(dir);
        const missing = file.state === "noFolder";
        rows.push(`<div class="tn d${Math.min(depth, 4)} ${missing ? "missing" : ""}"><div class="row">${I.folder}<span class="name">${esc(parts[depth])}/</span></div></div>`);
      }
      const depth = Math.min(parts.length - 1, 4);
      const [word, cls] = tags[file.state];
      const p = esc(file.path);
      let extra = "";
      if (file.state === "differs") {
        const choice = ui.choices[file.path] || "local";
        extra = `<div class="seg" role="radiogroup" aria-label="${p}">
          <label class="${choice === "local" ? "on" : ""}"><input type="radio" name="c-${p}" data-choice="${p}" value="local" ${choice === "local" ? "checked" : ""}>Keep mine</label>
          <label class="${choice === "cloud" ? "on" : ""}"><input type="radio" name="c-${p}" data-choice="${p}" value="cloud" ${choice === "cloud" ? "checked" : ""}>Use cloud</label>
        </div>`;
      } else if (file.state === "noFolder") {
        extra = `<label class="check small"><input type="checkbox" data-choice="${p}" value="pull" ${ui.choices[file.path] === "pull" ? "checked" : ""}>Create the folder and pull</label>`;
      }
      rows.push(
        `<div class="tn d${depth} ${file.state === "differs" ? "choice" : ""}"><div class="row">${I.file}<span class="name">${esc(parts[parts.length - 1])}</span><span class="tag ${cls}">${word}</span></div>${extra}</div>`,
      );
    }
    return `<div class="tree">${rows.join("")}</div>`;
  }

  function confirmLink() {
    const plan = ui.plan && ui.plan.data;
    if (!plan || ui.linkBusy) return;
    const pull = [];
    const keep = [];
    for (const file of plan.files) {
      const choice = ui.choices[file.path];
      if (file.state === "new" || (file.state === "noFolder" && choice === "pull") || (file.state === "differs" && choice === "cloud")) pull.push(file.path);
      if (file.state === "differs" && choice !== "cloud") keep.push(file.path);
    }
    ui.linkBusy = true;
    ui.linkError = "";
    render();
    request("link", { folder: plan.folder, projectId: plan.projectId, choices: { rename: ui.rename && plan.folderName !== plan.name, pull, keep } }).then(
      (data) => {
        ui.tab = "workspace";
        showToast("ok", data.message);
        navigate({ name: "home" });
      },
      (error) => {
        ui.linkBusy = false;
        ui.linkError = error.message;
        render();
      },
    );
  }

  //Setup
  function setupView() {
    const views = { welcome: welcomeView, connect: connectView, pass: passView, unlock: unlockView, files: filesView };
    return `<main>${(views[state.step] || welcomeView)()}</main>`;
  }

  function art() {
    return `<div class="art"><svg viewBox="0 0 200 110" aria-hidden="true">
      <path class="cloud-shape" d="M58 84h84a22 22 0 0 0 3-43.8A32 32 0 0 0 83 34a24 24 0 0 0-25 50z"/>
      <path class="lock-arc" d="M89 52v-8a11 11 0 0 1 22 0v8"/>
      <rect class="lock-body" x="82" y="52" width="36" height="28" rx="6"/>
      <circle class="hole" cx="100" cy="64" r="4"/><rect class="hole" x="98" y="65" width="4" height="8" rx="2"/>
    </svg></div>`;
  }

  function setupSteps(active) {
    const item = (n, label, sub) => `<div class="st ${n < active ? "done" : n === active ? "on" : ""}"><span class="num">${n < active ? I.tick : n}</span><span>${label}${sub ? `<small>${esc(sub)}</small>` : ""}</span></div>`;
    return `<div class="steps">${item(1, "Connect Google Drive", active > 1 ? state.email : "Your own Drive, hidden app data")}${item(2, "Create passphrase", "Encrypts every file on this computer")}${item(3, "Choose files to back up", state.hasWorkspace ? `In ${state.workspaceName}` : "")}</div>`;
  }

  const errorBox = () => `<div class="banner err" id="error" role="alert" ${ui.error ? "" : "hidden"}>${I.error}<span class="grow" id="errorText">${esc(ui.error)}</span></div>`;

  function welcomeView() {
    return `${art()}<div class="setup">
      <h1>Never lose a .env file again</h1>
      <p class="lede">Hush keeps a private backup of your .env files in your Google Drive, locked with a passphrase only you know.</p>
      <ul class="features">
        <li>${I.shield}<span><b>Locked before it leaves your computer</b><small>Nobody else can read your secrets, not Google and not us</small></span></li>
        <li>${I.cloud}<span><b>Kept in your own Google Drive</b><small>Hidden from your files. Nothing to sign up for</small></span></li>
        <li>${I.sync}<span><b>Saved automatically</b><small>Every save is backed up. Restore on any computer</small></span></li>
      </ul>
      <button class="btn primary wide" data-action="start">Get started</button>
      <button class="link" data-action="learnMore">How encryption works</button>
    </div>`;
  }

  function connectView() {
    return `${art()}<div class="setup">
      <h1>Connect Google Drive</h1>
      <p class="lede">Your browser opens Google's sign-in page. Come back here when you're done.</p>
      ${setupSteps(1)}
      <div class="banner">${I.info}<span class="grow">Hush only touches its own backups. Your other Drive files stay private.</span></div>
      ${errorBox()}
      ${
        ui.connecting
          ? `<div class="waiting">${I.spin}Waiting for Google… <button class="link" data-action="cancelConnect">Cancel</button></div>`
          : `<button class="btn primary wide" data-action="connect">Continue in browser</button>`
      }
    </div>`;
  }

  function passView() {
    const words = ui.suggested ? ui.suggested.split("-") : [];
    const chooser = ui.custom
      ? `<div class="field"><label for="pass">Passphrase</label><div class="input"><input id="pass" type="${ui.show ? "text" : "password"}" autocomplete="new-password" spellcheck="false" value="${esc(ui.pass)}"><button class="ib" data-action="toggleShow" aria-label="${ui.show ? "Hide" : "Show"} passphrase">${ui.show ? I.eyeOff : I.eye}</button></div>
          <div class="meter" id="meter"><i></i><i></i><i></i><i></i></div><div class="hint" id="hint"></div></div>
          <button class="link" data-action="useSuggested">Use a suggested passphrase</button>`
      : `<div class="field"><div class="section-head"><span class="small">Suggested passphrase</span><button class="btn tiny" data-action="generate">${I.refresh("sm")}New</button></div>
          <div class="chips" aria-label="Suggested passphrase">${words.map((word) => `<span class="chip">${esc(word)}</span>`).join("") || `<span class="small muted">Generating…</span>`}</div>
          <div class="meter"><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i></div>
          <div class="grid2"><button class="btn" data-action="copy">Copy</button><button class="btn" data-action="typeOwn">Type my own</button></div></div>`;
    return `${art()}<div class="setup">
      <h1>Create your passphrase</h1>
      <p class="lede">It's the only key to your backups. Nobody can open them without it, not even you.</p>
      ${setupSteps(2)}
      ${chooser}
      <div class="field"><label for="confirm">Type it again to confirm</label><div class="input" id="confirmBox"><input id="confirm" type="password" autocomplete="new-password" spellcheck="false" value="${esc(ui.confirm)}"></div><div class="hint" id="match"></div></div>
      <div class="banner warn">${I.warn}<span class="grow">A lost passphrase can't be recovered. Save it in a password manager.</span></div>
      <label class="check"><input type="checkbox" id="saved" ${ui.saved ? "checked" : ""}>I've saved it somewhere safe</label>
      ${errorBox()}
      <button class="btn primary wide" id="create" data-action="create"></button>
    </div>`;
  }

  function unlockView() {
    const s = state.summary;
    const found = s ? `Your Drive has ${plural(s.projects, "project")} with ${plural(s.files, "file")}.` : "Hush found your backups in this Google Drive.";
    return `${art()}<div class="setup">
      <h1>Unlock your backups</h1>
      <p class="lede">${esc(found)} Enter your passphrase to open them on this computer.</p>
      <div class="field"><label for="pass">Passphrase</label><div class="input ${ui.error ? "bad" : ""}"><input id="pass" type="${ui.show ? "text" : "password"}" autocomplete="current-password" spellcheck="false" value="${esc(ui.pass)}"><button class="ib" data-action="toggleShow" aria-label="${ui.show ? "Hide" : "Show"} passphrase">${ui.show ? I.eyeOff : I.eye}</button></div></div>
      ${errorBox()}
      <button class="btn primary wide" id="unlock" data-action="unlock"></button>
      <div class="row"><button class="link" data-action="forgot">Forgot passphrase?</button><span class="grow"></span><button class="link" data-action="disconnect">Use another account</button></div>
      <span class="small muted">Connected as ${esc(state.email || "your Google account")}</span>
    </div>`;
  }

  function filesView() {
    const files = state.setupFiles;
    const restore = state.restorable;
    if (state.loading) {
      return `${art()}<div class="setup"><h1>Looking for .env files</h1>${setupSteps(3)}<div class="waiting">${I.spin}Scanning ${esc(state.workspaceName)} and your Drive…</div></div>`;
    }
    const restoreBlock = restore.length
      ? `<div class="card"><div class="row">${I.down()}<strong class="grow">${plural(restore.length, "file")} ready to restore</strong></div>
          <span class="small muted">These are in your Drive but not on this computer.</span>
          <div class="filelist">${restore.map((path) => `<label><span class="mono ell">${esc(path)}</span></label>`).join("")}</div>
          <button class="btn ${files.length ? "" : "primary"} wide" data-action="restoreAll">Restore ${plural(restore.length, "file")}</button></div>`
      : "";
    if (!files.length) {
      return `${art()}<div class="setup">
        <h1>${restore.length ? "Welcome back" : "No .env files yet"}</h1>
        <p class="lede">${restore.length ? "Your backups for this folder are ready." : `Hush didn't find .env files in ${esc(state.workspaceName)}. New ones are backed up when you save them.`}</p>
        ${setupSteps(3)}${restoreBlock}
        <button class="btn ${restore.length ? "" : "primary"} wide" data-action="finish">${restore.length ? "Not now" : "Done"}</button>
      </div>`;
    }
    const rows = files
      .map(
        (file) =>
          `<label><input type="checkbox" data-key="${esc(file.key)}" ${ui.selected.has(file.key) ? "checked" : ""}><span class="mono grow ell">${esc(file.path)}</span>${
            file.backedUp ? `<span class="tag brand">backed up</span>` : file.gitIgnored === false ? `<span class="tag warn">not ignored</span>` : ""
          }</label>`,
      )
      .join("");
    return `${art()}<div class="setup">
      <h1>${plural(files.length, ".env file")} found</h1>
      <p class="lede">Choose what to back up from <b>${esc(state.workspaceName)}</b>.</p>
      ${setupSteps(3)}
      <div class="filelist">${rows}</div>
      <label class="check"><input type="checkbox" id="auto" ${ui.autoPush ? "checked" : ""}>Back up automatically when I save</label>
      ${restoreBlock}
      ${errorBox()}
      <button class="btn primary wide" id="backup" data-action="backup"></button>
      <button class="link" data-action="finish">Skip for now</button>
    </div>`;
  }

  function strength(value) {
    if (!value) return { score: 0, label: "" };
    let pool = 0;
    if (/[a-z]/.test(value)) pool += 26;
    if (/[A-Z]/.test(value)) pool += 26;
    if (/\d/.test(value)) pool += 10;
    if (/[^a-zA-Z0-9]/.test(value)) pool += 33;
    const words = value.trim().split(/[\s\-_.]+/).filter(Boolean).length;
    let bits = value.length * Math.log2(Math.max(pool, 2));
    if (words >= 4) bits = Math.max(bits, words * 11);
    if (/^(.)\1+$/.test(value)) bits = 4;
    const score = bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
    return { score, label: ["", "Weak", "Fair", "Good", "Strong"][score] };
  }

  const passphrase = () => (ui.custom ? ui.pass : ui.suggested);
  const canCreate = () => passphrase().length >= MIN && ui.confirm === passphrase() && ui.saved;

  //Updates button labels and hints without a re-render, so typing never loses focus
  function updateSetupControls() {
    if (!state || state.mode !== "setup") return;
    const create = $("create");
    if (create) {
      create.disabled = ui.busy || !canCreate();
      create.textContent = ui.busy ? "Setting up…" : "Continue";
      const meter = $("meter");
      if (meter) {
        const s = strength(ui.pass);
        meter.className = `meter ${s.score === 1 ? "weak" : ""}`;
        meter.querySelectorAll("i").forEach((bar, index) => bar.classList.toggle("on", index < s.score));
        $("hint").textContent = !ui.pass
          ? `At least ${MIN} characters. A few random words work well.`
          : ui.pass.length < MIN
            ? `${plural(MIN - ui.pass.length, "more character")} needed.`
            : `${s.label} · ${ui.pass.length} characters`;
      }
      const match = $("match");
      const mismatch = ui.confirm && ui.confirm !== passphrase();
      match.textContent = mismatch ? "Doesn't match yet." : ui.confirm ? "Passphrases match." : "";
      match.className = `hint ${mismatch ? "bad" : ui.confirm ? "good" : ""}`;
      $("confirmBox").classList.toggle("bad", !!mismatch && ui.confirm.length >= passphrase().length);
    }
    const unlock = $("unlock");
    if (unlock) {
      unlock.disabled = ui.busy || !ui.pass;
      unlock.textContent = ui.busy ? "Unlocking…" : "Unlock";
    }
    const backup = $("backup");
    if (backup) {
      backup.disabled = ui.busy || !ui.selected.size;
      backup.textContent = ui.busy ? "Backing up…" : `Back up ${plural(ui.selected.size, "file")}`;
    }
    const error = $("error");
    if (error) {
      error.hidden = !ui.error;
      $("errorText").textContent = ui.error;
    }
  }

  function showToast(kind, text) {
    ui.toast = { kind, text };
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      ui.toast = null;
      render();
    }, 6000);
  }

  //Events
  const handlers = {
    tab: (el) => {
      ui.tab = el.dataset.tab;
      vscode.setState({ tab: ui.tab });
      render(true);
    },
    home: () => navigate({ name: "home" }),
    file: (el) => navigate({ name: "file", key: el.dataset.key }),
    link: (el) => navigate({ name: "link", projectId: el.dataset.project, folder: el.dataset.folder }),
    linkFolder: (el) => navigate({ ...ui.route, folder: el.dataset.folder }),
    confirmLink,
    toggleCloud: (el) => {
      ui.open = ui.open === el.dataset.project ? null : el.dataset.project;
      render();
    },
    start: () => send("start"),
    connect: () => send("connect"),
    cancelConnect: () => send("cancelConnect"),
    generate: () => send("generate"),
    copy: () => send("copy", { text: ui.suggested }),
    typeOwn: () => {
      ui.custom = true;
      ui.confirm = "";
      render();
      if ($("pass")) $("pass").focus();
    },
    useSuggested: () => {
      ui.custom = false;
      ui.confirm = "";
      render();
    },
    toggleShow: () => {
      ui.show = !ui.show;
      render();
    },
    create: () => {
      if (ui.busy || !canCreate()) return;
      ui.busy = true;
      ui.error = "";
      updateSetupControls();
      send("create", { passphrase: passphrase() });
    },
    unlock: () => {
      if (ui.busy || !ui.pass) return;
      ui.busy = true;
      ui.error = "";
      updateSetupControls();
      send("unlock", { passphrase: ui.pass });
    },
    backup: () => {
      if (ui.busy || !ui.selected.size) return;
      ui.busy = true;
      updateSetupControls();
      send("backup", { keys: [...ui.selected], autoPush: ui.autoPush });
    },
    restoreAll: (el) => {
      el.disabled = true;
      send("restoreAll");
    },
    finish: () => send("finish"),
    forgot: () => send("forgot"),
  };

  const ACTIONS = new Set([
    "refresh",
    "moreMenu",
    "accountMenu",
    "lock",
    "push",
    "pull",
    "compare",
    "track",
    "untrack",
    "keepLocal",
    "useCloud",
    "gitignore",
    "openEditor",
    "open",
    "pushAll",
    "pullAll",
    "cloudRestore",
    "cloudDelete",
    "rename",
    "dismiss",
    "restoreVersion",
    "projectMenu",
    "fileMenu",
    "openFolder",
    "learnMore",
    "disconnect",
  ]);

  app.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (!el || el.disabled) return;
    const name = el.dataset.action;
    if (handlers[name]) {
      event.preventDefault();
      handlers[name](el);
      return;
    }
    if (ACTIONS.has(name)) {
      event.preventDefault();
      act(name, { key: el.dataset.key, folder: el.dataset.folder, projectId: el.dataset.project, revisionId: el.dataset.revision });
    }
  });

  app.addEventListener("input", (event) => {
    const el = event.target;
    if (el.id === "filter") {
      ui.filter = el.value;
      render();
    } else if (el.id === "pass") {
      ui.pass = el.value;
      ui.error = "";
      updateSetupControls();
    } else if (el.id === "confirm") {
      ui.confirm = el.value;
      updateSetupControls();
    }
  });

  app.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.target.tagName !== "INPUT") return;
    if (event.target.id === "pass" && state.step === "unlock") handlers.unlock();
    else if (event.target.id === "pass" && $("confirm")) $("confirm").focus();
    else if (event.target.id === "confirm") handlers.create();
  });

  app.addEventListener("change", (event) => {
    const el = event.target;
    if (el.id === "saved") ui.saved = el.checked;
    else if (el.id === "auto") ui.autoPush = el.checked;
    else if (el.id === "rename") ui.rename = el.checked;
    else if (el.dataset.key && state.mode === "setup") {
      if (el.checked) ui.selected.add(el.dataset.key);
      else ui.selected.delete(el.dataset.key);
    } else if (el.dataset.choice) {
      if (el.type === "radio") ui.choices[el.dataset.choice] = el.value;
      else ui.choices[el.dataset.choice] = el.checked ? "pull" : undefined;
      render();
      return;
    }
    updateSetupControls();
  });

  //Messages
  function onState(next) {
    const stepChanged = next.mode !== (state && state.mode) || next.step !== ui.step;
    state = next;
    if (stepChanged) {
      Object.assign(ui, { step: next.step, busy: false, error: "", pass: "", confirm: "", show: false, saved: false, custom: false });
      if (next.mode === "setup" && next.step === "pass" && !ui.suggested) send("generate");
      if (next.mode === "setup" && next.step === "files") ui.autoPush = next.autoPush;
    }
    if (next.mode === "setup" && next.step === "files") {
      for (const file of next.setupFiles) {
        if (ui.seen.has(file.key)) continue;
        ui.seen.add(file.key);
        if (file.tracked) ui.selected.add(file.key);
      }
    }
    if (ui.busy && next.mode === "home") ui.busy = false;
    render(stepChanged);
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    switch (message.type) {
      case "state":
        onState(message);
        break;
      case "response": {
        const waiter = pending.get(message.id);
        if (!waiter) break;
        pending.delete(message.id);
        if (message.ok) waiter.resolve(message.data);
        else waiter.reject(new Error(message.error));
        break;
      }
      case "connecting":
        ui.connecting = message.value;
        render();
        break;
      case "generated":
        ui.suggested = message.value;
        ui.confirm = "";
        render();
        break;
      case "error":
        ui.busy = false;
        if (state && state.mode === "setup") ui.error = message.message;
        else showToast("warn", message.message);
        render();
        break;
      case "toast":
        showToast(message.kind, message.text);
        render();
        break;
      case "invalidate":
        delete ui.details[message.key];
        render();
        break;
      case "navigate":
        if (message.route) navigate(message.route);
        break;
    }
  });

  send("ready");
})();
