import { randomBytes } from "node:crypto";
import * as os from "node:os";
import * as vscode from "vscode";
import { settings } from "../config";
import { generatePassphrase } from "../crypto/words";
import { Session } from "../session";
import { EnvFile, LinkChoices, SyncEngine } from "../sync/engine";
import { errorMessage, plural } from "../util";
import { showFileMenu } from "./actions";
import { shortLabel, statusLabel } from "./status";

export const MIN_PASSPHRASE = 12;
export const SIDEBAR_VIEW = "hush.sidebar";

type Step = "welcome" | "connect" | "pass" | "unlock" | "files";

type Incoming =
  | { type: "ready" }
  | { type: "start" }
  | { type: "connect" }
  | { type: "cancelConnect" }
  | { type: "generate" }
  | { type: "create"; passphrase: string }
  | { type: "unlock"; passphrase: string }
  | { type: "backup"; keys: string[]; autoPush: boolean }
  | { type: "restoreAll" }
  | { type: "finish" }
  | { type: "forgot" }
  | { type: "copy"; text: string }
  | { type: "action"; name: string; key?: string; folder?: string; projectId?: string; revisionId?: string }
  | { type: "request"; id: number; kind: "detail" | "plan" | "cloudFiles"; key?: string; folder?: string; projectId?: string }
  | { type: "link"; id: number; folder: string; projectId: string; choices: LinkChoices };

