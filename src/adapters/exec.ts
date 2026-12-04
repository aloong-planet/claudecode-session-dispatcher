import { execFile } from "node:child_process";

/** Runs a program and returns what it printed. Rejects when the program fails. */
export type Run = (command: string, args: string[]) => Promise<string>;

/** A Run whose programs start with the environment `env` and in the directory `cwd`, where these are given. */
export function runWith(options: { env?: NodeJS.ProcessEnv; cwd?: string }): Run {
  return (command, args) =>
    new Promise((resolve, reject) => {
      execFile(command, args, { ...options, encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.trim() || error.message));
        else resolve(stdout);
      });
    });
}

export const run: Run = runWith({});
