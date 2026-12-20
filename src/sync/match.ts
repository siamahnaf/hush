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
