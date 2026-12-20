import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { LinkChoices, SyncEngine } from "../sync/engine";
import { errorMessage, plural } from "../util";

type Incoming = { type: "ready" } | { type: "confirm"; choices: LinkChoices } | { type: "cancel" };

//Confirm screen for linking a Drive project to a folder: checks the folder structure first, writes nothing until confirmed
export class LinkPanel implements vscode.Disposable {
  private static current?: LinkPanel;
  private readonly panel: vscode.WebviewPanel;
  private readonly subscriptions: vscode.Disposable[] = [];
  private disposed = false;
  private busy = false;

  static show(ctx: vscode.ExtensionContext, engine: SyncEngine, folder: vscode.WorkspaceFolder, projectId: string): void {
    LinkPanel.current?.dispose();
    LinkPanel.current = new LinkPanel(ctx, engine, folder, projectId);
  }

  private constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly engine: SyncEngine,
    private readonly folder: vscode.WorkspaceFolder,
    private readonly projectId: string,
  ) {
    const name = engine.cloud.find((project) => project.projectId === projectId)?.name ?? "project";
    this.panel = vscode.window.createWebviewPanel("hush.link", `Link ${name}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, "media")],
    });
    this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, "media", "logo.png");
    this.panel.webview.html = this.html();
    this.subscriptions.push(
      this.panel.onDidDispose(() => this.dispose()),
      this.panel.webview.onDidReceiveMessage((message: Incoming) => void this.receive(message)),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (LinkPanel.current === this) LinkPanel.current = undefined;
    this.subscriptions.forEach((subscription) => subscription.dispose());
    this.panel.dispose();
  }

  private post(message: unknown): void {
    if (!this.disposed) void this.panel.webview.postMessage(message);
  }

  private async receive(message: Incoming): Promise<void> {
    switch (message.type) {
      case "ready":
        try {
          this.post({ type: "plan", plan: await this.engine.planLink(this.folder, this.projectId) });
        } catch (error) {
          this.post({ type: "error", message: errorMessage(error), fatal: true });
        }
        break;
      case "confirm":
        await this.confirm(message.choices);
        break;
      case "cancel":
        if (!this.busy) this.dispose();
        break;
    }
  }

  private async confirm(choices: LinkChoices): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const name = this.engine.cloud.find((project) => project.projectId === this.projectId)?.name ?? "the project";
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Hush: Linking ${this.folder.name}` }, () =>
        this.engine.linkProject(this.folder, this.projectId, choices),
      );
      this.dispose();
      const parts = [`Linked ${this.folder.name} to ${name}.`];
      if (result.done) parts.push(`${plural(result.done, "file")} updated.`);
      if (result.failed || result.conflicts) {
        parts.push(`${plural(result.failed + result.conflicts, "file")} need attention.`);
        void vscode.window.showWarningMessage(parts.join(" "));
      } else {
        void vscode.window.showInformationMessage(parts.join(" "));
      }
    } catch (error) {
      this.busy = false;
      this.post({ type: "error", message: errorMessage(error) });
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const media = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, "media", ...parts)).toString();
    const nonce = randomBytes(16).toString("base64");
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media("webview", "hush.css")}">
<title>Link project</title>
</head>
<body class="panel">
<main id="app" aria-live="polite"></main>
<script nonce="${nonce}" src="${media("webview", "link.js")}"></script>
</body>
</html>`;
  }
}
