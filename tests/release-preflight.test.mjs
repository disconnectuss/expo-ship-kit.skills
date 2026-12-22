// Imported by scripts.test.mjs, which CI runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, FIXTURES, run, git, gitCopy, rulesOf, messagesOf } from "./helpers.mjs";

// A committed temp project: app.json + package.json + eas.json defaults, overridden or extended by `files`.
const project = (files = {}, { commit = true } = {}) => {
  const dir = gitCopy();
  const all = {
    "app.json": { expo: { name: "A", slug: "a", version: "1.0.0" } },
    "package.json": { dependencies: { expo: "~58.0.0" } },
    "eas.json": { cli: { appVersionSource: "remote" }, build: { production: { autoIncrement: true, environment: "production" } } },
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    if (content === undefined) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof content === "string" ? content : JSON.stringify(content));
  }
  if (commit) {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "project");
  }
  return dir;
};

test("release check reads eas.json as JSON5 and reports one it can't parse instead of ignoring it", () => {
  const json5 = run("releaseCheck", ["--json"], { cwd: project({ "eas.json": '{\n  // store builds\n  "build": { "production": { "developmentClient": true, }, },\n}\n' }) }).json;
  assert.match(messagesOf(json5, "error"), /has developmentClient: true/);
  const { status, json } = run("releaseCheck", ["--json"], { cwd: project({ "eas.json": '{ "build": { "production": { "developmentClient": true } }' }) });
  assert.equal(status, 1);
  assert.match(messagesOf(json, "error"), /eas\.json isn't valid JSON/);
  assert.doesNotMatch(messagesOf(json, "warning"), /No eas\.json/);
});

test("release check reads an app.json with a BOM and refuses an invalid one", () => {
  const bom = run("releaseCheck", ["--json"], { cwd: project({ "app.json": "﻿" + JSON.stringify({ expo: { name: "Bom", slug: "b", version: "1.0.0" } }) }) });
  assert.equal(bom.json.app, "Bom");
  const bad = run("releaseCheck", ["--json"], { cwd: project({ "app.json": '{ "expo": { "name": "A" }' }) });
  assert.equal(bad.status, 2);
  assert.match(bad.json.error, /app\.json is not valid JSON/);
});

test("release check resolves app.config.js with expo hoisted to the monorepo root", () => {
  const root = project({
    "app.json": undefined, "eas.json": undefined,
    "package.json": { name: "root", private: true },
    // exports hides package.json from require.resolve, as real packages can.
    "node_modules/expo/package.json": { name: "expo", version: "58.0.0", bin: { expo: "cli.js" }, exports: { ".": "./cli.js" } },
    "node_modules/expo/cli.js": 'console.log(JSON.stringify({ exp: { name: "Mono", slug: "m", version: "2.0.0" } }));\n',
    "node_modules/.bin/expo": '#!/bin/sh\nexec node "$(dirname "$0")/../expo/cli.js" "$@"\n',
    "node_modules/.bin/expo.cmd": '@node "%~dp0\\..\\expo\\cli.js" %*\r\n',
    "apps/mobile/package.json": { name: "mobile", dependencies: { expo: "~58.0.0" } },
    "apps/mobile/app.config.js": "module.exports = () => ({});\n",
  });
  fs.chmodSync(path.join(root, "node_modules/.bin/expo"), 0o755);
  const { status, json } = run("releaseCheck", ["--json"], { cwd: path.join(root, "apps/mobile") });
  assert.notEqual(status, 2);
  assert.equal(json.configSource, "npx expo config");
  assert.equal(json.app, "Mono");
});

test("release check finds every native image in config, including plugin options, but not web", () => {
  const cwd = project({
    "app.json": { expo: { name: "A", slug: "a", version: "1.0.0",
      android: { adaptiveIcon: { backgroundImage: "./assets/bg.png" } },
      web: { favicon: "./assets/favicon.png", splash: { image: "./assets/web-splash.png" } },
      plugins: ["expo-router", ["expo-splash-screen", { image: "./assets/splash.png", dark: { image: "./assets/splash-dark.png" } }], ["expo-notifications", { icon: "./assets/notif.png" }]] } },
  });
  const errors = messagesOf(run("releaseCheck", ["--json"], { cwd }).json, "error");
  for (const file of ["bg.png", "splash.png", "splash-dark.png", "notif.png"]) assert.match(errors, new RegExp(`assets/${file.replace(".", "\\.")}, which doesn't exist`));
  assert.doesNotMatch(errors, /web-splash|favicon/);
});

test("release check uses .easignore instead of .gitignore for what gets uploaded", () => {
  const cwd = project({
    "app.json": { expo: { name: "A", slug: "a", version: "1.0.0", icon: "./assets/icon.png", android: { googleServicesFile: "./google-services.json" } } },
    ".gitignore": "assets/icon.png\nios/\n",
    ".easignore": "google-services.json\n",
    "assets/icon.png": "png",
    "google-services.json": "{}",
    "ios/Podfile": "",
  });
  const { json } = run("releaseCheck", ["--json"], { cwd });
  const errors = messagesOf(json, "error");
  assert.doesNotMatch(errors, /icon\.png.*gitignored/);
  assert.match(errors, /google-services\.json\) is excluded by \.easignore/);
  assert.match(messagesOf(json, "warning"), /ios folder\(s\) are uploaded \(not in \.easignore\)/);
});

