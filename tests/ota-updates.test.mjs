// Imported by scripts.test.mjs, which CI runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, FIXTURES, run, git, gitCopy, rulesOf, messagesOf } from "./helpers.mjs";

// A temp repo with app.json + package.json committed and tagged v1.0.0 as the store build.
const otaRepo = (expo = {}, dir = gitCopy()) => {
  fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify({ expo: { name: "a", slug: "a", runtimeVersion: { policy: "fingerprint" }, ...expo } }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { expo: "~58.0.0" } }));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "store build");
  git(dir, "tag", "v1.0.0");
  return dir;
};
const write = (dir, rel, body = "x") => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};

test("ota-or-build: native sources anywhere need a build, unknown files need a check, JS and docs stay OTA", () => {
  const dir = otaRepo();
  write(dir, "src/a.ts");
  write(dir, "README.md");
  assert.equal(run("otaOrBuild", ["--json"], { cwd: dir }).json.verdict, "ota");
  write(dir, "data/model.bin");
  const unknown = run("otaOrBuild", ["--json"], { cwd: dir });
  assert.equal(unknown.json.verdict, "unsure");
  assert.match(unknown.json.unsure.join(), /data\/model\.bin — not recognised/);
  write(dir, "packages/x/ios/A.swift");
  write(dir, "packages/y/CMakeLists.txt");
  const nativeSrc = run("otaOrBuild", ["--json"], { cwd: dir });
  assert.equal(nativeSrc.status, 1);
  assert.match(nativeSrc.json.native.join(), /packages\/x\/ios\/A\.swift/);
  assert.match(nativeSrc.json.native.join(), /packages\/y\/CMakeLists\.txt/);
});

test("ota-or-build: a file moved out of ios/ and non-ASCII names still count as native", () => {
  const dir = otaRepo({}, (() => {
    const d = gitCopy();
    write(d, "ios/Gen.ts");
    return d;
  })());
  git(dir, "mv", "ios/Gen.ts", "Gen.ts");
  git(dir, "commit", "-q", "-m", "move");
  const moved = run("otaOrBuild", ["--json", "--head", "HEAD"], { cwd: dir });
  assert.equal(moved.json.verdict, "build");
  assert.match(moved.json.native.join(), /ios\/Gen\.ts/);
  write(dir, "ios/Ünïcødé.plist");
  const untracked = run("otaOrBuild", ["--json"], { cwd: dir });
  assert.match(untracked.json.native.join(), /ios\/Ünïcødé\.plist/);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "unicode");
  assert.match(run("otaOrBuild", ["--json", "--head", "HEAD"], { cwd: dir }).json.native.join(), /ios\/Ünïcødé\.plist/);
});

test("ota-or-build: a version bump is a new runtime under the nativeVersion policy", () => {
  const dir = otaRepo({ version: "1.0.0", runtimeVersion: { policy: "nativeVersion" } });
  fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify({ expo: { name: "a", slug: "a", version: "1.0.1", runtimeVersion: { policy: "nativeVersion" } } }));
  const { status, json } = run("otaOrBuild", ["--json"], { cwd: dir });
  assert.equal(status, 1);
  assert.match(json.native.join(), /nativeVersion policy/);
});

test("ota-or-build: --head is validated like --base", () => {
  const dir = otaRepo();
  for (const head of ["--json", "no-such-ref"]) {
    const { status, json } = run("otaOrBuild", ["--head", head, "--json"], { cwd: dir });
    assert.equal(status, 2, head);
    assert.match(json?.error ?? "", /Unknown --head ref/, head);
  }
  assert.equal(run("otaOrBuild", ["--json", "--head"], { cwd: dir }).status, 2, "--head without a value");
});

test("ota-or-build: every icon/image in the config is native (android.icon, plugin options), not web", () => {
  const dir = otaRepo({
    android: { icon: "./assets/android-icon.png" }, web: { favicon: "./assets/favicon.png", icon: "./assets/web-icon.png" },
    plugins: [["expo-notifications", { icon: "./assets/notif.png" }], ["expo-splash-screen", { image: "./assets/splash.png" }]],
  });
  for (const f of ["android-icon", "notif", "splash", "web-icon"]) write(dir, `assets/${f}.png`);
  const { json } = run("otaOrBuild", ["--json"], { cwd: dir });
  const nativeAssets = json.native.join();
  for (const f of ["android-icon", "notif", "splash"]) assert.match(nativeAssets, new RegExp(`assets/${f}\\.png`));
  assert.doesNotMatch(nativeAssets, /web-icon/);
});

test("ota-or-build: images are unsure when only a dynamic app.config exists", () => {
  const dir = gitCopy();
  write(dir, "app.config.js", "module.exports = { name: 'a', icon: './assets/icon.png' };\n");
  write(dir, "package.json", JSON.stringify({ dependencies: { expo: "~58.0.0" } }));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "store build");
  write(dir, "assets/icon.png");
  const { status, json } = run("otaOrBuild", ["--json", "--base", "HEAD"], { cwd: dir });
  assert.equal(status, 3);
  assert.match(json.unsure.join(), /assets\/icon\.png/);
});

test("ota-or-build: native packages hoisted to a monorepo root are detected", () => {
  const repo = gitCopy();
  const app = path.join(repo, "apps", "m");
  write(app, "package.json", JSON.stringify({ dependencies: { expo: "~58.0.0" } }));
  write(app, "app.json", JSON.stringify({ expo: { name: "a", runtimeVersion: { policy: "fingerprint" } } }));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "store build");
  write(repo, "node_modules/some-native-lib/package.json", JSON.stringify({ name: "some-native-lib" }));
  fs.mkdirSync(path.join(repo, "node_modules/some-native-lib/ios"));
  write(repo, ".gitignore", "node_modules\n");
  write(app, "package.json", JSON.stringify({ dependencies: { expo: "~58.0.0", "some-native-lib": "1.0.0" } }));
  const { status, json } = run("otaOrBuild", ["--json", "--base", "HEAD", "--project", app], { cwd: repo });
  assert.equal(status, 1);
  assert.match(json.native.join(), /some-native-lib .* package contains native code/);
});

test("ota-or-build: app.json with a BOM is read; an invalid one is unsure, not a false native change", () => {
  const dir = otaRepo({ version: "1.0.0" });
  const config = { expo: { name: "a", slug: "a", version: "1.0.1", runtimeVersion: { policy: "fingerprint" } } };
  fs.writeFileSync(path.join(dir, "app.json"), "﻿" + JSON.stringify(config));
  assert.equal(run("otaOrBuild", ["--json"], { cwd: dir }).json.verdict, "ota");
  // Expo reads app.json as JSON5, so comments and trailing commas are a valid file, not a reason to verify.
  fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify(config).replace("{", "{ // app config\n").replace(/}}$/, "},}"));
  assert.equal(run("otaOrBuild", ["--json"], { cwd: dir }).json.verdict, "ota");
  fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify(config) + ",");
  const broken = run("otaOrBuild", ["--json"], { cwd: dir });
  assert.equal(broken.json.verdict, "unsure");
  assert.match(broken.json.unsure.join(), /app\.json couldn't be parsed/);
});