//The whole Hush sidebar: onboarding while Hush isn't unlocked, then the home, file detail and link screens
export class Sidebar implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private readonly subscriptions: vscode.Disposable[] = [];
  private onboarding = false;
  private started = false;
  private preparing = false;
  private summary?: { projects: number; files: number };
  private connecting?: vscode.CancellationTokenSource;
  private refreshProgress?: () => void;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly session: Session,
    private readonly engine: SyncEngine,
  ) {
    this.subscriptions.push(
      vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW, this, { webviewOptions: { retainContextWhenHidden: true } }),
      session.onDidChange((state) => {
        this.summary = undefined;
        if (state !== "unlocked") this.onboarding = true;
        else if (this.onboarding && !this.preparing) void this.finishUnlock();
        void this.post();
      }),
      engine.onDidChange(() => {
        this.trackRefresh();
        void this.post();
      }),
    );
  }

  dispose(): void {
    this.connecting?.cancel();
    this.refreshProgress?.();
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, "media")] };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((message: Incoming) => void this.receive(message), undefined, this.subscriptions);
    view.onDidDispose(() => (this.view = undefined), undefined, this.subscriptions);
  }

  async show(route?: { name: "link"; projectId: string }): Promise<void> {
    await vscode.commands.executeCommand(`${SIDEBAR_VIEW}.focus`);
    await this.post();
    if (route) void this.view?.webview.postMessage({ type: "navigate", route });
  }

  //Native progress bar along the top of the view while the engine refreshes
  private trackRefresh(): void {
    if (this.engine.loading && !this.refreshProgress) {
      void vscode.window.withProgress({ location: { viewId: SIDEBAR_VIEW } }, () => new Promise<void>((resolve) => (this.refreshProgress = resolve)));
    } else if (!this.engine.loading && this.refreshProgress) {
      this.refreshProgress();
      this.refreshProgress = undefined;
    }
  }

  //Onboarding
  private step(): Step {
    switch (this.session.state) {
      case "disconnected":
        return this.started ? "connect" : "welcome";
      case "noVault":
        return "pass";
      case "locked":
        return "unlock";
      case "unlocked":
        return "files";
    }
  }

  private inSetup(): boolean {
    return this.session.state !== "unlocked" || (this.onboarding && !!vscode.workspace.workspaceFolders?.length);
  }

  //Holds the files step in a loading state until the first scan after unlocking finishes, then skips it if there's nothing to choose
  private async finishUnlock(): Promise<void> {
    this.preparing = true;
    void this.post();
    try {
      await this.engine.refresh();
    } finally {
      this.preparing = false;
    }
    if (!this.needsChoice()) this.onboarding = false;
    await this.post();
  }

  private needsChoice(): boolean {
    return this.engine.files.some((file) => file.status === "missingLocal" || (file.exists && file.tracked && !file.remote));
  }

  //State
  private async post(): Promise<void> {
    const setup = this.inSetup();
    const step = this.step();
    if (setup && step === "unlock" && !this.summary) {
      this.summary = await this.session.store.summary().catch(() => undefined);
    }
    const attention = this.engine.files.filter((file) => file.status === "conflict" || file.status === "error").length;
    if (this.view) this.view.badge = attention ? { value: attention, tooltip: `${plural(attention, "file")} need attention` } : undefined;
    if (!this.view) return;
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    const label = (file: EnvFile) => (multiRoot ? `${file.folder.name}/${file.relPath}` : file.relPath);
    const devices = new Set([os.hostname(), ...this.engine.files.flatMap((file) => (file.remoteDevice ? [file.remoteDevice] : []))]);
    void this.view.webview.postMessage({
      type: "state",
      mode: setup ? "setup" : "home",
      step,
      email: this.session.email,
      host: os.hostname(),
      workspaceName: vscode.workspace.name ?? "this workspace",
      hasWorkspace: !!vscode.workspace.workspaceFolders?.length,
      loading: this.preparing || this.engine.loading,
      loadedOnce: this.engine.loadedOnce,
      offline: this.engine.offline,
      lastChecked: this.engine.lastChecked,
      autoPush: settings().autoPush,
      summary: this.summary,
      setupFiles: this.engine.files
        .filter((file) => file.exists)
        .map((file) => ({ key: file.key, path: label(file), tracked: file.tracked, backedUp: !!file.remote, gitIgnored: file.gitIgnored ?? null })),
      restorable: this.engine.files.filter((file) => file.status === "missingLocal").map(label),
      projects: this.engine.projects.map((project) => ({
        folder: project.folder.uri.toString(),
        name: project.name,
        driveName: project.driveName,
        identity: project.identity,
        projectId: project.projectId,
        matchedBy: project.matchedBy,
        hasBackup: !!project.folderId,
        suggestion: project.suggestion,
        files: [...project.files]
          .sort((a, b) => a.relPath.localeCompare(b.relPath))
          .map((file) => ({
            key: file.key,
            path: file.relPath,
            status: file.status,
            label: shortLabel(file),
            detail: statusLabel(file),
            tracked: file.tracked,
            exists: file.exists,
            gitIgnored: file.gitIgnored ?? null,
            hasRemote: !!file.remote,
            remoteTime: file.remote?.modifiedTime,
            syncedAt: file.syncedAt,
            device: file.remoteDevice,
          })),
      })),
      cloud: this.engine.cloud.map((cloud) => ({
        projectId: cloud.projectId,
        name: cloud.name,
        identity: cloud.identity,
        fileCount: cloud.fileCount,
        updatedAt: cloud.updatedAt,
        duplicate: cloud.duplicate,
      })),
      activity: this.engine.activity.slice(0, 60),
      devices: [...devices],
    });
  }

  //Messages
  private async receive(message: Incoming): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
          await this.post();
          break;
        case "start":
          this.started = true;
          await this.post();
          break;
        case "connect":
          await this.connect();
          break;
        case "cancelConnect":
          this.connecting?.cancel();
          break;
        case "generate":
          void this.view?.webview.postMessage({ type: "generated", value: generatePassphrase(6) });
          break;
        case "create":
          if (message.passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
          await this.session.create(message.passphrase);
          break;
        case "unlock":
          await this.session.unlock(message.passphrase);
          break;
        case "backup":
          await this.backup(message.keys, message.autoPush);
          break;
        case "restoreAll":
          await this.restoreAll();
          break;
        case "finish":
          this.onboarding = false;
          await this.post();
          break;
        case "forgot":
          await this.forgot();
          break;
        case "copy":
          await vscode.env.clipboard.writeText(message.text);
          vscode.window.setStatusBarMessage("$(check) Passphrase copied. Save it in your password manager.", 4000);
          break;
        case "action":
          await this.action(message);
          break;
        case "request":
          await this.respond(message.id, () => this.request(message));
          break;
        case "link":
          await this.respond(message.id, () => this.link(message.folder, message.projectId, message.choices));
          break;
      }
    } catch (error) {
      if (error instanceof vscode.CancellationError) return;
      void this.view?.webview.postMessage({ type: "error", message: errorMessage(error) });
    }
  }

  private async respond(id: number, run: () => Promise<unknown>): Promise<void> {
    try {
      void this.view?.webview.postMessage({ type: "response", id, ok: true, data: await run() });
    } catch (error) {
      void this.view?.webview.postMessage({ type: "response", id, ok: false, error: errorMessage(error) });
    }
  }

  private request(message: Extract<Incoming, { type: "request" }>): Promise<unknown> {
    switch (message.kind) {
      case "detail":
        return this.engine.fileDetail(vscode.Uri.parse(message.key ?? ""));
      case "plan":
        return this.engine.planLink(this.folder(message.folder), message.projectId ?? "");
      case "cloudFiles": {
        const cloud = this.engine.cloud.find((project) => project.projectId === message.projectId);
        if (!cloud) throw new Error("That project is no longer in Google Drive. Refresh and try again.");
        return this.engine.cloudFiles(cloud).then((files) => files.map((file) => ({ path: file.path, modifiedTime: file.remote.modifiedTime, device: file.device })));
      }
    }
  }

  private async link(folderKey: string, projectId: string, choices: LinkChoices): Promise<unknown> {
    const folder = this.folder(folderKey);
    const name = this.engine.cloud.find((project) => project.projectId === projectId)?.name ?? "the project";
    const result = await vscode.window.withProgress({ location: { viewId: SIDEBAR_VIEW }, title: "Linking" }, () => this.engine.linkProject(folder, projectId, choices));
    const parts = [`Linked ${folder.name} to ${name}.`];
    if (result.done) parts.push(`${plural(result.done, "file")} updated.`);
    if (result.failed || result.conflicts) parts.push(`${plural(result.failed + result.conflicts, "file")} need attention.`);
    vscode.window.setStatusBarMessage(`$(link) ${parts.join(" ")}`, 5000);
    return { message: parts.join(" ") };
  }

  private async action(message: Extract<Incoming, { type: "action" }>): Promise<void> {
    const uri = message.key ? vscode.Uri.parse(message.key) : undefined;
    const run = (command: string, arg?: unknown) => vscode.commands.executeCommand(command, arg);
    const project = () => (message.folder ? { project: { folder: this.folder(message.folder) } } : undefined);
    const cloud = () => ({ cloud: this.engine.cloud.find((item) => item.projectId === message.projectId) });
    const fileCommands: Record<string, string> = {
      push: "hush.file.push",
      pull: "hush.file.pull",
      compare: "hush.file.compare",
      track: "hush.file.track",
      untrack: "hush.file.untrack",
      deleteBackup: "hush.file.deleteBackup",
      keepLocal: "hush.conflict.keepLocal",
      useCloud: "hush.conflict.useCloud",
      gitignore: "hush.gitignore.add",
      openEditor: "hush.openEditor",
      open: "vscode.open",
    };
    if (fileCommands[message.name]) {
      await run(fileCommands[message.name], uri);
      return;
    }
    switch (message.name) {
      case "refresh":
        return void (await run("hush.refresh"));
      case "pushAll":
        return void (await run("hush.project.pushAll", project()));
      case "pullAll":
        return void (await run("hush.project.pullAll", project()));
      case "unlink":
        return void (await run("hush.project.unlink", project()));
      case "cloudRestore":
        return void (await run("hush.cloud.restore", cloud()));
      case "cloudDelete":
        return void (await run("hush.cloud.delete", cloud()));
      case "dismiss":
        return this.engine.dismissSuggestion(this.folder(message.folder), message.projectId ?? "");
      case "rename":
        return this.rename(message.projectId ?? "");
      case "restoreVersion":
        return this.restoreVersion(uri, message.revisionId ?? "");
      case "lock":
        return void (await run("hush.vault.lock"));
      case "disconnect":
        return void (await run("hush.account.disconnect"));
      case "openFolder":
        return void (await run("workbench.action.files.openFolder"));
      case "learnMore":
        return void (await run("hush.learnMore"));
      case "fileMenu":
        return showFileMenu(this.engine, this.session, uri);
      case "projectMenu":
        return this.projectMenu(message.folder);
      case "accountMenu":
        return this.accountMenu();
      case "moreMenu":
        return this.moreMenu();
    }
  }

  private async rename(projectId: string): Promise<void> {
    const current =
      this.engine.cloud.find((project) => project.projectId === projectId)?.name ??
      this.engine.projects.find((project) => project.projectId === projectId)?.driveName ??
      this.engine.projects.find((project) => project.projectId === projectId)?.name;
    const name = await vscode.window.showInputBox({
      title: "Rename project in Google Drive",
      prompt: "Other computers see this name too. Matching still works after a rename.",
      value: current,
      validateInput: (value) => (value.trim() ? undefined : "Enter a name."),
    });
    if (!name?.trim() || name.trim() === current) return;
    await this.guard(() => this.engine.renameProject(projectId, name.trim()));
  }

  private async restoreVersion(uri: vscode.Uri | undefined, revisionId: string): Promise<void> {
    const file = this.engine.fileFor(uri);
    if (!uri || !file) return;
    const confirm = await vscode.window.showWarningMessage(
      `Restore this version of ${file.relPath}?`,
      { modal: true, detail: "The file on this computer is replaced, and the restored version is backed up as the newest version." },
      "Restore",
    );
    if (!confirm) return;
    await this.guard(async () => {
      if (await this.engine.restoreVersion(uri, revisionId)) vscode.window.setStatusBarMessage(`$(check) Restored ${file.relPath}`, 4000);
    });
    void this.view?.webview.postMessage({ type: "invalidate", key: file.key });
  }

  private async projectMenu(folderKey: string | undefined): Promise<void> {
    const folder = this.folder(folderKey);
    const project = this.engine.projectFor(folder);
    if (!project) return;
    type Item = vscode.QuickPickItem & { run?: () => Thenable<unknown> | Promise<unknown> };
    const arg = { project: { folder } };
    const items: Item[] = [
      { label: "$(cloud-upload) Push all", run: () => vscode.commands.executeCommand("hush.project.pushAll", arg) },
      { label: "$(cloud-download) Pull all", run: () => vscode.commands.executeCommand("hush.project.pullAll", arg) },
    ];
    if (project.folderId) items.push({ label: "$(edit) Rename in Google Drive…", description: project.driveName, run: () => this.rename(project.projectId) });
    if (project.linked) items.push({ label: "$(debug-disconnect) Unlink from Drive project…", run: () => vscode.commands.executeCommand("hush.project.unlink", arg) });
    const pick = await vscode.window.showQuickPick(items, { title: project.name, placeHolder: project.linked ? `Linked to ${project.driveName ?? "a Drive project"}` : undefined });
    await pick?.run?.();
  }

  private async accountMenu(): Promise<void> {
    type Item = vscode.QuickPickItem & { command?: string };
    const items: Item[] = [
      { label: "$(key) Change passphrase", command: "hush.vault.changePassphrase" },
      { label: "$(refresh) Rotate vault key…", description: "Re-encrypt every backup", command: "hush.vault.rotateKey" },
      { label: "$(gear) Settings", command: "hush.openSettings" },
      { label: "", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(debug-disconnect) Disconnect Google Drive", command: "hush.account.disconnect" },
      { label: "$(trash) Delete vault…", description: "Removes every backup", command: "hush.account.resetVault" },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: this.session.email ?? "Hush account" });
    if (pick?.command) await vscode.commands.executeCommand(pick.command);
  }

  private async moreMenu(): Promise<void> {
    type Item = vscode.QuickPickItem & { command?: string };
    const items: Item[] = [
      { label: "$(cloud-upload) Push all", command: "hush.project.pushAll" },
      { label: "$(cloud-download) Pull all", command: "hush.project.pullAll" },
      { label: "$(refresh) Check Google Drive now", command: "hush.refresh" },
      { label: "", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(gear) Settings", command: "hush.openSettings" },
      { label: "$(question) How encryption works", command: "hush.learnMore" },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: "Hush" });
    if (pick?.command) await vscode.commands.executeCommand(pick.command);
  }

  private async guard(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      void vscode.window.showErrorMessage(errorMessage(error));
    }
  }

  private folder(key: string | undefined): vscode.WorkspaceFolder {
    const folder = vscode.workspace.workspaceFolders?.find((item) => item.uri.toString() === key);
    if (!folder) throw new Error("That folder is no longer open in this window.");
    return folder;
  }

  //Setup actions
  private async connect(): Promise<void> {
    this.connecting?.cancel();
    const source = new vscode.CancellationTokenSource();
    this.connecting = source;
    void this.view?.webview.postMessage({ type: "connecting", value: true });
    try {
      await this.session.connect(source.token);
    } finally {
      if (this.connecting === source) this.connecting = undefined;
      source.dispose();
      void this.view?.webview.postMessage({ type: "connecting", value: false });
    }
  }

  private async backup(keys: string[], autoPush: boolean): Promise<void> {
    const selected = new Set(keys);
    await this.engine.setTracked(this.engine.files.filter((file) => file.exists).map((file): [vscode.Uri, boolean] => [file.uri, selected.has(file.key)]));
    await vscode.workspace.getConfiguration("hush").update("autoPush", autoPush, vscode.ConfigurationTarget.Global);
    const result = await vscode.window.withProgress({ location: { viewId: SIDEBAR_VIEW }, title: "Backing up" }, () => this.engine.pushAll());
    this.onboarding = false;
    await this.post();
    const parts = [`Backed up ${plural(result.done, "file")}.`];
    if (result.conflicts) parts.push(`${plural(result.conflicts, "file")} changed here and in the cloud.`);
    if (result.failed) parts.push(`${result.failed} failed.`);
    void this.view?.webview.postMessage({ type: "toast", kind: result.conflicts || result.failed ? "warn" : "ok", text: parts.join(" ") });
  }

  private async restoreAll(): Promise<void> {
    const result = await vscode.window.withProgress({ location: { viewId: SIDEBAR_VIEW }, title: "Restoring" }, () => this.engine.pullAll());
    if (!this.engine.files.some((file) => file.exists && file.tracked && !file.remote)) this.onboarding = false;
    await this.post();
    void this.view?.webview.postMessage({ type: "toast", kind: result.failed ? "warn" : "ok", text: `Restored ${plural(result.done, "file")}.` });
  }

  private async forgot(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      "Hush can't recover a lost passphrase.",
      {
        modal: true,
        detail: "Your backups can only be opened with the passphrase that created them. You can delete the vault and start over, but your current backups will be lost.",
      },
      "Delete vault and start over",
    );
    if (choice) await vscode.commands.executeCommand("hush.account.resetVault");
  }

  private html(webview: vscode.Webview): string {
    const media = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, "media", ...parts)).toString();
    const nonce = randomBytes(16).toString("base64");
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media("sidebar", "sidebar.css")}">
<title>Hush</title>
</head>
<body>
<div id="app" aria-live="polite"></div>
<script nonce="${nonce}" src="${media("sidebar", "sidebar.js")}"></script>
</body>
</html>`;
  }
}
