import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";

export interface ToolResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  signal: NodeJS.Signals | null;
}

/** Runs a Postgres command-line tool with an argument array. No shell, and none of our secrets in its environment. */
export function runTool(tool: "pg_dump" | "pg_restore", args: string[], timeoutMs: number): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(join(config.pgBin, tool), args, {
      env: { PATH: process.env.PATH ?? "", LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      if (stderr.length < 200_000) stderr += d;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, signal });
    });
  });
}

const conn = (database: string) => ["-h", "127.0.0.1", "-p", String(config.scratchPort), "-U", "hollow_restore", "-d", database];

export async function pgDump(database: string, outFile: string, extraArgs: string[] = []): Promise<void> {
  const r = await runTool("pg_dump", [...conn(database), "-Fc", "--no-owner", "--no-privileges", "-f", outFile, ...extraArgs], config.restoreTimeoutMs);
  if (r.code !== 0) throw new Error(`pg_dump failed: ${r.stderr.trim()}`);
}

export const pgRestore = (database: string, file: string): Promise<ToolResult> =>
  runTool("pg_restore", [...conn(database), "--no-owner", "--no-privileges", "--exit-on-error", file], config.restoreTimeoutMs);

export const pgRestoreList = (file: string): Promise<ToolResult> => runTool("pg_restore", ["--list", file], 30_000);

export async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}