test("release check skips e2e, scripts and backend code in the source scan", () => {
  const cwd = project({
    "e2e/login.e2e.ts": 'const url = "http://localhost:3000";\n',
    "src/login.e2e.ts": 'const url = "http://localhost:3000";\n',
    "scripts/seed.ts": 'fetch("http://localhost:3000/seed");\n',
    "supabase/functions/hello/index.ts": 'const url = "http://127.0.0.1:54321";\n',
    "server/index.ts": 'app.listen("http://localhost:4000");\n',
  });
  const { status, json } = run("releaseCheck", ["--json"], { cwd });
  assert.equal(status, 0, messagesOf(json, "error"));
  fs.mkdirSync(path.join(cwd, "src/server"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src/server/api.ts"), 'export const api = "http://localhost:4000";\n');
  assert.match(messagesOf(run("releaseCheck", ["--json"], { cwd }).json, "error"), /src\/server\/api\.ts:1/, "a nested server/ folder is app code");
});

test("release check scans config extra and Stripe restricted keys without printing them", () => {
  const key = "rk_live_" + "a1B2c3D4e5F6g7H8";
  const cwd = project({
    "app.json": { expo: { name: "A", slug: "a", version: "1.0.0", extra: { apiUrl: "http://localhost:3000", stripeKey: key } } },
    "src/pay.ts": `export const k = "${key}";\n`,
  });
  const { stdout, json } = run("releaseCheck", ["--json"], { cwd });
  const errors = messagesOf(json, "error");
  assert.match(errors, /Local\/dev URLs in app code: app config extra/);
  assert.match(errors, /secret-looking keys: app config extra, src\/pay\.ts:1/);
  assert.ok(!stdout.includes(key));
});

test("release check warns about an existing version tag only when it isn't on HEAD", () => {
  const cwd = project();
  git(cwd, "tag", "v1.0.0");
  assert.doesNotMatch(messagesOf(run("releaseCheck", ["--json"], { cwd }).json, "warning"), /tag "v1\.0\.0" already exists/);
  git(cwd, "commit", "-q", "--allow-empty", "-m", "next");
  assert.match(messagesOf(run("releaseCheck", ["--json"], { cwd }).json, "warning"), /tag "v1\.0\.0" already exists for version 1\.0\.0/);
});

test("release check warns about committed native folders", () => {
  const { json } = run("releaseCheck", ["--json"], { cwd: project({ "ios/Podfile": "", "android/build.gradle": "" }) });
  assert.match(messagesOf(json, "warning"), /ios & android folder\(s\) are committed/);
});

test("release check flags secret-looking EXPO_PUBLIC_ names", () => {
  const { status, json } = run("releaseCheck", ["--json"], { cwd: project({ "src/ai.ts": "export const k = process.env.EXPO_PUBLIC_OPENAI_KEY;\n" }) });
  assert.equal(status, 1);
  assert.match(messagesOf(json, "error"), /EXPO_PUBLIC_OPENAI_KEY is an EXPO_PUBLIC_ variable but looks secret/);
});

test("release check rejects the nativeVersion runtime policy with remote versioning", () => {
  const cwd = project({
    "app.json": { expo: { name: "A", slug: "a", version: "1.0.0", runtimeVersion: { policy: "nativeVersion" } } },
    "package.json": { dependencies: { expo: "~58.0.0", "expo-updates": "~0.30.0" } },
  });
  assert.match(messagesOf(run("releaseCheck", ["--json"], { cwd }).json, "error"), /"nativeVersion" is not supported with remote app versioning/);
});

test("release check stops on circular eas.json extends", () => {
  const cwd = project({ "eas.json": { cli: { appVersionSource: "remote" }, build: { production: { extends: "base" }, base: { extends: "production" } } } });
  const { status, json } = run("releaseCheck", ["--json"], { cwd, timeout: 20_000 });
  assert.equal(status, 1);
  assert.match(messagesOf(json, "error"), /Circular "extends"/);
});
