// forge-ci/gh-runner#1459: lean cargo output on forge dyn runners.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isForgeDynRunner, repoCargoSettings, resolveCiDebuginfo } from "../src/lib/ci-debuginfo.js";

const DYN = { RUNNER_NAME: "dell-jw22zc3-dyn-fastled-1" };
const LEAN = {
  CARGO_INCREMENTAL: "0",
  CARGO_PROFILE_DEV_DEBUG: "line-tables-only",
  CARGO_PROFILE_TEST_DEBUG: "line-tables-only",
};

function workspace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-soldr-debuginfo-"));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

test("only dell dyn runner names match", () => {
  assert.equal(isForgeDynRunner(DYN), true);
  assert.equal(isForgeDynRunner({ FORGE_SLOT_NAME: "dell-fsx3mn2-dyn-obs-rust-12" }), true);
  assert.equal(isForgeDynRunner({ RUNNER_NAME: "dell-jw22zc3-3" }), false);
  assert.equal(isForgeDynRunner({ RUNNER_NAME: "GitHub Actions 7" }), false);
  assert.equal(isForgeDynRunner({ RUNNER_NAME: "other-dyn-x-1" }), false);
  assert.equal(isForgeDynRunner({}), false);
});

test("auto on a dyn runner exports all three", () => {
  const r = resolveCiDebuginfo("auto", DYN);
  assert.deepEqual(r.exports, LEAN);
  assert.deepEqual(resolveCiDebuginfo("", DYN).exports, LEAN);
});

test("nothing is exported off dyn runners or with full", () => {
  assert.deepEqual(resolveCiDebuginfo("auto", { RUNNER_NAME: "GitHub Actions 7" }).exports, {});
  assert.deepEqual(resolveCiDebuginfo("full", DYN).exports, {});
  assert.deepEqual(resolveCiDebuginfo(" FULL ", DYN).exports, {});
});

test("an invalid value is noted and treated as auto", () => {
  const r = resolveCiDebuginfo("tiny", DYN);
  assert.equal(r.ignored.length, 1);
  assert.deepEqual(r.exports, LEAN);
});

test("job env values are never overridden", () => {
  const r = resolveCiDebuginfo("auto", { ...DYN, CARGO_INCREMENTAL: "1", CARGO_PROFILE_DEV_DEBUG: "2" });
  assert.deepEqual(r.exports, { CARGO_PROFILE_TEST_DEBUG: "line-tables-only" });
  assert.ok(r.notes.some((n) => n.startsWith("CARGO_INCREMENTAL already set")));
});

test("an explicitly empty job value counts as unset", () => {
  assert.deepEqual(resolveCiDebuginfo("auto", { ...DYN, CARGO_INCREMENTAL: "" }).exports, LEAN);
});

test("repo Cargo.toml profile settings are respected", () => {
  const ws = workspace({ "Cargo.toml": "[package]\nname='x'\n[profile.dev]\ndebug = 2\nincremental = true\n" });
  assert.deepEqual(repoCargoSettings(ws), { incremental: true, devDebug: true, testDebug: true });
  assert.deepEqual(resolveCiDebuginfo("auto", { ...DYN, GITHUB_WORKSPACE: ws }).exports, {});
});

test("repo test-only debug keeps dev lean", () => {
  const ws = workspace({ "Cargo.toml": "[profile.test]\ndebug = 1\n" });
  assert.deepEqual(resolveCiDebuginfo("auto", { ...DYN, GITHUB_WORKSPACE: ws }).exports, {
    CARGO_INCREMENTAL: "0",
    CARGO_PROFILE_DEV_DEBUG: "line-tables-only",
  });
});

test("cargo config build.incremental is respected; release profile is not", () => {
  const ws = workspace({
    ".cargo/config.toml": "[build]\nincremental = true\n",
    "Cargo.toml": "[profile.release]\ndebug = 2\n",
  });
  assert.deepEqual(resolveCiDebuginfo("auto", { ...DYN, GITHUB_WORKSPACE: ws }).exports, {
    CARGO_PROFILE_DEV_DEBUG: "line-tables-only",
    CARGO_PROFILE_TEST_DEBUG: "line-tables-only",
  });
});

test("unreadable or missing manifests do not matter", () => {
  const ws = workspace({ "Cargo.toml": "not = [valid" });
  assert.deepEqual(resolveCiDebuginfo("auto", { ...DYN, GITHUB_WORKSPACE: ws }).exports, LEAN);
  assert.deepEqual(resolveCiDebuginfo("auto", { ...DYN, GITHUB_WORKSPACE: "/nonexistent-ws" }).exports, LEAN);
});
