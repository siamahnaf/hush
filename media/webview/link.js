(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");

  let plan = null;
  let error = "";
  let fatal = false;
  let busy = false;
  let rename = true;
  const choices = {};

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const send = (type, data = {}) => vscode.postMessage({ type, ...data });
  const svg = (paths, cls = "") => `<svg class="i sm ${cls}" viewBox="0 0 16 16" aria-hidden="true">${paths}</svg>`;
  const I = {
    check: svg('<circle cx="8" cy="8" r="6.5"/><path d="m5.2 8.2 1.9 1.9 3.7-3.9"/>'),
    warn: svg('<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3M8 11.6v.1"/>'),
    error: svg('<circle cx="8" cy="8" r="6.5"/><path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4"/>'),
    spin: svg('<path d="M14 8a6 6 0 1 1-6-6"/>', "spin"),
    file: svg('<path d="M4 1.5h5.5L12.5 4.5v10h-8.5z"/><path d="M9.5 1.5v3h3"/>'),
  };

  const pulls = () => plan.files.filter((file) => file.state === "new" || (file.state === "noFolder" && choices[file.path] === "pull") || (file.state === "differs" && choices[file.path] === "cloud"));

  function render() {
    if (fatal) {
      app.innerHTML = `<h1>Link project</h1><div class="banner err">${I.error}<span class="grow">${esc(error)}</span></div><div><button class="btn" data-action="cancel">Close</button></div>`;
      return;
    }
    if (!plan) {
      app.innerHTML = `<h1>Link project</h1><div class="waiting">${I.spin}Checking the folder structure…</div>`;
      return;
    }
    const placed = plan.files.filter((file) => file.state !== "noFolder").length;
    const fits = plan.files.length > 0 && placed / plan.files.length >= 0.5;
    const structure = plan.folders.total ? `${plan.folders.existing} of ${plural(plan.folders.total, "folder")} exist here.` : "All files are at the top of the folder.";
    const count = pulls().length;
    const rows = [...plan.files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => {
        const p = esc(file.path);
        let right;
        let tint = "";
        if (file.state === "new") right = `<span class="c-ok">Will be pulled</span>`;
        else if (file.state === "same") right = `<span class="muted">Already the same</span>`;
        else if (file.state === "differs") {
          tint = "tint-warn";
          right = `<label class="c-warn row-ctl">Differs <select data-choice="${p}" aria-label="${p}"><option value="local" ${choices[file.path] !== "cloud" ? "selected" : ""}>Keep mine</option><option value="cloud" ${choices[file.path] === "cloud" ? "selected" : ""}>Use cloud</option></select></label>`;
        } else {
          tint = "tint-err";
          right = `<label class="c-err row-ctl"><input type="checkbox" data-choice="${p}" ${choices[file.path] === "pull" ? "checked" : ""}>Create folder and pull</label>`;
        }
        return `<div class="lrow ${tint}"><span class="muted">${I.file}</span><span class="mono grow ell">${p}</span>${right}</div>`;
      })
      .join("");
    const missing = plan.files.filter((file) => file.state === "noFolder").length;
    const differs = plan.files.filter((file) => file.state === "differs").length;
    app.innerHTML = `<h1>Link ${esc(plan.name)} to this folder</h1>
      <p>Use the <strong>${esc(plan.name)}</strong> backups from Google Drive for the folder <strong>${esc(plan.folderName)}</strong>.</p>
      <div class="banner ${fits ? "ok" : "warn"}">${fits ? I.check : I.warn}<span class="grow">${fits ? "Folder structure matches." : "The folder layout is different. Check the files below before linking."} ${esc(structure)}</span></div>
      ${plan.ownBackups ? `<div class="banner warn">${I.warn}<span class="grow">This folder's own ${plural(plan.ownBackups, "backup")} stay in Drive as a separate project under Other Projects in Drive.</span></div>` : ""}
      <h2>Files <span class="muted">${plan.files.length}</span></h2>
      <div class="lrows">${rows}</div>
      ${differs ? `<p class="small">Keep mine uploads this folder's file as the newest version in Drive. Use cloud replaces the file here. Older versions stay in the history either way.</p>` : ""}
      ${missing ? `<p class="small">${missing === 1 ? "One file's folder doesn't" : `${missing} files' folders don't`} exist here. Unless you tick Create folder, ${missing === 1 ? "it stays" : "they stay"} in Drive only.</p>` : ""}
      ${plan.extra ? `<p class="small">${plural(plan.extra, "other .env file")} in this folder will be backed up to this project too.</p>` : ""}
      ${
        plan.folderName !== plan.name
          ? `<label class="check"><input type="checkbox" id="rename" ${rename ? "checked" : ""}><span>Rename the project in Drive to <strong>${esc(plan.folderName)}</strong><br><span class="small muted">The old name is kept, so other computers still find it.</span></span></label>`
          : ""
      }
      ${error ? `<div class="banner err" role="alert">${I.error}<span class="grow">${esc(error)}</span></div>` : ""}
      <div class="actions">
        <button class="btn primary" data-action="confirm" ${busy ? "disabled" : ""}>${busy ? "Linking…" : count ? `Link and pull ${plural(count, "file")}` : "Link folder"}</button>
        <button class="btn" data-action="cancel" ${busy ? "disabled" : ""}>Cancel</button>
        <span class="small muted">Nothing changes until you confirm.</span>
      </div>`;
  }

  app.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (!el || el.disabled) return;
    if (el.dataset.action === "cancel") send("cancel");
    if (el.dataset.action === "confirm" && plan && !busy) {
      const pull = pulls().map((file) => file.path);
      const keep = plan.files.filter((file) => file.state === "differs" && choices[file.path] !== "cloud").map((file) => file.path);
      busy = true;
      error = "";
      render();
      send("confirm", { choices: { rename: rename && plan.folderName !== plan.name, pull, keep } });
    }
  });

  app.addEventListener("change", (event) => {
    const el = event.target;
    if (el.id === "rename") rename = el.checked;
    else if (el.dataset.choice) choices[el.dataset.choice] = el.tagName === "SELECT" ? el.value : el.checked ? "pull" : undefined;
    render();
  });

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type === "plan") {
      plan = message.plan;
      rename = plan.folderName !== plan.name;
    } else if (message.type === "error") {
      busy = false;
      error = message.message;
      fatal = !!message.fatal;
    }
    render();
  });

  render();
  send("ready");
})();
