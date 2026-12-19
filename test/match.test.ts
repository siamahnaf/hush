import { describe, expect, it } from "vitest";
import { diffKeys, envKeys, isLikelySameProject, parentDirs, pathScore, similarNames } from "../src/sync/match";

describe("envKeys", () => {
  it("reads keys, skips comments and keeps the last value", () => {
    const keys = envKeys("# db\nDATABASE_URL=postgres://a\nexport API_KEY = abc\n\nAPI_KEY=xyz\nnot a key\n");
    expect([...keys.keys()]).toEqual(["DATABASE_URL", "API_KEY"]);
    expect(keys.get("API_KEY")).toBe("xyz");
  });
});

describe("diffKeys", () => {
  it("marks changed, added and removed keys", () => {
    const local = envKeys("A=1\nB=2\nC=3");
    const cloud = envKeys("A=1\nB=9\nD=4");
    expect(diffKeys(local, cloud)).toEqual([
      { name: "A", state: "same" },
      { name: "B", state: "changed" },
      { name: "C", state: "added" },
      { name: "D", state: "removed" },
    ]);
  });

  it("treats a single side as unchanged", () => {
    expect(diffKeys(envKeys("A=1"), undefined)).toEqual([{ name: "A", state: "same" }]);
  });
});

describe("pathScore", () => {
  it("scores how much of the cloud layout is present", () => {
    const score = pathScore([".env", "apps/api/.env", "other/.env"], [".env", "apps/api/.env", "apps/web/.env.local"]);
    expect(score).toEqual({ matched: 2, total: 3, ratio: 2 / 3 });
  });
});

describe("isLikelySameProject", () => {
  const lone = pathScore([".env"], [".env"]);
  it("needs more than a lone root .env", () => {
    expect(isLikelySameProject({ score: lone, identical: 0, similarName: false })).toBe(false);
    expect(isLikelySameProject({ score: lone, identical: 0, similarName: true })).toBe(true);
    expect(isLikelySameProject({ score: lone, identical: 1, similarName: false })).toBe(true);
  });
  it("accepts two matching paths covering half the project", () => {
    expect(isLikelySameProject({ score: pathScore([".env", "a/.env"], [".env", "a/.env", "b/.env"]), identical: 0, similarName: false })).toBe(true);
  });
});

describe("similarNames", () => {
  it.each([
    ["grabe-your-order", "Grabe Your Order", true],
    ["order-app-v2", "order-app", true],
    ["api", "app", false],
    ["ui", "ultrap", false],
  ])("%s vs %s", (a, b, expected) => {
    expect(similarNames(a, b)).toBe(expected);
  });
});

describe("parentDirs", () => {
  it("lists unique folders, skipping the root", () => {
    expect(parentDirs([".env", "apps/api/.env", "apps/api/.env.local", "packages/db/.env"])).toEqual(["apps/api", "packages/db"]);
  });
});
