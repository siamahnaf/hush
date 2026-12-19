import * as os from "node:os";
import * as vscode from "vscode";
import { settings } from "../config";
import { STATE_ACTIVITY, STATE_DISMISSED, STATE_LINKS, STATE_PROJECT_LINKS, STATE_RECORDS, STATE_UNTRACKED } from "../constants";
import { FileHeader, fileAad, infoAad, openFile, openJson, sealFile, sealJson } from "../crypto/envelope";
import { candidateKeys, deriveId, sha256Hex, VaultKeys } from "../crypto/vault";
import { DriveRevision } from "../drive/client";
import { AuthError, NetworkError } from "../drive/oauth";
import { RemoteFile, RemoteProject } from "../drive/store";
import { Session } from "../session";
import { errorMessage, isDirectory, isDirty, isSafeRelativePath, joinRelative, plural, readLocal, relativePath, writeLocal } from "../util";
import { addToGitignore, discover, isGitIgnored } from "./discovery";
import { detectIdentity } from "./identity";
import { diffKeys, envKeys, isLikelySameProject, KeyDiff, parentDirs, pathScore, similarNames } from "./match";

export type FileStatus =
  | "synced"
  | "pending"
  | "uploading"
  | "downloading"
  | "remoteNewer"
  | "conflict"
  | "missingLocal"
  | "untracked"
  | "error";

export interface EnvFile {
  key: string;
  uri: vscode.Uri;
  folder: vscode.WorkspaceFolder;
  relPath: string;
  projectId: string;
  fileId: string;
  exists: boolean;
  tracked: boolean;
  status: FileStatus;
  localHash?: string;
  remote?: RemoteFile;
  syncedAt?: string;
  error?: string;
  gitIgnored?: boolean | null;
  remoteDevice?: string;
}

//How a workspace folder found its backup project
export type MatchKind = "remote" | "folder" | "link" | "alias" | "new";

export interface Suggestion {
  projectId: string;
  name: string;
  matched: number;
  total: number;
}

export interface Project {
  folder: vscode.WorkspaceFolder;
  identity: string;
  projectId: string;
  name: string;
  driveName?: string;
  matchedBy: MatchKind;
  folderId?: string;
  infoChecked?: boolean;
  linked: boolean;
  suggestion?: Suggestion;
  files: EnvFile[];
}

export interface CloudProject extends RemoteProject {
  name: string;
  identity: string;
  aliases: string[];
  fileCount: number;
  updatedAt?: string;
  duplicate: boolean;
}

export interface CloudFile {
  path: string;
  remote: RemoteFile;
  hash?: string;
  device?: string;
}

export interface Activity {
  at: string;
  kind: "push" | "pull" | "conflict" | "link" | "rename" | "restore" | "delete";
  text: string;
  project: string;
  device?: string;
}

export interface FileDetail {
  keys: KeyDiff[];
  size: number;
  remoteDevice?: string;
  remoteSavedAt?: string;
  revisions: { id: string; modifiedTime: string; keepForever: boolean }[];
}

export type LinkFileState = "new" | "same" | "differs" | "noFolder";

export interface LinkPlan {
  projectId: string;
  name: string;
  folder: string;
  folderName: string;
  files: { path: string; state: LinkFileState }[];
  folders: { total: number; existing: number };
  extra: number;
  ownBackups: number;
}

export interface LinkChoices {
  rename: boolean;
  pull: string[];
  keep: string[];
}

export interface BatchResult {
  total: number;
  done: number;
  conflicts: number;
  failed: number;
}

interface SyncRecord {
  localHash: string;
  rev: string;
  driveId: string;
  syncedAt: string;
}

//Encrypted project.hush. aliases are older identities (renamed folders, linked folders, changed remotes)
interface ProjectInfo {
  v: 1;
  name: string;
  identity: string;
  aliases?: string[];
}

interface RemoteIndex {
  projects: RemoteProject[];
  infos: Map<string, ProjectInfo | null>;
  folders: Map<string, string>;
}

interface RemoteMeta {
  path: string;
  device: string;
  hash: string;
}

type Progress = (done: number, total: number) => void;

const PUSH_DELAY = 1500;
const REFRESH_DELAY = 800;
const RETRY_DELAYS = [5, 15, 60, 300];
const LINK_ID = "id:";
const MAX_ACTIVITY = 200;
const MAX_SUGGEST_FILES = 60;

