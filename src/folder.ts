// The folder that the files of a session the app started are named after: the one it was started in, with its symbolic
// links resolved. The app resolves it in the same way (desktop/src-tauri/src/folder.rs), and both are tested on the cases
// of tests/fixtures/folders.json: a mark the keeper writes is found only under the folder the app looks under.
import { readlinkSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** How many links that lead nowhere are followed, so that links that lead to one another come to an end. */
const LINKS = 40;

/**
 * `folder`, an absolute path, with its symbolic links resolved and in the letter case it has on disk. It may be gone while
 * its session runs on: what is left of the way to it is resolved, so that it is still the folder the files are named after.
 */
export function resolvedFolder(folder: string): string {
  const there = orNone(() => realpathSync.native(folder));
  if (there !== undefined) return there;
  let resolved = "/";
  const ahead = partsOf(folder);
  let links = 0;
  for (let part = ahead.pop(); part !== undefined; part = ahead.pop()) {
    if (part === "..") {
      resolved = dirname(resolved);
      continue;
    }
    const path = join(resolved, part);
    const real = orNone(() => realpathSync.native(path));
    const target = real === undefined && links < LINKS ? orNone(() => readlinkSync(path)) : undefined;
    if (target === undefined) {
      resolved = real ?? path;
      continue;
    }
    links += 1;
    if (target.startsWith("/")) resolved = "/";
    ahead.push(...partsOf(target));
  }
  return resolved;
}

/** The parts of `path` below its root, the first one last. */
function partsOf(path: string): string[] {
  return path.split("/").filter((part) => part !== "" && part !== ".").reverse();
}

function orNone(read: () => string): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
