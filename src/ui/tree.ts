import * as vscode from "vscode";
import { DriveRevision } from "../drive/client";
import { Session } from "../session";
import { CloudFile, CloudProject, EnvFile, Project, SyncEngine } from "../sync/engine";
import { errorMessage, plural, relativeTime } from "../util";
import { shortLabel, statusIcon, statusLabel } from "./status";

export type WorkspaceNode =
  | { kind: "project"; project: Project }
  | { kind: "suggestion"; project: Project }
  | { kind: "file"; file: EnvFile }
  | { kind: "version"; file: EnvFile; revision: DriveRevision; index: number; total: number }
  | { kind: "note"; id: string; label: string; loading?: boolean };
export type CloudNode =
  | { kind: "cloudProject"; cloud: CloudProject }
  | { kind: "cloudFile"; cloud: CloudProject; file: CloudFile }
  | { kind: "cloudNote"; id: string; label: string; loading?: boolean };

//Children that come from Google Drive: the row expands at once with a loading row, then fills in
type Fetch<T> = { state: "loading" } | { state: "done"; value: T } | { state: "error"; message: string; at: number };

const RETRY_AFTER = 30_000;

function lazy<T>(cache: Map<string, Fetch<T>>, key: string, viewId: string, load: () => Promise<T>, changed: () => void): Fetch<T> {
  const entry = cache.get(key);
  if (entry && !(entry.state === "error" && Date.now() - entry.at > RETRY_AFTER)) return entry;
  const loading: Fetch<T> = { state: "loading" };
  cache.set(key, loading);
  void vscode.window.withProgress({ location: { viewId } }, async () => {
    try {
      cache.set(key, { state: "done", value: await load() });
    } catch (error) {
      cache.set(key, { state: "error", message: errorMessage(error), at: Date.now() });
    }
    changed();
  });
  return loading;
}

function noteItem(id: string, label: string, loading?: boolean): vscode.TreeItem {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.id = id;
  item.tooltip = label;
  if (loading) item.iconPath = new vscode.ThemeIcon("loading~spin");
  return item;
}

interface AccountNode {
  id: string;
  label: string;
  description?: string;
  icon: string;
  color?: string;
  command?: string;
  tooltip?: string;
}

const MATCHED_BY: Record<Project["matchedBy"], string> = {
  remote: "Matched by git remote",
  folder: "Matched by folder name",
  link: "Linked to a Drive project",
  alias: "Linked to a Drive project",
  new: "No backup in Drive yet",
};

