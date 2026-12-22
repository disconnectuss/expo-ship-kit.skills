// Imported by scripts.test.mjs, which CI runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, FIXTURES, run, git, gitCopy, rulesOf, messagesOf } from "./helpers.mjs";

const easCheck = (eas, files = {}, dir = gitCopy()) => {
  fs.writeFileSync(path.join(dir, "eas.json"), typeof eas === "string" ? eas : JSON.stringify(eas));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return run("easConfig", ["--json"], { cwd: dir });
};
const allMessages = (json) => json.findings.map((f) => `${f.severity} ${f.where}: ${f.message}`).join("\n");

test("eas config check: malformed eas.json is reported, not a crash", () => {
  for (const body of ["null", "[]", "{ \"build\": {}"]) {
    const r = easCheck(body);
    assert.equal(r.status, 2, body);
    assert.match(r.json.error, /eas\.json is not valid JSON/);
  }
  const nullProfile = easCheck({ build: { production: null }, submit: { production: "x" } });
  assert.equal(nullProfile.status, 1);
  assert.match(allMessages(nullProfile.json), /error build\.production: Profile isn't an object/);
  assert.match(allMessages(nullProfile.json), /error submit\.production: Profile isn't an object/);
  assert.equal(easCheck("﻿" + JSON.stringify({ cli: { appVersionSource: "remote" }, build: { production: {} } })).status, 0, "a BOM is valid");
  assert.equal(easCheck('{ /* EAS reads JSON5 */ "cli": { "appVersionSource": "remote" }, "build": { "production": {}, }, }').status, 0, "comments and trailing commas are valid");
});

test("eas config check: production rules follow extends and only apply to the profile named production", () => {
  const extended = easCheck({ build: { base: { developmentClient: true, android: { buildType: "apk" } }, production: { extends: "base" } } });
  assert.match(messagesOf(extended.json, "error"), /development client/);
  assert.match(messagesOf(extended.json, "error"), /builds an APK/);
  const cycle = easCheck({ build: { production: { extends: "base" }, base: { extends: "production" } } });
  assert.ok(cycle.json, "an extends cycle must not hang or crash");
  const preprod = easCheck({ build: { preprod: { developmentClient: true, distribution: "internal", android: { buildType: "apk" } }, production: {} } });
  assert.equal(preprod.json.counts.error, 0, messagesOf(preprod.json, "error"));
});

test("eas config check: EXPO_PUBLIC_ env keys are public by design", () => {
  const r = easCheck({ build: { production: { env: { EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN: "pk.x", SENTRY_AUTH_TOKEN: "x" } } } });
  const errors = messagesOf(r.json, "error");
  assert.match(errors, /secret-looking keys \(SENTRY_AUTH_TOKEN\)/);
});

test("eas config check: credential files in and out of the repo", () => {
  const dir = gitCopy();
  fs.writeFileSync(path.join(dir, "play.json"), "{}");
  git(dir, "add", "play.json");
  git(dir, "commit", "-q", "-m", "oops");
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "expo-ship-kit-")), "AuthKey.p8");
  fs.writeFileSync(outside, "key");
  const r = easCheck({ build: { production: {} }, submit: { production: { android: { serviceAccountKeyPath: "./play.json" }, ios: { ascAppId: "1", ascApiKeyPath: outside, ascApiKeyId: "K", ascApiKeyIssuerId: "I" } } } }, { "untracked.p8": "k" }, dir);
  assert.match(messagesOf(r.json, "error"), /\.\/play\.json \(serviceAccountKeyPath\) is committed to git/);
  assert.doesNotMatch(allMessages(r.json), /isn't gitignored/, "a path outside the repo can't be checked with git");
  const untracked = easCheck({ build: { production: {} }, submit: { production: { ios: { ascAppId: "1", ascApiKeyPath: "./untracked.p8", ascApiKeyId: "K", ascApiKeyIssuerId: "I" } } } }, {}, dir);
  assert.match(messagesOf(untracked.json, "warning"), /\.\/untracked\.p8 isn't gitignored/);
});

test("eas config check: submit releaseStatus / rollout and workflow profile references", () => {
  const r = easCheck(
    { build: { production: {} }, submit: { production: { android: { releaseStatus: "live" } }, staged: { android: { releaseStatus: "completed", rollout: 10 } } } },
    { ".eas/workflows/ship.yml": "jobs:\n  build:\n    type: build\n    params:\n      profile: production\n  submit:\n    type: submit\n    params:\n      profile: 'store'\n" }
  );
  const errors = messagesOf(r.json, "error");
  assert.match(errors, /releaseStatus "live" is invalid/);
  assert.match(errors, /rollout is set but releaseStatus isn't inProgress/);
  assert.match(errors, /rollout 10 must be a fraction/);
  assert.match(errors, /ship\.yml references profile "store", which isn't in eas\.json/);
  assert.doesNotMatch(errors, /profile "production"/);
});

test("both scripts agree on which iOS build images are too old", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expo-ship-kit-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { expo: "~58.0.0" } }));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "t", version: "1.0.0", ios: { bundleIdentifier: "t.t" } }));
  const TOO_OLD = ["sdk-39", "sdk-53", "SDK-52", "macos-sonoma-14.5-xcode-15.4", "Macos-Sonoma-14.5-Xcode-15.4", "macos-sequoia-15.5-xcode-16.4"];
  for (const image of [...TOO_OLD, "sdk-54", "sdk-58", "macos-sequoia-15.6-xcode-26.0", "latest", "auto", "default"]) {
    fs.writeFileSync(path.join(dir, "eas.json"), JSON.stringify({ build: { production: { ios: { image } } } }));
    const easConfig = /Xcode < 26/.test(messagesOf(run("easConfig", ["--json"], { cwd: dir }).json, "error"));
    const reviewGuard = rulesOf(run("reviewGuard", ["--json", "--config", "config.json", "--no-source-scan"], { cwd: dir }).json, "error").includes("Upload: SDK minimum");
    assert.equal(easConfig, reviewGuard, `the scripts disagree on "${image}"`);
    assert.equal(easConfig, TOO_OLD.includes(image), image);
  }
});
