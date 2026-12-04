// Stages the copy of the cc-session-pool plugin that a release build of the app ships (session-workspace::CON-003):
// the plugin's directory, the server's sources beside it, where the plugin's manifest runs them from, and the server's
// production dependencies, in `src-tauri/target/cc-session-pool`, which `tauri.release.conf.json` bundles as the
// resource `cc-session-pool`. Tauri runs it as a `beforeBuildCommand` of a release build.
//
// The dependencies are installed with no lockfile, preferring the versions pnpm's store holds; the build then fails
// unless every version installed is one the repository's lockfile names, so that the app ships what the server's tests
// ran with.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

const manifest = JSON.parse(readFileSync(join(repository, "package.json"), "utf8")) as Record<string, unknown>;
writeFileSync(
  join(stage, "package.json"),
  `${JSON.stringify({ name: manifest.name, version: manifest.version, private: true, type: manifest.type, dependencies: manifest.dependencies }, null, 2)}\n`,
);
execFileSync("pnpm", ["install", "--prod", "--ignore-workspace", "--config.node-linker=hoisted", "--prefer-offline", "--reporter=silent"], {
  cwd: stage,
  stdio: "inherit",
});
rmSync(join(stage, "pnpm-lock.yaml"), { force: true });

/** Every package installed under `directory`, as `name@version`. */
function installed(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry.startsWith(".")) continue;
    const path = join(directory, entry);
    if (entry.startsWith("@")) {
      found.push(...installed(path));
      continue;
    }
    const packageFile = join(path, "package.json");
    if (!existsSync(packageFile)) continue;
    const { name, version } = JSON.parse(readFileSync(packageFile, "utf8")) as { name: string; version: string };
    found.push(`${name}@${version}`);
    if (existsSync(join(path, "node_modules"))) found.push(...installed(join(path, "node_modules")));
  }
  return found;
}

const lockfile = readFileSync(join(repository, "pnpm-lock.yaml"), "utf8");
const locked = new Set([...lockfile.matchAll(/^ {2}'?((?:@[^/\s]+\/)?[^@\s(':]+@[^(':\s]+)/gm)].map((match) => match[1]!));
const unlocked = installed(join(stage, "node_modules")).filter((name) => !locked.has(name));
if (unlocked.length > 0) {
  console.error(`The staged plugin holds versions the repository's lockfile does not name: ${unlocked.join(", ")}`);
  process.exit(1);
}
console.log(`Staged the plugin in ${relative(repository, stage)}.`);
