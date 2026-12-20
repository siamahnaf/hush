import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { settings } from "../config";
import { generatePassphrase } from "../crypto/words";
import { Session } from "../session";
import { EnvFile, SyncEngine } from "../sync/engine";
import { errorMessage, plural } from "../util";

export const MIN_PASSPHRASE = 12;
export const SETUP_VIEW = "hush.setup";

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
  | { type: "disconnect" }
  | { type: "learnMore" };

//Setup in the Hush sidebar. Shown while Hush isn't unlocked, and right after unlocking until the user picks files; the trees take over afterwards
export class SetupView implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private readonly subscriptions: vscode.Disposable[] = [];
  private onboarding = false;
  private started = false;
  private preparing = false;
  private summary?: { projects: number; files: number };
  private connecting?: vscode.CancellationTokenSource;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly session: Session,
    private readonly engine: SyncEngine,
  ) {
    this.subscriptions.push(
      vscode.window.registerWebviewViewProvider(SETUP_VIEW, this, { webviewOptions: { retainContextWhenHidden: true } }),
      session.onDidChange((state) => {
        this.summary = undefined;
        if (state !== "unlocked") this.setOnboarding(true);
        else if (this.onboarding && !this.preparing) void this.finishUnlock();
        void this.post();
      }),
      engine.onDidChange(() => {
        if (this.onboarding) void this.post();
      }),
    );
    this.setOnboarding(false);
  }

  dispose(): void {
    this.connecting?.cancel();
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, "media")] };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((message: Incoming) => void this.receive(message), undefined, this.subscriptions);
    view.onDidDispose(() => (this.view = undefined), undefined, this.subscriptions);
  }

  //Opens setup in the sidebar; when already unlocked it offers the file picker again
  async show(): Promise<void> {
    if (this.session.state === "unlocked" && vscode.workspace.workspaceFolders?.length) this.setOnboarding(true);
    await vscode.commands.executeCommand("workbench.view.extension.hush");
    if (this.session.state !== "unlocked" || this.onboarding) await vscode.commands.executeCommand(`${SETUP_VIEW}.focus`);
    await this.post();
  }

  private setOnboarding(value: boolean): void {
    this.onboarding = value;
    void vscode.commands.executeCommand("setContext", "hush.setupOpen", value && this.session.state === "unlocked");
    if (!value) void this.view?.webview.postMessage({ type: "reset" });
  }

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

  //Holds the files step in a loading state until the first scan after unlocking finishes, then skips it when there's nothing to choose
  private async finishUnlock(): Promise<void> {
    this.preparing = true;
    void vscode.commands.executeCommand("setContext", "hush.setupOpen", !!vscode.workspace.workspaceFolders?.length);
    void this.post();
    try {
      await this.engine.refresh();
    } finally {
      this.preparing = false;
    }
    this.setOnboarding(!!vscode.workspace.workspaceFolders?.length && this.needsChoice());
    await this.post();
  }

  private needsChoice(): boolean {
    return this.engine.files.some((file) => file.status === "missingLocal" || (file.exists && file.tracked && !file.remote));
  }

  private async post(): Promise<void> {
    const step = this.step();
    if (step === "unlock" && !this.summary) this.summary = await this.session.store.summary().catch(() => undefined);
    if (!this.view) return;
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    const label = (file: EnvFile) => (multiRoot ? `${file.folder.name}/${file.relPath}` : file.relPath);
    void this.view.webview.postMessage({
      type: "state",
      step,
      email: this.session.email,
      workspaceName: vscode.workspace.name ?? "this workspace",
      loading: this.preparing || this.engine.loading,
      autoPush: settings().autoPush,
      summary: this.summary,
      files: this.engine.files
        .filter((file) => file.exists)
        .map((file) => ({ key: file.key, path: label(file), tracked: file.tracked, backedUp: !!file.remote, gitIgnored: file.gitIgnored ?? null })),
      restorable: this.engine.files.filter((file) => file.status === "missingLocal").map(label),
    });
  }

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
          this.setOnboarding(false);
          break;
        case "forgot":
          await this.forgot();
          break;
        case "disconnect":
          await vscode.commands.executeCommand("hush.account.disconnect");
          break;
        case "learnMore":
          await vscode.commands.executeCommand("hush.learnMore");
          break;
      }
    } catch (error) {
      if (error instanceof vscode.CancellationError) return;
      void this.view?.webview.postMessage({ type: "error", message: errorMessage(error) });
    }
  }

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
    const result = await vscode.window.withProgress({ location: { viewId: SETUP_VIEW }, title: "Backing up" }, () => this.engine.pushAll());
    this.setOnboarding(false);
    const parts = [`Backed up ${plural(result.done, "file")}.`];
    if (result.conflicts) parts.push(`${plural(result.conflicts, "file")} changed here and in the cloud.`);
    if (result.failed) parts.push(`${result.failed} failed. See the Hush output for details.`);
    if (result.conflicts || result.failed) void vscode.window.showWarningMessage(parts.join(" "));
    else vscode.window.setStatusBarMessage(`$(check) ${parts.join(" ")}`, 5000);
  }

  private async restoreAll(): Promise<void> {
    const result = await vscode.window.withProgress({ location: { viewId: SETUP_VIEW }, title: "Restoring" }, () => this.engine.pullAll());
    vscode.window.setStatusBarMessage(`$(cloud-download) Restored ${plural(result.done, "file")}`, 5000);
    if (!this.engine.files.some((file) => file.exists && file.tracked && !file.remote)) this.setOnboarding(false);
    else await this.post();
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media("webview", "hush.css")}">
<title>Hush Setup</title>
</head>
<body>
<main id="app" class="setup" aria-live="polite"></main>
<script nonce="${nonce}" src="${media("webview", "setup.js")}"></script>
</body>
</html>`;
  }
}
