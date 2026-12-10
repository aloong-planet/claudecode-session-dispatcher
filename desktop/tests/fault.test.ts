// The one line a part's failure box gives of the error it threw (session-workspace-part-failures::REQ-005/AC-02). That each part shows
// its box, and that its errors reach the log, is checked in the running app (desktop/e2e/session-workspace.e2e.ts).

import { expect, test } from "vitest";
import { errorSummary } from "../src/fault.tsx";

test.each([
  ["an error, by its name and message", new TypeError("undefined is not an object (evaluating 'file.state')"), "TypeError: undefined is not an object (evaluating 'file.state')"],
  ["a message of several lines, on one line", new RangeError("first line\n  second line\nthird"), "RangeError: first line second line third"],
  ["an error with no message, by its name", new Error(""), "Error"],
  ["a value that is not an error, by its text", "the workspace could not be listed", "the workspace could not be listed"],
])("gives %s", (_, thrown, line) => {
  expect(errorSummary(thrown)).toBe(line);
});
