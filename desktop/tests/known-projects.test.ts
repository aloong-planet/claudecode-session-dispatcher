import { describe, expect, test } from "vitest";
import type { KnownProject } from "../src/backend.ts";
import { matching, moved } from "../src/knownProjects.ts";

const projects: KnownProject[] = [
  { name: "atlas", path: "/Users/owner/work/atlas", display: "~/work/atlas", sources: ["claude"] },
  { name: "Harbor", path: "/Users/owner/work/Harbor", display: "~/work/Harbor", sources: ["claude", "codex"] },
  { name: "我的 笔记", path: "/Users/owner/我的 笔记", display: "~/我的 笔记", sources: ["codex"] },
  { name: "scratch", path: "/Volumes/Atlas Backup/scratch", display: "/Volumes/Atlas Backup/scratch", sources: ["codex"] },
];

const names = (rows: KnownProject[]) => rows.map((row) => row.name);

describe("the projects a search keeps", () => {
  // session-workspace-creation::US-001/AC-12
  test.each([
    { typed: "", kept: ["atlas", "Harbor", "我的 笔记", "scratch"], because: "nothing is typed" },
    { typed: "   ", kept: ["atlas", "Harbor", "我的 笔记", "scratch"], because: "only spaces are typed" },
    { typed: "harbor", kept: ["Harbor"], because: "a folder name matches, ignoring case" },
    { typed: "  HARBOR ", kept: ["Harbor"], because: "the spaces around the text are not part of it" },
    { typed: "笔记", kept: ["我的 笔记"], because: "a name is matched in any script" },
    { typed: "我的 笔", kept: ["我的 笔记"], because: "spaces inside the text are part of it" },
    { typed: "/work/", kept: ["atlas", "Harbor"], because: "the full path matches though no name holds it" },
    { typed: "owner/work/at", kept: ["atlas"], because: "the text may run over path separators" },
    { typed: "ATLAS", kept: ["atlas", "scratch"], because: "a folder's path holds the text, not only its name" },
    { typed: "~/work", kept: [], because: "the home folder's `~` is how a path is shown, not a part of it" },
    { typed: "nothing like it", kept: [], because: "no project holds the text" },
  ])("keeps $kept when $because", ({ typed, kept }) => {
    expect(names(matching(projects, typed))).toEqual(kept);
  });
});

describe("the highlight's move", () => {
  // session-workspace-creation::US-001/AC-12
  test.each([
    { highlight: 0, count: 3, key: "ArrowDown", to: 1 },
    { highlight: 1, count: 3, key: "ArrowDown", to: 2 },
    { highlight: 2, count: 3, key: "ArrowDown", to: 0 },
    { highlight: 2, count: 3, key: "ArrowUp", to: 1 },
    { highlight: 0, count: 3, key: "ArrowUp", to: 2 },
    { highlight: 0, count: 1, key: "ArrowDown", to: 0 },
    { highlight: 0, count: 1, key: "ArrowUp", to: 0 },
    { highlight: 0, count: 0, key: "ArrowDown", to: 0 },
  ] as const)("goes from row $highlight of $count to row $to on $key", ({ highlight, count, key, to }) => {
    expect(moved(highlight, count, key)).toBe(to);
  });
});
