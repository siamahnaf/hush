(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const MIN = 12;

  let state = null;
  const ui = { step: "", error: "", busy: false, connecting: false, pass: "", confirm: "", show: false, saved: false, autoPush: true, selected: new Set(), seen: new Set() };

  //Helpers
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const send = (type, data = {}) => vscode.postMessage({ type, ...data });
  const $ = (id) => document.getElementById(id);
  const svg = (paths, cls = "") => `<svg class="i sm ${cls}" viewBox="0 0 16 16" aria-hidden="true">${paths}</svg>`;
  const I = {
    error: svg('<circle cx="8" cy="8" r="6.5"/><path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4"/>'),
    spin: svg('<path d="M14 8a6 6 0 1 1-6-6"/>', "spin"),
    eye: svg('<path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><circle cx="8" cy="8" r="1.8"/>'),
  };

  //Views
  function steps(active) {
    const names = ["Connect", "Passphrase", "Files"];
    return `<div class="steps">${names
      .map((name, index) => (index + 1 === active ? `<b>${index + 1} ${name}</b>` : `<span>${index + 1} ${name}${index + 1 < active ? " ✓" : ""}</span>`))
      .join("<span>·</span>")}</div>`;
  }

  const errorBox = () => `<div class="banner err" id="error" role="alert" ${ui.error ? "" : "hidden"}>${I.error}<span class="grow" id="errorText">${esc(ui.error)}</span></div>`;

  const passField = (autocomplete, bad) =>
    `<div class="input ${bad ? "bad" : ""}"><input id="pass" class="${ui.show ? "mono" : ""}" type="${ui.show ? "text" : "password"}" autocomplete="${autocomplete}" spellcheck="false" value="${esc(ui.pass)}"><button class="ib" data-action="toggleShow" aria-label="${ui.show ? "Hide" : "Show"} passphrase" title="${ui.show ? "Hide" : "Show"}">${I.eye}</button></div>`;

  const views = {
    welcome: () => `<h2>Back up your .env files</h2>
      <p>Hush encrypts your .env files on this computer with a passphrase only you know, then keeps them in hidden app data in your own Google Drive.</p>
      <button class="btn primary wide" data-action="start">Connect Google Drive</button>
      <div><button class="link" data-action="learnMore">How encryption works</button></div>`,

    connect: () => `${steps(1)}<h2>Connect Google Drive</h2>
      <p>Your browser opens Google's sign-in page. Hush only touches its own hidden backups, never your other files.</p>
      ${errorBox()}
      ${
        ui.connecting
          ? `<div class="waiting">${I.spin}Waiting for Google… <button class="link" data-action="cancelConnect">Cancel</button></div>`
          : `<button class="btn primary wide" data-action="connect">Continue in browser</button>`
      }`,

    pass: () => `${steps(2)}<h2>Create your passphrase</h2>
      <p>It's the only key to your backups. Nobody can recover it, not even you.</p>
      <div class="field">
        <div class="field-head"><label for="pass">Passphrase</label><button class="link small" data-action="generate">Suggest one</button></div>
        ${passField("new-password", false)}
        <span class="hint" id="hint"></span>
      </div>
      <div class="field">
        <label for="confirm">Type it again</label>
        <div class="input" id="confirmBox"><input id="confirm" type="password" autocomplete="new-password" spellcheck="false" value="${esc(ui.confirm)}"></div>
        <span class="hint" id="match"></span>
      </div>
      <label class="check"><input type="checkbox" id="saved" ${ui.saved ? "checked" : ""}>I saved it in a password manager</label>
      ${errorBox()}
      <button class="btn primary wide" id="create" data-action="create"></button>`,

    unlock: () => {
      const s = state.summary;
      const found = s ? `Your Drive has ${plural(s.projects, "project")} with ${plural(s.files, "file")}.` : "Hush found backups in this Google Drive.";
      return `<h2>Unlock your backups</h2>
        <p>${esc(found)} Enter your passphrase to unlock them on this computer.</p>
        <div class="field">
          <label for="pass">Passphrase</label>
          ${passField("current-password", !!ui.error)}
          <span class="hint bad" role="alert">${esc(ui.error)}</span>
        </div>
        <button class="btn primary wide" id="unlock" data-action="unlock"></button>
        <div class="steps"><button class="link" data-action="forgot">Forgot passphrase?</button><span class="grow"></span><button class="link" data-action="disconnect">Use another account</button></div>
        ${state.email ? `<p class="small">Connected as ${esc(state.email)}</p>` : ""}`;
    },

    files: () => {
      if (state.loading) return `${steps(3)}<h2>Looking for .env files</h2><div class="waiting">${I.spin}Scanning ${esc(state.workspaceName)} and your Drive…</div>`;
      const files = state.files;
      const restore = state.restorable;
      const restoreNote = restore.length
        ? `<p>${plural(restore.length, "file")} ${restore.length === 1 ? "is" : "are"} in your Drive but not on this computer.</p><button class="btn ${files.length ? "" : "primary"} wide" data-action="restoreAll">Restore ${plural(restore.length, "file")}</button>`
        : "";
      if (!files.length) {
        return `${steps(3)}<h2>${restore.length ? "Welcome back" : "No .env files yet"}</h2>
          <p>${restore.length ? "Your backups for this folder are ready." : `Hush didn't find .env files in ${esc(state.workspaceName)}. New ones are backed up when you save them.`}</p>
          ${restoreNote}
          <button class="btn ${restore.length ? "" : "primary"} wide" data-action="finish">${restore.length ? "Not now" : "Done"}</button>`;
      }
      const rows = files
        .map(
          (file) =>
            `<label class="check"><input type="checkbox" data-key="${esc(file.key)}" ${ui.selected.has(file.key) ? "checked" : ""}><span class="mono grow ell">${esc(file.path)}</span>${
              file.backedUp ? `<span class="small c-ok">backed up</span>` : file.gitIgnored === false ? `<span class="small c-warn">not in .gitignore</span>` : ""
            }</label>`,
        )
        .join("");
      return `${steps(3)}<h2>Choose files to back up</h2>
        <p>${plural(files.length, ".env file")} found in <strong>${esc(state.workspaceName)}</strong>.</p>
        <div class="checklist">${rows}</div>
        ${restoreNote}
        <label class="check"><input type="checkbox" id="auto" ${ui.autoPush ? "checked" : ""}>Back up automatically when I save</label>
        ${errorBox()}
        <button class="btn primary wide" id="backup" data-action="backup"></button>
        <button class="btn wide" data-action="finish">Skip</button>`;
    },
  };

  function render() {
    if (!state) return;
    const active = document.activeElement;
    const focus = active && active.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    app.innerHTML = (views[state.step] || views.welcome)();
    if (focus && $(focus.id)) {
      const el = $(focus.id);
      el.focus();
      if (typeof focus.start === "number" && el.setSelectionRange) el.setSelectionRange(focus.start, focus.end);
    }
    update();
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

  const canCreate = () => ui.pass.length >= MIN && ui.confirm === ui.pass && ui.saved;

  //Labels and hints that change while typing, updated in place so the field keeps focus
  function update() {
    const create = $("create");
    if (create) {
      create.disabled = ui.busy || !canCreate();
      create.textContent = ui.busy ? "Creating…" : "Create passphrase";
      const s = strength(ui.pass);
      const hint = $("hint");
      hint.textContent = !ui.pass
        ? `At least ${MIN} characters. A few random words work well.`
        : ui.pass.length < MIN
          ? `${plural(MIN - ui.pass.length, "more character")} needed.`
          : `${s.label} · ${ui.pass.length} characters`;
      hint.className = `hint ${ui.pass.length >= MIN && s.score >= 3 ? "good" : ""}`;
      const match = $("match");
      const mismatch = !!ui.confirm && ui.confirm !== ui.pass;
      match.textContent = mismatch ? "Doesn't match yet." : ui.confirm ? "Matches." : "";
      match.className = `hint ${mismatch ? "bad" : ui.confirm ? "good" : ""}`;
      $("confirmBox").classList.toggle("bad", mismatch && ui.confirm.length >= ui.pass.length);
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

  //Events
  const handlers = {
    start: () => send("start"),
    connect: () => send("connect"),
    cancelConnect: () => send("cancelConnect"),
    generate: () => send("generate"),
    learnMore: () => send("learnMore"),
    forgot: () => send("forgot"),
    disconnect: () => send("disconnect"),
    finish: () => send("finish"),
    toggleShow: () => {
      ui.show = !ui.show;
      render();
    },
    create: () => {
      if (ui.busy || !canCreate()) return;
      ui.busy = true;
      ui.error = "";
      update();
      send("create", { passphrase: ui.pass });
    },
    unlock: () => {
      if (ui.busy || !ui.pass) return;
      ui.busy = true;
      ui.error = "";
      render();
      send("unlock", { passphrase: ui.pass });
    },
    backup: () => {
      if (ui.busy || !ui.selected.size) return;
      ui.busy = true;
      update();
      send("backup", { keys: [...ui.selected], autoPush: ui.autoPush });
    },
    restoreAll: (el) => {
      el.disabled = true;
      el.textContent = "Restoring…";
      send("restoreAll");
    },
  };

  app.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (!el || el.disabled || !handlers[el.dataset.action]) return;
    event.preventDefault();
    handlers[el.dataset.action](el);
  });

  app.addEventListener("input", (event) => {
    const el = event.target;
    if (el.id === "pass") {
      ui.pass = el.value;
      if (state.step === "unlock" && ui.error) {
        ui.error = "";
        render();
      }
      update();
    } else if (el.id === "confirm") {
      ui.confirm = el.value;
      update();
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
    else if (el.dataset.key) {
      if (el.checked) ui.selected.add(el.dataset.key);
      else ui.selected.delete(el.dataset.key);
    }
    update();
  });

  //Messages
  window.addEventListener("message", (event) => {
    const message = event.data;
    switch (message.type) {
      case "state": {
        const changed = message.step !== ui.step;
        state = message;
        if (changed) {
          Object.assign(ui, { step: message.step, busy: false, error: "", pass: "", confirm: "", show: false, saved: false });
          if (message.step === "files") ui.autoPush = message.autoPush;
        }
        if (message.step === "files") {
          for (const file of message.files) {
            if (ui.seen.has(file.key)) continue;
            ui.seen.add(file.key);
            if (file.tracked) ui.selected.add(file.key);
          }
        }
        render();
        break;
      }
      case "connecting":
        ui.connecting = message.value;
        render();
        break;
      case "generated":
        ui.pass = message.value;
        ui.confirm = "";
        ui.show = true;
        render();
        break;
      case "error":
        ui.busy = false;
        ui.error = message.message;
        render();
        break;
      case "reset":
        Object.assign(ui, { busy: false, error: "" });
        render();
        break;
    }
  });

  send("ready");
})();
