// Shared helpers for the script tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SCRIPTS = {
  reviewGuard: "skills/app-store-review-guard/scripts/preflight.mjs",
  releaseCheck: "skills/expo-release-preflight/scripts/release-check.mjs",
  easConfig: "skills/eas-build-submit/scripts/check-eas-config.mjs",
  buildLog: "skills/eas-build-submit/scripts/diagnose-build-log.mjs",
  otaOrBuild: "skills/expo-ota-updates/scripts/ota-or-build.mjs",
  deepLinks: "skills/expo-deep-links/scripts/check-links.mjs",
};
export const FIXTURES = {
  risky: "evals/audit-flags-risky-expo-project/files",
  configTraps: "evals/release-preflight-finds-config-traps/files",
  clean: "evals/audit-clean-expo-project/files",
};

export const run = (script, args, { cwd, input, nodeArgs = [], env, timeout } = {}) => {
  const r = spawnSync(process.execPath, [...nodeArgs, path.join(repoRoot, SCRIPTS[script]), ...args], {
    cwd, input, encoding: "utf8", env: env && { ...process.env, ...env }, timeout,
  });
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { status: r.status, stdout: r.stdout, json };
};

export const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=test", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

// A temp copy in its own git repo, so results don't depend on this repo's tags or dirty state.
export const gitCopy = (fixture) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expo-ship-kit-"));
  if (fixture) fs.cpSync(path.join(repoRoot, FIXTURES[fixture]), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "base");
  return dir;
};

export const rulesOf = (json, severity) => json.findings.filter((f) => f.severity === severity).map((f) => f.rule ?? f.area);
export const messagesOf = (json, severity) => json.findings.filter((f) => f.severity === severity).map((f) => f.message).join("\n");
