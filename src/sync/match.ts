export type KeyState = "same" | "changed" | "added" | "removed";

export interface KeyDiff {
  name: string;
  state: KeyState;
}

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

//KEY=value pairs of a .env file; later lines win like dotenv
export function envKeys(text: string | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  if (!text) return keys;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(LINE);
    if (match) keys.set(match[1], match[2].trim());
  }
  return keys;
}

//Names only: values never leave the extension host
export function diffKeys(local: Map<string, string> | undefined, cloud: Map<string, string> | undefined): KeyDiff[] {
  const names = new Set([...(local?.keys() ?? []), ...(cloud?.keys() ?? [])]);
  return [...names].map((name) => {
    if (!local || !cloud) return { name, state: "same" as const };
    if (!cloud.has(name)) return { name, state: "added" as const };
    if (!local.has(name)) return { name, state: "removed" as const };
    return { name, state: local.get(name) === cloud.get(name) ? ("same" as const) : ("changed" as const) };
  });
}

export interface PathScore {
  matched: number;
  total: number;
  ratio: number;
}

//How much of a cloud project's layout a folder's .env files cover
export function pathScore(local: string[], cloud: string[]): PathScore {
  const mine = new Set(local);
  const matched = cloud.filter((path) => mine.has(path)).length;
  return { matched, total: cloud.length, ratio: cloud.length ? matched / cloud.length : 0 };
}

export interface MatchSignals {
  score: PathScore;
  identical: number;
  similarName: boolean;
}

//A lone root .env matches almost anything, so path overlap alone needs two hits or a similar name
export function isLikelySameProject({ score, identical, similarName }: MatchSignals): boolean {
  if (identical > 0) return true;
  if (score.matched === 0) return false;
  return similarName || (score.matched >= 2 && score.ratio >= 0.5);
}

export function similarNames(a: string, b: string): boolean {
  const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const x = clean(a);
  const y = clean(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x));
}

export function parentDirs(paths: string[]): string[] {
  const dirs = new Set<string>();
  for (const path of paths) {
    const index = path.lastIndexOf("/");
    if (index > 0) dirs.add(path.slice(0, index));
  }
  return [...dirs].sort();
}