//Workspace
class WorkspaceTree implements vscode.TreeDataProvider<WorkspaceNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly versions = new Map<string, Fetch<DriveRevision[]>>();

  constructor(
    private readonly engine: SyncEngine,
    private readonly session: Session,
  ) {}

  refresh(): void {
    this.emitter.fire();
  }

  async getChildren(node?: WorkspaceNode): Promise<WorkspaceNode[]> {
    if (this.session.state !== "unlocked") return [];
    if (!node) return this.engine.projects.filter((project) => project.files.length).map((project) => ({ kind: "project", project }));
    if (node.kind === "project") {
      const files = [...node.project.files].sort((a, b) => a.relPath.localeCompare(b.relPath)).map((file): WorkspaceNode => ({ kind: "file", file }));
      return node.project.suggestion ? [{ kind: "suggestion", project: node.project }, ...files] : files;
    }
    if (node.kind === "file") return this.versionNodes(node.file);
    return [];
  }

  //Cached per Drive revision, so tree refreshes don't refetch the history of every expanded file
  private versionNodes(file: EnvFile): WorkspaceNode[] {
    if (!file.remote) return [];
    const result = lazy(this.versions, `${file.key}@${file.remote.rev}`, "hush.workspace", () => this.engine.revisions(file.uri), () => this.refresh());
    if (result.state === "loading") return [{ kind: "note", id: `${file.key}:loading`, label: "Loading versions…", loading: true }];
    if (result.state === "error") return [{ kind: "note", id: `${file.key}:error`, label: `Couldn't load versions: ${result.message}` }];
    if (!result.value.length) return [{ kind: "note", id: `${file.key}:none`, label: "No versions yet" }];
    return result.value.map((revision, index) => ({ kind: "version", file, revision, index, total: result.value.length }));
  }

  getTreeItem(node: WorkspaceNode): vscode.TreeItem {
    switch (node.kind) {
      case "project":
        return this.projectItem(node.project);
      case "suggestion":
        return this.suggestionItem(node.project);
      case "file":
        return this.fileItem(node.file);
      case "version":
        return this.versionItem(node);
      case "note":
        return noteItem(`note:${node.id}`, node.label, node.loading);
    }
  }

  private projectItem(project: Project): vscode.TreeItem {
    const synced = project.files.filter((file) => file.status === "synced").length;
    const item = new vscode.TreeItem(project.name, vscode.TreeItemCollapsibleState.Expanded);
    item.id = `project:${project.folder.uri.toString()}`;
    item.description = project.matchedBy === "new" ? "no backup yet" : `${synced} of ${project.files.length} backed up`;
    item.iconPath = new vscode.ThemeIcon(project.linked ? "link" : "root-folder");
    item.contextValue = ["project", project.linked ? "linked" : "", project.folderId ? "backedUp" : ""].filter(Boolean).join(".");
    const lines = [`**${project.name}**`, project.linked && project.driveName ? `Linked to ${project.driveName} in Drive` : MATCHED_BY[project.matchedBy]];
    if (project.matchedBy === "remote") lines.push(project.identity);
    if (!project.linked && project.driveName && project.driveName !== project.name) lines.push(`Saved in Drive as ${project.driveName}`);
    item.tooltip = new vscode.MarkdownString(lines.join("\n\n"));
    return item;
  }

  private suggestionItem(project: Project): vscode.TreeItem {
    const suggestion = project.suggestion!;
    const item = new vscode.TreeItem(`Looks like ${suggestion.name} in Drive`, vscode.TreeItemCollapsibleState.None);
    item.id = `suggestion:${project.folder.uri.toString()}:${suggestion.projectId}`;
    item.description = `${suggestion.matched} of ${plural(suggestion.total, "path")} match`;
    item.iconPath = new vscode.ThemeIcon("lightbulb", new vscode.ThemeColor("hush.brandForeground"));
    item.contextValue = "suggestion";
    item.tooltip = `This folder has no backup yet but looks like ${suggestion.name} in your Drive. Renamed or moved it? Link it to keep one backup.`;
    item.command = { command: "hush.suggestion.link", title: "Review and link", arguments: [{ kind: "suggestion", project }] };
    return item;
  }

  private fileItem(file: EnvFile): vscode.TreeItem {
    const item = new vscode.TreeItem(file.relPath, file.remote ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = `file:${file.key}`;
    item.description = shortLabel(file);
    item.iconPath = statusIcon(file.status);
    item.contextValue = `file.${file.status}`;
    item.tooltip = new vscode.MarkdownString(
      [
        `**${file.relPath}**`,
        statusLabel(file),
        file.remote?.modifiedTime ? `Drive copy updated ${relativeTime(file.remote.modifiedTime)}${file.remoteDevice ? ` from ${file.remoteDevice}` : ""}` : "",
        file.remote ? "Expand to see version history." : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
    if (file.exists) item.command = { command: "vscode.open", title: "Open", arguments: [file.uri] };
    return item;
  }

  private versionItem(node: Extract<WorkspaceNode, { kind: "version" }>): vscode.TreeItem {
    const current = node.index === 0;
    const when = new Date(node.revision.modifiedTime).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const item = new vscode.TreeItem(current ? "Current version" : when, vscode.TreeItemCollapsibleState.None);
    item.id = `version:${node.file.key}:${node.revision.id}`;
    item.description = [current ? relativeTime(node.revision.modifiedTime) : `v${node.total - node.index}`, node.revision.keepForever ? "kept" : ""].filter(Boolean).join(" · ");
    item.iconPath = new vscode.ThemeIcon(current ? "cloud" : "history", current ? new vscode.ThemeColor("hush.brandForeground") : undefined);
    item.contextValue = current ? "version.current" : "version";
    item.tooltip = new vscode.MarkdownString(
      [
        `**${current ? "Current version in Drive" : `Version ${node.total - node.index}`}**`,
        new Date(node.revision.modifiedTime).toLocaleString(),
        node.file.exists ? "Click to compare with the file on this device." : "Click to open this version.",
        current ? "" : "Use Restore to bring this version back. The current one stays in the history.",
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
    if (node.file.exists) item.command = { command: "hush.version.compare", title: "Compare with this device", arguments: [node] };
    return item;
  }
}

//Cloud
class CloudTree implements vscode.TreeDataProvider<CloudNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly files = new Map<string, Fetch<CloudFile[]>>();

  constructor(
    private readonly engine: SyncEngine,
    private readonly session: Session,
  ) {}

  refresh(): void {
    this.emitter.fire();
  }

  async getChildren(node?: CloudNode): Promise<CloudNode[]> {
    if (this.session.state !== "unlocked") return [];
    if (!node) return this.engine.cloud.map((cloud) => ({ kind: "cloudProject", cloud }));
    if (node.kind === "cloudProject") {
      const { cloud } = node;
      const result = lazy(this.files, `${cloud.projectId}@${cloud.updatedAt ?? ""}@${cloud.fileCount}`, "hush.cloud", () => this.engine.cloudFiles(cloud), () => this.refresh());
      if (result.state === "loading") return [{ kind: "cloudNote", id: `${cloud.projectId}:loading`, label: "Decrypting file list…", loading: true }];
      if (result.state === "error") return [{ kind: "cloudNote", id: `${cloud.projectId}:error`, label: `Couldn't load files: ${result.message}` }];
      return result.value.map((file) => ({ kind: "cloudFile", cloud, file }));
    }
    return [];
  }

  getTreeItem(node: CloudNode): vscode.TreeItem {
    if (node.kind === "cloudNote") return noteItem(`cloudNote:${node.id}`, node.label, node.loading);
    if (node.kind === "cloudProject") {
      const { cloud } = node;
      const git = !!cloud.identity && !cloud.identity.startsWith("folder:");
      const item = new vscode.TreeItem(cloud.name, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `cloud:${cloud.projectId}`;
      item.description = [plural(cloud.fileCount, "file"), cloud.duplicate ? (git ? cloud.identity : "folder") : ""].filter(Boolean).join(" · ");
      item.iconPath = cloud.duplicate ? new vscode.ThemeIcon("folder", new vscode.ThemeColor("list.warningForeground")) : new vscode.ThemeIcon("folder");
      item.contextValue = "cloudProject";
      item.tooltip = new vscode.MarkdownString(
        [
          `**${cloud.name}**`,
          git ? cloud.identity : "Matched by folder name",
          cloud.updatedAt ? `Updated ${relativeTime(cloud.updatedAt)}` : "",
          cloud.duplicate ? "Another project in Drive has the same name." : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
      return item;
    }
    const item = new vscode.TreeItem(node.file.path, vscode.TreeItemCollapsibleState.None);
    item.id = `cloud:${node.cloud.projectId}:${node.file.remote.fileId}`;
    item.iconPath = new vscode.ThemeIcon("file");
    item.description = relativeTime(node.file.remote.modifiedTime);
    item.contextValue = "cloudFile";
    item.tooltip = new vscode.MarkdownString(
      [`**${node.file.path}**`, `In ${node.cloud.name}`, `Updated ${relativeTime(node.file.remote.modifiedTime)}${node.file.device ? ` from ${node.file.device}` : ""}`].join("\n\n"),
    );
    return item;
  }
}

//Account
class AccountTree implements vscode.TreeDataProvider<AccountNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.emitter.fire();
  }

  getChildren(): AccountNode[] {
    const { state, email } = this.session;
    if (state !== "unlocked") return [];
    return [
      { id: "drive", label: "Google Drive", description: email ?? "Connected", icon: "cloud", color: "hush.brandForeground", tooltip: "Backups are stored in hidden app data in your Google Drive. They count toward your storage but never appear in your files." },
      { id: "vault", label: "Vault unlocked", description: "Lock now", icon: "unlock", command: "hush.vault.lock", tooltip: "Removes the vault key from this computer. You'll need your passphrase to unlock again." },
      { id: "passphrase", label: "Change passphrase", icon: "key", command: "hush.vault.changePassphrase", tooltip: "Change the passphrase that unlocks your vault. Your other computers keep working." },
      { id: "rotate", label: "Rotate vault key", icon: "refresh", command: "hush.vault.rotateKey", tooltip: "Re-encrypt every backup with a new key. Use it if a computer with Hush was lost or stolen." },
      { id: "disconnect", label: "Disconnect Google Drive", icon: "debug-disconnect", command: "hush.account.disconnect", tooltip: "Stop backing up on this computer. Your backups stay in Google Drive." },
    ];
  }

  getTreeItem(node: AccountNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
    item.id = `account:${node.id}`;
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.iconPath = new vscode.ThemeIcon(node.icon, node.color ? new vscode.ThemeColor(node.color) : undefined);
    if (node.command) item.command = { command: node.command, title: node.label };
    return item;
  }
}

export function registerTrees(engine: SyncEngine, session: Session): vscode.Disposable[] {
  const workspace = new WorkspaceTree(engine, session);
  const cloud = new CloudTree(engine, session);
  const account = new AccountTree(session);
  const workspaceView = vscode.window.createTreeView("hush.workspace", { treeDataProvider: workspace, canSelectMany: true });
  const cloudView = vscode.window.createTreeView("hush.cloud", { treeDataProvider: cloud });
  const accountView = vscode.window.createTreeView("hush.account", { treeDataProvider: account });

  //Native progress bar on both views while Hush checks Google Drive
  let stopProgress: (() => void) | undefined;
  const trackProgress = () => {
    if (engine.loading && !stopProgress) {
      const done = new Promise<void>((resolve) => (stopProgress = resolve));
      for (const viewId of ["hush.workspace", "hush.cloud"]) void vscode.window.withProgress({ location: { viewId } }, () => done);
    } else if (!engine.loading && stopProgress) {
      stopProgress();
      stopProgress = undefined;
    }
  };

  let lastCloud = engine.cloud;
  let lastState = session.state;
  const update = () => {
    trackProgress();
    workspace.refresh();
    account.refresh();
    if (engine.cloud !== lastCloud || session.state !== lastState) {
      lastCloud = engine.cloud;
      lastState = session.state;
      cloud.refresh();
    }
    const firstLoad = engine.loading && !engine.loadedOnce;
    workspaceView.message = engine.offline ? "Offline. Changes upload when you reconnect." : firstLoad ? "Loading your backups…" : undefined;
    cloudView.message = firstLoad ? "Loading projects in Drive…" : undefined;
    const attention = engine.files.filter((file) => file.status === "conflict" || file.status === "error").length;
    workspaceView.badge = attention ? { value: attention, tooltip: `${plural(attention, "file")} need attention` } : undefined;
  };

  return [workspaceView, cloudView, accountView, engine.onDidChange(update), session.onDidChange(update), { dispose: () => stopProgress?.() }];
}
