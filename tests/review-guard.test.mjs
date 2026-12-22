// Imported by scripts.test.mjs, which CI runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, FIXTURES, run, git, gitCopy, rulesOf, messagesOf } from "./helpers.mjs";

// A temp project from { relativePath: contents }; objects are written as JSON.
const project = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expo-ship-kit-"));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === "string" ? body : JSON.stringify(body));
  }
  return dir;
};
const appConfig = (extra = {}) => ({ name: "t", version: "1.0.0", ios: { bundleIdentifier: "t.t", buildNumber: "1" }, android: { package: "t.t", versionCode: 1 }, ...extra });
const audit = (files, args = []) => run("reviewGuard", ["--json", "--config", "config.json", ...args], { cwd: project({ "config.json": appConfig(), ...files }) }).json;
const summary = (json) => json.findings.map((f) => `${f.severity} ${f.rule}: ${f.message} ${f.fix ?? ""}`).join("\n");

test("review guard never falls back to app.json when app.config.* can't be resolved", () => {
  const files = { "app.json": { expo: appConfig() }, "app.config.js": "module.exports = ({ config }) => config;", "package.json": { dependencies: { expo: "~58.0.0" } } };
  const missing = run("reviewGuard", ["--json"], { cwd: project(files) });
  assert.equal(missing.status, 2);
  assert.match(missing.json.error, /app\.config\.js but could not resolve it\. Run `npm install`/);
  // Hoisted monorepo install: expo resolves from a parent node_modules, so the failure is `npx expo config` itself.
  const mono = project({ "node_modules/expo/package.json": { name: "expo", version: "58.0.0" } });
  fs.cpSync(project(files), path.join(mono, "apps", "app"), { recursive: true });
  const hoisted = run("reviewGuard", ["--json"], { cwd: path.join(mono, "apps", "app") });
  assert.equal(hoisted.status, 2);
  assert.match(hoisted.json.error, /`npx expo config` failed/);
});

test("review guard tells a malformed app.json / eas.json from a missing one", () => {
  const badApp = run("reviewGuard", ["--json"], { cwd: project({ "app.json": '{ "expo": { "name": "t" }' }) });
  assert.equal(badApp.status, 2);
  assert.match(badApp.json.error, /app\.json is not valid JSON/);
  const bom = run("reviewGuard", ["--json", "--no-source-scan"], { cwd: project({ "app.json": "﻿" + JSON.stringify({ expo: appConfig() }) }) });
  assert.equal(bom.json.configSource, "app.json");
  const json = audit({ "eas.json": '{ "build": { "production": {} }' }, ["--no-source-scan"]);
  assert.match(messagesOf(json, "error"), /eas\.json isn't valid JSON/);
  assert.doesNotMatch(summary(json), /No eas\.json found/);
  // EAS and Expo read these files as JSON5: comments and trailing commas are fine.
  const json5 = audit({ "eas.json": '{\n  // store builds\n  "build": { "production": { "developmentClient": true, }, },\n}' }, ["--no-source-scan"]);
  assert.doesNotMatch(messagesOf(json5, "error"), /isn't valid JSON/);
  assert.ok(rulesOf(json5, "error").includes("2.1 / Play quality"), "the production profile is still checked");
});

test("review guard resolves the production profile's extends chain", () => {
  const eas = { build: { base: { developmentClient: true, distribution: "internal", ios: { image: "sdk-52" } }, production: { extends: "base", env: { A: "1" } } } };
  const errors = rulesOf(audit({ "eas.json": eas }, ["--no-source-scan"]), "error");
  for (const rule of ["2.1 / Play quality", "EAS", "Upload: SDK minimum"]) assert.ok(errors.includes(rule), `missing error ${rule}`);
  const cycle = { build: { production: { extends: "base" }, base: { extends: "production" } } };
  assert.ok(audit({ "eas.json": cycle }, ["--no-source-scan"]), "an extends cycle must not hang or crash");
});

test("review guard ratings rule only fires on requests for a specific rating", () => {
  const ratings = (text) => rulesOf(audit({ "src/a.ts": `export const a = ${JSON.stringify(text)};` }), "error").includes("5.6.1 / 3.2.2(x) Ratings");
  for (const text of ["Rated 4.5 stars by our users", "Book 5-star hotels", "4.5 yıldız verdi"]) assert.equal(ratings(text), false, text);
  for (const text of ["Rate us 5 stars!", "Give us five stars", "Leave a 5-star review", "Bize 5 yıldız verin"]) assert.equal(ratings(text), true, text);
});

test("review guard source scans: account deletion wording and EXPO_PUBLIC_ secrets", () => {
  for (const text of ["Delete your account", "closeAccount()"]) {
    const json = audit({ "package.json": { dependencies: { expo: "~58.0.0", firebase: "^11.0.0" } }, "src/a.ts": `export const a = ${JSON.stringify(text)};` });
    assert.ok(!rulesOf(json, "error").includes("5.1.1(v) / Play User Data"), text);
  }
  const leaks = (name) => rulesOf(audit({ "src/a.ts": `export const a = process.env.${name};` }), "error").includes("1.6 Data security");
  for (const name of ["EXPO_PUBLIC_OPENAI_PROXY_URL", "EXPO_PUBLIC_GEMINI_MODEL", "EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY"]) assert.equal(leaks(name), false, name);
  for (const name of ["EXPO_PUBLIC_OPENAI_API_KEY", "EXPO_PUBLIC_GEMINI_TOKEN", "EXPO_PUBLIC_STRIPE_SECRET_KEY", "EXPO_PUBLIC_CLIENT_SECRET"]) assert.equal(leaks(name), true, name);
});

test("review guard reads AdMob app IDs from the root of app.json", () => {
  const dir = project({
    "package.json": { dependencies: { expo: "~58.0.0", "react-native-google-mobile-ads": "^15.0.0", "expo-tracking-transparency": "~6.0.0" } },
    "app.json": { expo: appConfig(), "react-native-google-mobile-ads": { android_app_id: "ca-app-pub-1~1", ios_app_id: "ca-app-pub-1~2" } },
  });
  const { json } = run("reviewGuard", ["--json", "--no-source-scan"], { cwd: dir });
  assert.equal(json.configSource, "app.json");
  assert.ok(!rulesOf(json, "error").includes("2.1 Crash on launch"), messagesOf(json, "error"));
});

test("review guard permission strings: examples per permission, shared plist keys, word-bounded generic words", () => {
  const deps = { "package.json": { dependencies: { expo: "~58.0.0", "expo-camera": "~58.0.0", "expo-image-picker": "~58.0.0" } } };
  const generic = "Allow $(PRODUCT_NAME) to access it";
  const plugins = [["expo-camera", { cameraPermission: "Scan the QR code on a charging station to start.", microphonePermission: generic }], ["expo-image-picker", { photosPermission: generic }]];
  const all = summary(audit({ ...deps, "config.json": appConfig({ plugins }) }, ["--no-source-scan"]));
  assert.match(all, /expo-camera → microphonePermission looks generic.*Record voice notes/);
  assert.match(all, /expo-image-picker → photosPermission looks generic.*Choose a photo of your receipt/);
  assert.doesNotMatch(all, /expo-image-picker is installed but NSCameraUsageDescription/, "expo-camera's cameraPermission already sets it");
  const mastodon = summary(audit({ "config.json": appConfig({ ios: { bundleIdentifier: "t.t", buildNumber: "1", infoPlist: { NSPhotoLibraryUsageDescription: "Share your photos to Mastodon with a caption." } } }) }, ["--no-source-scan"]));
  assert.doesNotMatch(mastodon, /looks generic/);
});
