// Stages the copy of the cc-session-pool plugin that a release build of the app ships (session-workspace::CON-003):
// the plugin's directory, the server's sources beside it, where the plugin's manifest runs them from, and the server's
// production dependencies, in `src-tauri/target/cc-session-pool`, which `tauri.release.conf.json` bundles as the
// resource `cc-session-pool`. Tauri runs it as a `beforeBuildCommand` of a release build.
//
// The dependencies are installed from the repository's lockfile, so that the app ships what the server's tests ran with.
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
const stage = join(repository, "desktop", "src-tauri", "target", "cc-session-pool");

rmSync(stage, { recursive: true, force: true });
// Claude Code writes these into the plugin's directory when it loads the mod; they are not part of the plugin.
const writtenByClaudeCode = [join("plugin", ".claude-plugin", "types"), join("plugin", "tsconfig.json")];
cpSync(join(repository, "plugin"), join(stage, "plugin"), {
  recursive: true,
  filter: (source) => !writtenByClaudeCode.some((path) => relative(repository, source) === path || relative(repository, source).startsWith(path + sep)),
});
cpSync(join(repository, "src"), join(stage, "src"), { recursive: true });

/**
 * The repository's lockfile with the server's importer, `.`, alone: with the hoisted layout pnpm installs the packages of
 * every importer a lockfile holds, the desktop app's among them.
 */
function serverLockfile(): string {
  const sections = readFileSync(join(repository, "pnpm-lock.yaml"), "utf8").split(/^(?=\S)/m);
  return sections
    .map((section) => {
      if (!section.startsWith("importers:")) return section;
      const [heading, ...importers] = section.split(/^(?= {2}\S)/m);
      return [heading, ...importers.filter((importer) => importer.startsWith("  .:"))].join("");
    })
    .join("");
}

// pnpm installs from a lockfile only beside the manifest it was made for, development dependencies included.
const manifestFile = join(stage, "package.json");
const lockfile = join(stage, "pnpm-lock.yaml");
cpSync(join(repository, "package.json"), manifestFile);
writeFileSync(lockfile, serverLockfile());
execFileSync("pnpm", ["install", "--prod", "--frozen-lockfile", "--ignore-workspace", "--config.node-linker=hoisted", "--prefer-offline", "--reporter=silent"], {
  cwd: stage,
  stdio: "inherit",
});
rmSync(lockfile);
const { name, version, type, dependencies } = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
writeFileSync(manifestFile, `${JSON.stringify({ name, version, private: true, type, dependencies }, null, 2)}\n`);
console.log(`Staged the plugin in ${relative(repository, stage)}.`);
