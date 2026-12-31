import { expect, test } from "vitest";
import { changeOf, type Standing } from "../src/topologyMotion.ts";

const standing = (holds: Standing["holds"], runsIn: Standing["runsIn"] = "$5"): Standing => ({ holds, runsIn });

// session-workspace-topology::US-003/AC-01 to AC-05
test.each<[string, Standing | undefined, Standing | undefined, ReturnType<typeof changeOf>]>([
  ["is listed no more", standing(2), undefined, "goes"],
  ["is listed anew", undefined, standing(null), "comes"],
  ["is listed anew with a task", undefined, standing(2), "comes"],
  ["runs in another tmux session", standing(null), standing(null, "$9"), "restarts"],
  ["runs in another tmux session and has lost its task", standing(2), standing(null, "$9"), "restarts"],
  ["is given a task", standing(null), standing(2), "takes"],
  ["is given a task after another", standing(2), standing(3), "takes"],
  ["has its task no more", standing(2), standing(null), "returns"],
  ["keeps its task", standing(2), standing(2), "stays"],
  ["goes offline", standing(null), standing(null, null), "stays"],
  ["runs again", standing(null, null), standing(null, "$9"), "stays"],
  ["is given a task as it runs again", standing(null, null), standing(2, "$9"), "takes"],
  ["has its board read for the first time", standing(undefined), standing(2), "stays"],
  ["has a board that can be read no more", standing(2), standing(undefined), "stays"],
])("tells of a worker that %s", (_, was, now, change) => {
  expect(changeOf(was, now)).toBe(change);
});