export class SyncEngine implements vscode.Disposable {
  projects: Project[] = [];
  cloud: CloudProject[] = [];
  private byUri = new Map<string, EnvFile>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly retries = new Map<string, number>();
  private readonly busy = new Map<string, "uploading" | "downloading">();
  private readonly errors = new Map<string, string>();
  private readonly headerCache = new Map<string, RemoteMeta | null>();
  private readonly infoCache = new Map<string, ProjectInfo | null>();
  private readonly checkedRevs = new Set<string>();
  private readonly notifiedConflicts = new Set<string>();
  private readonly notifiedRemote = new Set<string>();
  private refreshing?: Promise<void>;
  private refreshAgain = false;
  private refreshTimer?: NodeJS.Timeout;
  loadedOnce = false;
  offline = false;
  lastChecked?: string;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly session: Session,
    private readonly log: vscode.LogOutputChannel,
  ) {}

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    clearTimeout(this.refreshTimer);
    this.emitter.dispose();
  }

  private get store() {
    return this.session.store;
  }

  get files(): EnvFile[] {
    return this.projects.flatMap((project) => project.files);
  }

  fileFor(uri: vscode.Uri | undefined): EnvFile | undefined {
    return uri ? this.byUri.get(uri.toString()) : undefined;
  }

  touch(): void {
    this.fire();
  }

  get loading(): boolean {
    return !!this.refreshing;
  }

  get activity(): Activity[] {
    return this.ctx.globalState.get<Activity[]>(STATE_ACTIVITY, []);
  }

  //Refresh
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        await this.doRefresh();
      } while (this.refreshAgain);
    })().finally(() => {
      this.refreshing = undefined;
      this.fire();
    });
    this.fire();
    return this.refreshing;
  }

  scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh(), REFRESH_DELAY);
  }

  async checkRemote(): Promise<void> {
    if (this.session.state !== "unlocked") return;
    await this.session.verify();
    this.infoCache.clear();
    await this.refresh();
    await this.handleRemoteChanges();
  }

  private async doRefresh(): Promise<void> {
    const keys = this.session.keys;
    if (this.session.state !== "unlocked" || !keys) {
      this.projects = [];
      this.cloud = [];
      this.byUri.clear();
      this.loadedOnce = false;
      this.fire();
      return;
    }
    const config = settings();
    const untracked = new Set(this.ctx.workspaceState.get<string[]>(STATE_UNTRACKED, []));
    const remote = await this.loadRemote(keys);
    const projects: Project[] = [];

    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const identity = await detectIdentity(folder);
      const { projectId, matchedBy } = await this.resolve(folder, identity, keys, remote);
      const project: Project = {
        folder,
        identity,
        projectId,
        name: folder.name,
        driveName: remote?.infos.get(projectId)?.name,
        matchedBy,
        linked: matchedBy === "link" || matchedBy === "alias",
        files: [],
      };
      for (const uri of await discover(folder, config.include, config.exclude)) {
        const key = uri.toString();
        const previous = this.byUri.get(key);
        const relPath = relativePath(folder, uri);
        const content = await readLocal(uri);
        project.files.push({
          key,
          uri,
          folder,
          relPath,
          projectId,
          fileId: deriveId(keys.idKey, "file", `${projectId}/${relPath}`),
          exists: true,
          tracked: !untracked.has(key),
          status: "pending",
          localHash: content ? sha256Hex(content) : undefined,
          remote: previous && previous.projectId === projectId ? previous.remote : undefined,
          gitIgnored: previous?.gitIgnored,
        });
      }
      try {
        project.folderId = remote ? remote.folders.get(projectId) : await this.store.findProjectFolder(projectId);
        if (project.folderId) await this.attachRemote(project, keys);
        else for (const file of project.files) file.remote = undefined;
      } catch (error) {
        if (!this.handleAccessError(error)) this.log.warn(`Couldn't read ${folder.name} from Google Drive: ${errorMessage(error)}`);
      }
      projects.push(project);
    }

    this.projects = projects;
    this.byUri = new Map(projects.flatMap((project) => project.files.map((file) => [file.key, file] as const)));
    this.fire();
    void this.checkGitignore();
    if (remote) {
      try {
        await this.loadCloud(remote, new Set(projects.map((project) => project.projectId)));
        this.lastChecked = new Date().toISOString();
        this.loadedOnce = true;
        this.fire();
        await this.findSuggestions(keys);
      } catch (error) {
        if (!this.handleAccessError(error)) this.log.warn(`Couldn't list other projects: ${errorMessage(error)}`);
      }
    }
    this.loadedOnce = true;
    this.fire();
  }

  private async loadRemote(keys: VaultKeys): Promise<RemoteIndex | undefined> {
    try {
      const projects = await this.store.listProjects();
      const infos = new Map<string, ProjectInfo | null>();
      for (const project of projects) infos.set(project.projectId, await this.projectInfo(project, keys));
      this.offline = false;
      return { projects, infos, folders: new Map(projects.map((project) => [project.projectId, project.folderId])) };
    } catch (error) {
      if (!this.handleAccessError(error)) {
        this.offline = error instanceof NetworkError;
        this.log.warn(`Couldn't list projects in Google Drive: ${errorMessage(error)}`);
      }
      return undefined;
    }
  }

  //Saved link, then the identity's own project, then a project that lists the identity as an alias
  private async resolve(folder: vscode.WorkspaceFolder, identity: string, keys: VaultKeys, remote?: RemoteIndex): Promise<{ projectId: string; matchedBy: MatchKind }> {
    const key = folder.uri.toString();
    const linked = this.ctx.globalState.get<Record<string, string>>(STATE_PROJECT_LINKS, {})[key];
    if (linked) {
      if (!remote || remote.folders.has(linked)) return { projectId: linked, matchedBy: "link" };
      await this.saveProjectLink(key, undefined);
    }
    const legacy = this.ctx.workspaceState.get<Record<string, string>>(STATE_LINKS, {})[key];
    if (legacy) {
      return { projectId: legacy.startsWith(LINK_ID) ? legacy.slice(LINK_ID.length) : deriveId(keys.idKey, "project", legacy), matchedBy: "link" };
    }
    const derived = deriveId(keys.idKey, "project", identity);
    if (!remote || remote.folders.has(derived)) return { projectId: derived, matchedBy: identity.startsWith("folder:") ? "folder" : "remote" };
    for (const [projectId, info] of remote.infos) {
      if (!info || (info.identity !== identity && !info.aliases?.includes(identity))) continue;
      await this.saveProjectLink(key, projectId);
      return { projectId, matchedBy: "alias" };
    }
    return { projectId: derived, matchedBy: "new" };
  }

  private async saveProjectLink(folderKey: string, projectId: string | undefined): Promise<void> {
    const links = { ...this.ctx.globalState.get<Record<string, string>>(STATE_PROJECT_LINKS, {}) };
    if (projectId) links[folderKey] = projectId;
    else delete links[folderKey];
    await this.ctx.globalState.update(STATE_PROJECT_LINKS, links);
  }

  private async dropLegacyLink(folder: vscode.WorkspaceFolder): Promise<void> {
    const links = { ...this.ctx.workspaceState.get<Record<string, string>>(STATE_LINKS, {}) };
    if (!(folder.uri.toString() in links)) return;
    delete links[folder.uri.toString()];
    await this.ctx.workspaceState.update(STATE_LINKS, links);
  }

  private async attachRemote(project: Project, keys: VaultKeys): Promise<void> {
    const remote = await this.store.listFiles(project.folderId!);
    const byFileId = new Map(remote.map((file) => [file.fileId, file]));
    for (const file of project.files) {
      file.remote = byFileId.get(file.fileId);
      byFileId.delete(file.fileId);
    }
    for (const file of byFileId.values()) {
      const relPath = await this.remotePath(project.projectId, file, keys);
      if (!relPath) continue;
      const uri = joinRelative(project.folder.uri, relPath);
      if (await readLocal(uri)) continue;
      project.files.push({
        key: uri.toString(),
        uri,
        folder: project.folder,
        relPath,
        projectId: project.projectId,
        fileId: file.fileId,
        exists: false,
        tracked: true,
        status: "missingLocal",
        remote: file,
      });
    }
    await this.adoptMatchingCopies(project, keys);
  }

  //Same plaintext on both sides counts as synced (new device, key rotation)
  private async adoptMatchingCopies(project: Project, keys: VaultKeys): Promise<void> {
    const records = this.records();
    for (const file of project.files) {
      const remote = file.remote;
      if (!file.exists || !remote || !file.localHash) continue;
      const record = records[file.key];
      if (record && record.driveId === remote.driveId && record.rev === remote.rev) continue;
      const checkKey = `${file.key}@${remote.rev}@${file.localHash}`;
      if (this.checkedRevs.has(checkKey)) continue;
      this.checkedRevs.add(checkKey);
      try {
        const { header, content } = await this.openRemote(file.projectId, file.fileId, remote.driveId, keys);
        this.remember(remote, header, sha256Hex(content));
        if (sha256Hex(content) === file.localHash) await this.markSynced(file, file.localHash, remote);
      } catch (error) {
        this.log.warn(`Couldn't compare ${file.relPath} with the cloud copy: ${errorMessage(error)}`);
      }
    }
  }

  private async remotePath(projectId: string, remote: RemoteFile, keys: VaultKeys): Promise<string | undefined> {
    return (await this.remoteMeta(projectId, remote, keys))?.path;
  }

  private async remoteMeta(projectId: string, remote: RemoteFile, keys: VaultKeys): Promise<RemoteMeta | undefined> {
    const cached = this.headerCache.get(revKey(remote));
    if (cached !== undefined) return cached ?? undefined;
    try {
      const { header, content } = await this.openRemote(projectId, remote.fileId, remote.driveId, keys);
      return this.remember(remote, header, sha256Hex(content));
    } catch (error) {
      this.log.warn(`Couldn't read a backup in Google Drive: ${errorMessage(error)}`);
      return undefined;
    }
  }

  private remember(remote: RemoteFile, header: FileHeader, hash: string): RemoteMeta | undefined {
    const meta = isSafeRelativePath(header.path) ? { path: header.path, device: header.device, hash } : null;
    this.headerCache.set(revKey(remote), meta);
    return meta ?? undefined;
  }

  private async openRemote(projectId: string, fileId: string, driveId: string, keys: VaultKeys, revisionId?: string) {
    const blob = revisionId ? await this.store.downloadRevision(driveId, revisionId) : await this.store.download(driveId);
    return openFile(candidateKeys(keys), fileAad(projectId, fileId), blob);
  }

  //Cloud Projects
  private async loadCloud(remote: RemoteIndex, exclude: Set<string>): Promise<void> {
    const cloud: CloudProject[] = [];
    for (const project of remote.projects) {
      if (exclude.has(project.projectId)) continue;
      const files = await this.store.listFiles(project.folderId);
      if (!files.length) continue;
      const info = remote.infos.get(project.projectId);
      cloud.push({
        ...project,
        name: info?.name ?? "Unnamed project",
        identity: info?.identity ?? "",
        aliases: info?.aliases ?? [],
        fileCount: files.length,
        updatedAt: files.map((file) => file.modifiedTime).sort().pop(),
        duplicate: false,
      });
    }
    const counts = new Map<string, number>();
    for (const project of cloud) counts.set(project.name.toLowerCase(), (counts.get(project.name.toLowerCase()) ?? 0) + 1);
    for (const project of cloud) project.duplicate = (counts.get(project.name.toLowerCase()) ?? 0) > 1;
    this.cloud = cloud.sort((a, b) => a.name.localeCompare(b.name));
  }

  //A folder with no backups whose .env files look like a Drive project: usually a renamed or moved folder
  private async findSuggestions(keys: VaultKeys): Promise<void> {
    const dismissed = new Set(this.ctx.workspaceState.get<string[]>(STATE_DISMISSED, []));
    for (const project of this.projects) {
      project.suggestion = undefined;
      if (project.matchedBy !== "new") continue;
      const local = project.files.filter((file) => file.exists);
      if (!local.length) continue;
      const hashes = new Set(local.map((file) => file.localHash));
      let best: (Suggestion & { identical: number }) | undefined;
      for (const cloud of this.cloud) {
        if (cloud.fileCount > MAX_SUGGEST_FILES || dismissed.has(`${project.folder.uri.toString()}|${cloud.projectId}`)) continue;
        const files: CloudFile[] = [];
        for (const remote of await this.store.listFiles(cloud.folderId)) {
          const meta = await this.remoteMeta(cloud.projectId, remote, keys);
          if (meta) files.push({ path: meta.path, remote, hash: meta.hash });
        }
        const score = pathScore(
          local.map((file) => file.relPath),
          files.map((file) => file.path),
        );
        const identical = files.filter((file) => file.hash && hashes.has(file.hash)).length;
        const similarName = similarNames(project.name, cloud.name) || cloud.aliases.some((alias) => similarNames(project.name, alias.replace(/^folder:/, "")));
        if (!isLikelySameProject({ score, identical, similarName })) continue;
        if (!best || identical > best.identical || (identical === best.identical && score.matched > best.matched)) {
          best = { projectId: cloud.projectId, name: cloud.name, matched: score.matched, total: score.total, identical };
        }
      }
      if (best) project.suggestion = { projectId: best.projectId, name: best.name, matched: best.matched, total: best.total };
    }
    this.fire();
  }

  async dismissSuggestion(folder: vscode.WorkspaceFolder, projectId: string): Promise<void> {
    const dismissed = new Set(this.ctx.workspaceState.get<string[]>(STATE_DISMISSED, []));
    dismissed.add(`${folder.uri.toString()}|${projectId}`);
    await this.ctx.workspaceState.update(STATE_DISMISSED, [...dismissed]);
    const project = this.projectFor(folder);
    if (project) project.suggestion = undefined;
    this.fire();
  }

  private async projectInfo(remote: RemoteProject, keys: VaultKeys): Promise<ProjectInfo | null> {
    const cached = this.infoCache.get(remote.folderId);
    if (cached !== undefined) return cached;
    let info: ProjectInfo | null = null;
    try {
      const file = await this.store.findInfo(remote.folderId);
      if (file) info = openJson<ProjectInfo>(candidateKeys(keys), infoAad(remote.projectId), await this.store.download(file.id));
    } catch (error) {
      this.log.warn(`Couldn't read project details: ${errorMessage(error)}`);
    }
    this.infoCache.set(remote.folderId, info);
    return info;
  }

  async cloudFiles(cloud: CloudProject): Promise<CloudFile[]> {
    const keys = this.requireKeys();
    const files: CloudFile[] = [];
    for (const remote of await this.store.listFiles(cloud.folderId)) {
      const meta = await this.remoteMeta(cloud.projectId, remote, keys);
      if (meta) files.push({ path: meta.path, remote, hash: meta.hash, device: meta.device });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  private async ensureInfo(project: Project, folderId: string, keys: VaultKeys): Promise<void> {
    if (project.infoChecked) return;
    if (!(await this.store.findInfo(folderId))) {
      const info: ProjectInfo = { v: 1, name: project.name, identity: project.identity };
      await this.store.writeInfo(folderId, sealJson(keys.encKey, infoAad(project.projectId), info));
    }
    project.infoChecked = true;
  }

  //Push
  async push(uri: vscode.Uri, opts: { force?: boolean; quiet?: boolean } = {}): Promise<boolean> {
    const keys = this.session.keys;
    const file = this.fileFor(uri);
    const project = file && this.projectOf(file);
    if (!keys || !file || !file.exists || !project) return false;
    if (this.busy.has(file.key)) {
      this.schedule(file.uri, PUSH_DELAY);
      return false;
    }
    this.setBusy(file, "uploading");
    try {
      const content = Buffer.from(await vscode.workspace.fs.readFile(uri));
      const localHash = sha256Hex(content);
      file.localHash = localHash;
      const folderId = project.folderId ?? (project.folderId = await this.store.ensureProjectFolder(file.projectId));
      await this.ensureInfo(project, folderId, keys);
      const current = await this.store.findFile(folderId, file.fileId);
      const record = this.records()[file.key];
      file.remote = current;

      if (!opts.force) {
        const remoteMoved = !!current && (!record || record.driveId !== current.driveId || record.rev !== current.rev);
        const localMoved = !record || record.localHash !== localHash;
        if (current && remoteMoved) {
          if (!record) {
            const { content: cloud } = await this.openRemote(file.projectId, file.fileId, current.driveId, keys);
            if (sha256Hex(cloud) === localHash) {
              await this.markSynced(file, localHash, current);
              return true;
            }
          } else if (!localMoved) {
            return false;
          }
          this.raiseConflict(file);
          return false;
        }
        if (current && !localMoved) return true;
      }

      const header: FileHeader = { v: 1, path: file.relPath, device: os.hostname(), savedAt: new Date().toISOString() };
      const blob = sealFile(keys.encKey, fileAad(file.projectId, file.fileId), header, content);
      const uploaded = await this.store.uploadFile(folderId, file.fileId, blob, current?.driveId);
      this.remember(uploaded, header, localHash);
      await this.markSynced(file, localHash, uploaded);
      void this.note("push", `Backed up ${file.relPath}`, project.name);
      return true;
    } catch (error) {
      this.fail(file, error, "push", opts.quiet);
      return false;
    } finally {
      this.clearBusy(file);
    }
  }

  //Pull
  async pull(uri: vscode.Uri, opts: { force?: boolean; quiet?: boolean } = {}): Promise<boolean> {
    const keys = this.session.keys;
    const file = this.fileFor(uri);
    const project = file && this.projectOf(file);
    if (!keys || !file || !project || this.busy.has(file.key)) return false;
    if (isDirty(uri)) {
      void vscode.window.showWarningMessage(`Save or discard your changes to ${file.relPath} before pulling.`);
      return false;
    }
    this.setBusy(file, "downloading");
    try {
      const folderId = project.folderId ?? (project.folderId = await this.store.findProjectFolder(file.projectId));
      const current = folderId ? await this.store.findFile(folderId, file.fileId) : undefined;
      if (!current) {
        if (!opts.quiet) void vscode.window.showInformationMessage(`There's no cloud copy of ${file.relPath} yet.`);
        return false;
      }
      const { header, content } = await this.openRemote(file.projectId, file.fileId, current.driveId, keys);
      const cloudHash = sha256Hex(content);
      this.remember(current, header, cloudHash);
      const local = await readLocal(uri);
      if (local) {
        const localHash = sha256Hex(local);
        file.localHash = localHash;
        if (localHash === cloudHash) {
          await this.markSynced(file, localHash, current);
          return true;
        }
        const record = this.records()[file.key];
        if (!opts.force && (!record || record.localHash !== localHash)) {
          file.remote = current;
          this.raiseConflict(file);
          return false;
        }
      }
      await writeLocal(uri, content);
      file.exists = true;
      file.localHash = cloudHash;
      await this.markSynced(file, cloudHash, current);
      void this.note("pull", `Pulled ${file.relPath}`, project.name, header.device);
      return true;
    } catch (error) {
      this.fail(file, error, "pull", opts.quiet);
      return false;
    } finally {
      this.clearBusy(file);
    }
  }

  //Batch
  async pushAll(folder?: vscode.WorkspaceFolder, progress?: Progress): Promise<BatchResult> {
    await this.refresh();
    const scoped = this.files.filter((file) => file.exists && file.tracked && inFolder(file, folder));
    const targets = scoped.filter((file) => file.status === "pending" || file.status === "error");
    const result = await this.batch(targets, (file) => this.push(file.uri, { quiet: true }), progress);
    result.conflicts += scoped.filter((file) => file.status === "conflict" && !targets.includes(file)).length;
    return result;
  }

  async pullAll(folder?: vscode.WorkspaceFolder, progress?: Progress): Promise<BatchResult> {
    await this.refresh();
    const targets = this.files.filter((file) => (file.status === "remoteNewer" || file.status === "missingLocal") && inFolder(file, folder));
    return this.batch(targets, (file) => this.pull(file.uri, { quiet: true }), progress);
  }

  private async batch(targets: EnvFile[], run: (file: EnvFile) => Promise<boolean>, progress?: Progress): Promise<BatchResult> {
    const result: BatchResult = { total: targets.length, done: 0, conflicts: 0, failed: 0 };
    for (const [index, file] of targets.entries()) {
      progress?.(index, targets.length);
      if (await run(file)) result.done++;
      else if (this.fileFor(file.uri)?.status === "conflict") result.conflicts++;
      else result.failed++;
    }
    return result;
  }

  //Restore
  async restoreInto(cloud: CloudProject, target: vscode.Uri, confirmOverwrite: (paths: string[]) => Promise<boolean>): Promise<number> {
    const keys = this.requireKeys();
    const writes: { uri: vscode.Uri; path: string; content: Buffer; exists: boolean }[] = [];
    for (const remote of await this.store.listFiles(cloud.folderId)) {
      const { header, content } = await this.openRemote(cloud.projectId, remote.fileId, remote.driveId, keys);
      if (!isSafeRelativePath(header.path)) continue;
      const uri = joinRelative(target, header.path);
      const local = await readLocal(uri);
      if (local?.equals(content)) continue;
      writes.push({ uri, path: header.path, content, exists: !!local });
    }
    const existing = writes.filter((write) => write.exists);
    const overwrite = existing.length === 0 || (await confirmOverwrite(existing.map((write) => write.path)));
    const chosen = overwrite ? writes : writes.filter((write) => !write.exists);
    for (const write of chosen) await writeLocal(write.uri, write.content);

    const folder = vscode.workspace.getWorkspaceFolder(target);
    if (folder && folder.uri.toString() === target.toString()) await this.attach(folder, await detectIdentity(folder), cloud, keys, false);
    await this.refresh();
    return chosen.length;
  }

  //Linking
  async planLink(folder: vscode.WorkspaceFolder, projectId: string): Promise<LinkPlan> {
    const cloud = this.cloudProject(projectId);
    const files = await this.cloudFiles(cloud);
    const dirs = parentDirs(files.map((file) => file.path));
    const existing = new Set<string>();
    for (const dir of dirs) if (await isDirectory(joinRelative(folder.uri, dir))) existing.add(dir);
    const rows: LinkPlan["files"] = [];
    for (const file of files) {
      const local = await readLocal(joinRelative(folder.uri, file.path));
      const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
      const state: LinkFileState = local ? (sha256Hex(local) === file.hash ? "same" : "differs") : !dir || existing.has(dir) ? "new" : "noFolder";
      rows.push({ path: file.path, state });
    }
    const current = this.projectFor(folder);
    const cloudPaths = new Set(files.map((file) => file.path));
    return {
      projectId,
      name: cloud.name,
      folder: folder.uri.toString(),
      folderName: folder.name,
      files: rows,
      folders: { total: dirs.length, existing: existing.size },
      extra: current?.files.filter((file) => file.exists && !cloudPaths.has(file.relPath)).length ?? 0,
      ownBackups: current?.folderId && current.projectId !== projectId ? current.files.filter((file) => file.remote).length : 0,
    };
  }

  //Point a folder at a Drive project, remember it as an alias there, then pull or keep each file as chosen
  async linkProject(folder: vscode.WorkspaceFolder, projectId: string, choices: LinkChoices): Promise<BatchResult> {
    const keys = this.requireKeys();
    const cloud = this.cloudProject(projectId);
    await this.attach(folder, await detectIdentity(folder), cloud, keys, choices.rename);
    await this.refresh();
    const pull = new Set(choices.pull);
    const keep = new Set(choices.keep);
    const targets = this.files.filter((file) => inFolder(file, folder) && file.projectId === projectId && (pull.has(file.relPath) || keep.has(file.relPath)));
    const result = await this.batch(targets, (file) =>
      keep.has(file.relPath) ? this.push(file.uri, { force: true, quiet: true }) : this.pull(file.uri, { force: true, quiet: true }),
    );
    void this.note("link", `Linked ${folder.name} to ${cloud.name}`, folder.name);
    if (settings().autoPush) await this.pushAll(folder);
    return result;
  }

  async unlinkFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    const keys = this.requireKeys();
    const project = this.projectFor(folder);
    await this.saveProjectLink(folder.uri.toString(), undefined);
    await this.dropLegacyLink(folder);
    if (project?.folderId) {
      const remote = { projectId: project.projectId, folderId: project.folderId };
      const info = await this.projectInfo(remote, keys);
      if (info?.aliases?.includes(project.identity)) {
        await this.saveInfo(remote, { ...info, aliases: info.aliases.filter((alias) => alias !== project.identity) }, keys);
      }
    }
    await this.refresh();
  }

  async renameProject(projectId: string, name: string): Promise<void> {
    const keys = this.requireKeys();
    const folderId = await this.store.findProjectFolder(projectId);
    if (!folderId) throw new Error("This project has no backups in Google Drive yet. Back up a file first.");
    const remote = { projectId, folderId };
    const project = this.projects.find((item) => item.projectId === projectId);
    const info = (await this.projectInfo(remote, keys)) ?? { v: 1, name, identity: project?.identity ?? "" };
    await this.saveInfo(remote, { ...info, name }, keys);
    void this.note("rename", `Renamed ${info.name} to ${name}`, name);
    await this.refresh();
  }

  private async attach(folder: vscode.WorkspaceFolder, identity: string, cloud: CloudProject, keys: VaultKeys, rename: boolean): Promise<void> {
    const info: ProjectInfo = (await this.projectInfo(cloud, keys)) ?? { v: 1, name: cloud.name, identity: cloud.identity };
    const aliases = [...new Set([...(info.aliases ?? []), identity])].filter((alias) => alias && alias !== info.identity);
    await this.saveInfo(cloud, { ...info, name: rename ? folder.name : info.name, aliases }, keys);
    await this.saveProjectLink(folder.uri.toString(), cloud.projectId);
    await this.dropLegacyLink(folder);
  }

  private async saveInfo(remote: RemoteProject, info: ProjectInfo, keys: VaultKeys): Promise<void> {
    await this.store.saveInfo(remote.folderId, sealJson(keys.encKey, infoAad(remote.projectId), info));
    this.infoCache.set(remote.folderId, info);
  }

  private cloudProject(projectId: string): CloudProject {
    const cloud = this.cloud.find((project) => project.projectId === projectId);
    if (!cloud) throw new Error("That project is no longer in Google Drive. Refresh and try again.");
    return cloud;
  }

  projectFor(folder: vscode.WorkspaceFolder): Project | undefined {
    return this.projects.find((project) => project.folder.uri.toString() === folder.uri.toString());
  }

  async deleteCloudProject(cloud: CloudProject): Promise<void> {
    this.requireKeys();
    await this.store.deleteFile(cloud.folderId);
    this.store.reset();
    this.infoCache.delete(cloud.folderId);
    void this.note("delete", `Deleted ${cloud.name} from Google Drive`, cloud.name);
    await this.refresh();
  }

  //Detail
  async fileDetail(uri: vscode.Uri): Promise<FileDetail> {
    const keys = this.requireKeys();
    const file = this.fileFor(uri);
    if (!file) throw new Error("Hush isn't backing up this file.");
    const local = file.exists ? await readLocal(uri) : undefined;
    let cloud: { header: FileHeader; content: Buffer } | undefined;
    let revisions: DriveRevision[] = [];
    if (file.remote) {
      cloud = await this.openRemote(file.projectId, file.fileId, file.remote.driveId, keys);
      this.remember(file.remote, cloud.header, sha256Hex(cloud.content));
      revisions = await this.store.revisions(file.remote.driveId);
    }
    return {
      keys: diffKeys(local ? envKeys(local.toString("utf8")) : undefined, cloud ? envKeys(cloud.content.toString("utf8")) : undefined),
      size: local?.length ?? cloud?.content.length ?? 0,
      remoteDevice: cloud?.header.device,
      remoteSavedAt: cloud?.header.savedAt,
      revisions: revisions.map((revision) => ({ id: revision.id, modifiedTime: revision.modifiedTime, keepForever: !!revision.keepForever })),
    };
  }

  //History
  async readCloud(uri: vscode.Uri, revisionId?: string): Promise<Buffer> {
    const { file, current, keys } = await this.cloudCopy(uri);
    return (await this.openRemote(file.projectId, file.fileId, current.driveId, keys, revisionId)).content;
  }

  async revisions(uri: vscode.Uri): Promise<DriveRevision[]> {
    const { current } = await this.cloudCopy(uri);
    return this.store.revisions(current.driveId);
  }

  async restoreVersion(uri: vscode.Uri, revisionId: string): Promise<boolean> {
    const { file, current, keys } = await this.cloudCopy(uri);
    if (isDirty(uri)) throw new Error(`Save or discard your changes to ${file.relPath} first.`);
    const { content } = await this.openRemote(file.projectId, file.fileId, current.driveId, keys, revisionId);
    await this.store.keepRevision(current.driveId, revisionId).catch(() => undefined);
    await writeLocal(uri, content);
    file.exists = true;
    void this.note("restore", `Restored an older ${file.relPath}`, file.folder.name);
    return this.push(uri, { force: true });
  }

  private async cloudCopy(uri: vscode.Uri): Promise<{ file: EnvFile; current: RemoteFile; keys: VaultKeys }> {
    const keys = this.requireKeys();
    const file = this.fileFor(uri);
    if (!file) throw new Error("Hush isn't backing up this file.");
    const project = this.projectOf(file);
    const folderId = project?.folderId ?? (await this.store.findProjectFolder(file.projectId));
    const current = folderId ? await this.store.findFile(folderId, file.fileId) : undefined;
    if (!current) throw new Error(`There's no cloud copy of ${file.relPath} yet.`);
    return { file, current, keys };
  }

  //Local Changes
  onLocalChange(uri: vscode.Uri): void {
    if (this.session.state !== "unlocked") return;
    if (!this.fileFor(uri)) {
      this.scheduleRefresh();
      return;
    }
    this.schedule(uri, PUSH_DELAY);
  }

  private schedule(uri: vscode.Uri, delay: number): void {
    const key = uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.autoPush(uri);
      }, delay),
    );
  }

  private async autoPush(uri: vscode.Uri): Promise<void> {
    const file = this.fileFor(uri);
    if (!file) return;
    if (settings().autoPush && file.tracked && file.exists) {
      await this.push(uri, { quiet: true });
      return;
    }
    const content = await readLocal(uri);
    file.localHash = content ? sha256Hex(content) : undefined;
    this.fire();
  }

  //Delete Backups
  async deleteBackups(uris: vscode.Uri[]): Promise<number> {
    this.requireKeys();
    let deleted = 0;
    const keepLocal: [vscode.Uri, boolean][] = [];
    const records = { ...this.records() };
    for (const uri of uris) {
      const file = this.fileFor(uri);
      if (!file) continue;
      const project = this.projectOf(file);
      const folderId = project?.folderId ?? (await this.store.findProjectFolder(file.projectId));
      const remote = folderId ? await this.store.findFile(folderId, file.fileId) : undefined;
      if (remote) {
        await this.store.deleteFile(remote.driveId);
        deleted++;
      }
      delete records[file.key];
      this.errors.delete(file.key);
      this.retries.delete(file.key);
      this.notifiedConflicts.delete(file.key);
      clearTimeout(this.timers.get(file.key));
      this.timers.delete(file.key);
      if (file.exists) keepLocal.push([file.uri, false]);
    }
    await this.ctx.workspaceState.update(STATE_RECORDS, records);
    if (deleted) void this.note("delete", `Deleted ${plural(deleted, "backup")}`, uris.length ? (this.fileFor(uris[0])?.folder.name ?? "") : "");
    if (keepLocal.length) await this.setTracked(keepLocal);
    else await this.refresh();
    return deleted;
  }

  async setTracked(entries: [vscode.Uri, boolean][]): Promise<void> {
    const untracked = new Set(this.ctx.workspaceState.get<string[]>(STATE_UNTRACKED, []));
    for (const [uri, tracked] of entries) {
      if (tracked) untracked.delete(uri.toString());
      else untracked.add(uri.toString());
    }
    await this.ctx.workspaceState.update(STATE_UNTRACKED, [...untracked]);
    await this.refresh();
  }

  async fixGitignore(uri: vscode.Uri): Promise<void> {
    const file = this.fileFor(uri);
    if (!file) return;
    await addToGitignore(file.folder, file.relPath);
    file.gitIgnored = undefined;
    await this.checkGitignore();
  }

  private async checkGitignore(): Promise<void> {
    let changed = false;
    for (const file of this.files) {
      if (!file.exists || file.gitIgnored !== undefined) continue;
      file.gitIgnored = await isGitIgnored(file.folder, file.uri);
      changed = true;
    }
    if (changed) this.fire();
  }

  //Remote Changes
  private async handleRemoteChanges(): Promise<void> {
    const fresh = this.files.filter(
      (file) => (file.status === "remoteNewer" || file.status === "missingLocal") && !this.notifiedRemote.has(`${file.key}@${file.remote?.rev}`),
    );
    if (!fresh.length) return;
    for (const file of fresh) this.notifiedRemote.add(`${file.key}@${file.remote?.rev}`);
    const mode = settings().autoPull;
    if (mode === "off") return;
    let waiting = fresh;
    if (mode === "whenSafe") {
      const safe = fresh.filter((file) => file.status === "remoteNewer");
      for (const file of safe) await this.pull(file.uri, { quiet: true });
      if (safe.length) vscode.window.setStatusBarMessage(`$(cloud-download) Hush pulled ${plural(safe.length, "file")}`, 4000);
      waiting = fresh.filter((file) => this.fileFor(file.uri)?.status !== "synced");
    }
    if (!waiting.length) return;
    const count = waiting.length;
    const choice = await vscode.window.showInformationMessage(
      `${plural(count, ".env file")} ${count === 1 ? "has" : "have"} updates in Google Drive.`,
      "Pull all",
      "Review",
    );
    if (choice === "Pull all") await vscode.commands.executeCommand("hush.project.pullAll");
    if (choice === "Review") await vscode.commands.executeCommand("workbench.view.extension.hush");
  }

  private raiseConflict(file: EnvFile): void {
    if (this.notifiedConflicts.has(file.key)) return;
    this.notifiedConflicts.add(file.key);
    void this.note("conflict", `${file.relPath} changed here and in the cloud`, file.folder.name);
    void vscode.window
      .showWarningMessage(`${file.relPath} changed on this device and in the cloud. Auto-backup is paused for this file.`, "Compare", "Keep this device", "Use cloud")
      .then((choice) => {
        if (choice === "Compare") return vscode.commands.executeCommand("hush.file.compare", file.uri);
        if (choice === "Keep this device") return vscode.commands.executeCommand("hush.conflict.keepLocal", file.uri);
        if (choice === "Use cloud") return vscode.commands.executeCommand("hush.conflict.useCloud", file.uri);
        return undefined;
      });
  }

  //State
  private records(): Record<string, SyncRecord> {
    return this.ctx.workspaceState.get<Record<string, SyncRecord>>(STATE_RECORDS, {});
  }

  async clearRecords(): Promise<void> {
    this.checkedRevs.clear();
    this.headerCache.clear();
    this.infoCache.clear();
    await this.ctx.workspaceState.update(STATE_RECORDS, undefined);
  }

  private async note(kind: Activity["kind"], text: string, project: string, device = os.hostname()): Promise<void> {
    const next: Activity[] = [{ at: new Date().toISOString(), kind, text, project, device }, ...this.activity].slice(0, MAX_ACTIVITY);
    await this.ctx.globalState.update(STATE_ACTIVITY, next);
  }

  private async markSynced(file: EnvFile, localHash: string, remote: RemoteFile): Promise<void> {
    file.remote = remote;
    this.errors.delete(file.key);
    this.retries.delete(file.key);
    this.notifiedConflicts.delete(file.key);
    const records = { ...this.records(), [file.key]: { localHash, rev: remote.rev, driveId: remote.driveId, syncedAt: new Date().toISOString() } };
    await this.ctx.workspaceState.update(STATE_RECORDS, records);
  }

  private statusOf(file: EnvFile, record?: SyncRecord): FileStatus {
    const busy = this.busy.get(file.key);
    if (busy) return busy;
    if (!file.exists) return "missingLocal";
    if (!file.tracked) return "untracked";
    if (this.errors.has(file.key)) return "error";
    if (!file.remote) return "pending";
    if (!record || record.driveId !== file.remote.driveId) return "conflict";
    const localMoved = file.localHash !== record.localHash;
    const remoteMoved = file.remote.rev !== record.rev;
    if (localMoved && remoteMoved) return "conflict";
    if (localMoved) return "pending";
    if (remoteMoved) return "remoteNewer";
    return "synced";
  }

  private fire(): void {
    const records = this.records();
    for (const file of this.files) {
      const record = records[file.key];
      file.syncedAt = record?.syncedAt;
      file.error = this.errors.get(file.key);
      file.status = this.statusOf(file, record);
      file.remoteDevice = file.remote ? this.headerCache.get(revKey(file.remote))?.device : undefined;
    }
    void vscode.commands.executeCommand("setContext", "hush.hasFiles", this.files.length > 0);
    this.emitter.fire();
  }

  private setBusy(file: EnvFile, kind: "uploading" | "downloading"): void {
    this.busy.set(file.key, kind);
    this.fire();
  }

  private clearBusy(file: EnvFile): void {
    this.busy.delete(file.key);
    this.fire();
  }

  private projectOf(file: EnvFile): Project | undefined {
    return this.projects.find((project) => project.projectId === file.projectId && project.folder.uri.toString() === file.folder.uri.toString());
  }

  private requireKeys(): VaultKeys {
    if (!this.session.keys) throw new Error("Hush is locked. Unlock it to continue.");
    return this.session.keys;
  }

  //Errors
  private fail(file: EnvFile, error: unknown, op: "push" | "pull", quiet?: boolean): void {
    if (this.handleAccessError(error)) return;
    const message = errorMessage(error);
    this.log.error(`${op === "push" ? "Upload" : "Download"} failed for ${file.relPath}: ${message}`);
    if (error instanceof NetworkError && op === "push") {
      const attempt = (this.retries.get(file.key) ?? 0) + 1;
      this.retries.set(file.key, attempt);
      this.schedule(file.uri, RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length) - 1] * 1000);
      if (!quiet) void vscode.window.showWarningMessage(`You're offline. Hush will upload ${file.relPath} when the connection is back.`);
      return;
    }
    this.errors.set(file.key, message);
    if (!quiet) void vscode.window.showErrorMessage(`Hush couldn't ${op === "push" ? "back up" : "pull"} ${file.relPath}. ${message}`);
  }

  private handleAccessError(error: unknown): boolean {
    if (!(error instanceof AuthError)) return false;
    void this.session.lostAccess(error.message);
    return true;
  }
}

function revKey(remote: RemoteFile): string {
  return `${remote.driveId}@${remote.rev}`;
}

function inFolder(file: EnvFile, folder?: vscode.WorkspaceFolder): boolean {
  return !folder || file.folder.uri.toString() === folder.uri.toString();
}
