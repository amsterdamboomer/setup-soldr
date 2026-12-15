/**
 * Lean cargo build output on forge dyn runners (`ci-debuginfo` input,
 * forge-ci/gh-runner#1459).
 *
 * A forge dyn runner (`dell-<host>-dyn-<lane>-<n>`) shares one NVMe between
 * every job. The dev/test profile's full debuginfo (.dwo / .rcgu.o files) and
 * the incremental dirs are the largest writers there, and CI never reads
 * either. In `auto` mode those runners export, only where unset:
 *
 *   CARGO_INCREMENTAL=0
 *   CARGO_PROFILE_DEV_DEBUG=line-tables-only
 *   CARGO_PROFILE_TEST_DEBUG=line-tables-only
 *
 * Nothing is exported on any other runner, in `full` mode, or for a setting
 * the job env or the repo (Cargo.toml / .cargo/config.toml at the workspace
 * root) already makes. Release profiles are never touched.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as toml from "@iarna/toml";

export const DYN_RUNNER_RE = /^dell-[a-z0-9][a-z0-9-]*-dyn-[a-z0-9-]+-[0-9]+$/;

export type CiDebuginfoMode = "auto" | "full";

export interface CiDebuginfoResolution {
  mode: CiDebuginfoMode;
  /** Variables to export; empty when nothing applies. */
  exports: Record<string, string>;
  /** Why each variable was left alone, plus the overall reason. */
  notes: string[];
  ignored: string[];
}

const LEAN_DEBUG = "line-tables-only";

export function isForgeDynRunner(env: Record<string, string | undefined>): boolean {
  const name = (env["RUNNER_NAME"] ?? "").trim() || (env["FORGE_SLOT_NAME"] ?? "").trim();
  return DYN_RUNNER_RE.test(name);
}

type Table = Record<string, unknown>;

function readToml(file: string): Table | null {
  try {
    return toml.parse(fs.readFileSync(file, "utf8")) as Table;
  } catch {
    return null;
  }
}

function sub(t: unknown, ...keys: string[]): unknown {
  let cur: unknown = t;
  for (const k of keys) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Table)[k];
  }
  return cur;
}

/** What the repo's own cargo manifests/config already pin. */
export function repoCargoSettings(workspace: string | undefined): { incremental: boolean; devDebug: boolean; testDebug: boolean } {
  const out = { incremental: false, devDebug: false, testDebug: false };
  if (!workspace) return out;
  const files = [
    path.join(workspace, "Cargo.toml"),
    path.join(workspace, ".cargo", "config.toml"),
    path.join(workspace, ".cargo", "config"),
  ];
  for (const file of files) {
    const t = readToml(file);
    if (!t) continue;
    const isConfig = !file.endsWith("Cargo.toml");
    if (isConfig && sub(t, "build", "incremental") !== undefined) out.incremental = true;
    if (sub(t, "profile", "dev", "incremental") !== undefined) out.incremental = true;
    if (sub(t, "profile", "dev", "debug") !== undefined) out.devDebug = true;
    if (sub(t, "profile", "test", "debug") !== undefined) out.testDebug = true;
  }
  // [profile.test] inherits [profile.dev]: an explicit dev setting is a repo choice for both.
  if (out.devDebug) out.testDebug = true;
  return out;
}

export function resolveCiDebuginfo(
  input: string | undefined,
  env: Record<string, string | undefined>,
): CiDebuginfoResolution {
  const ignored: string[] = [];
  const raw = (input ?? "").trim().toLowerCase();
  let mode: CiDebuginfoMode = "auto";
  if (raw === "full") mode = "full";
  else if (raw && raw !== "auto") ignored.push(`ci-debuginfo=${JSON.stringify(raw)} is not auto or full; using auto`);
  const none = (note: string): CiDebuginfoResolution => ({ mode, exports: {}, notes: [note], ignored });
  if (mode === "full") return none("ci-debuginfo=full: cargo defaults kept");
  if (!isForgeDynRunner(env)) return none("auto: not a forge dyn runner, cargo defaults kept");
  const repo = repoCargoSettings(env["GITHUB_WORKSPACE"]?.trim() || undefined);
  const exports: Record<string, string> = {};
  const notes: string[] = [];
  const consider = (name: string, value: string, repoSet: boolean): void => {
    if (env[name] !== undefined && env[name] !== "") notes.push(`${name} already set in the job (${env[name]}); kept`);
    else if (repoSet) notes.push(`${name} skipped: the repo's cargo manifest/config sets it`);
    else exports[name] = value;
  };
  consider("CARGO_INCREMENTAL", "0", repo.incremental);
  consider("CARGO_PROFILE_DEV_DEBUG", LEAN_DEBUG, repo.devDebug);
  consider("CARGO_PROFILE_TEST_DEBUG", LEAN_DEBUG, repo.testDebug);
  return { mode, exports, notes, ignored };
}
