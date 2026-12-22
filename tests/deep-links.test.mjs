// Imported by scripts.test.mjs, which CI runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, FIXTURES, run, git, gitCopy, rulesOf, messagesOf } from "./helpers.mjs";

const FINGERPRINT = Array(32).fill("AB").join(":");
// A project with links on `hosts` (pathPrefix on Android, if given) and local AASA / assetlinks files.
const linkProject = ({ hosts = ["t.example"], pathPrefix, aasaDetails, appJson, eas } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expo-ship-kit-"));
  fs.writeFileSync(path.join(dir, "app.json"), appJson ?? JSON.stringify({ expo: {
    name: "t", scheme: "t",
    ios: { bundleIdentifier: "com.t.app", associatedDomains: hosts.map((h) => `applinks:${h}`) },
    android: { package: "com.t.app", intentFilters: [{ action: "VIEW", autoVerify: true, category: ["BROWSABLE", "DEFAULT"],
      data: hosts.map((host) => ({ scheme: "https", host, ...(pathPrefix && { pathPrefix: typeof pathPrefix === "function" ? pathPrefix(host) : pathPrefix }) })) }] },
  } }));
  if (eas !== undefined) fs.writeFileSync(path.join(dir, "eas.json"), eas);
  fs.writeFileSync(path.join(dir, "aasa"), JSON.stringify({ applinks: { details: aasaDetails ?? [{ appIDs: ["ABCDE12345.com.t.app"], components: [{ "/": "/*" }] }] } }));
  fs.writeFileSync(path.join(dir, "assetlinks.json"), JSON.stringify([{ relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: "com.t.app", sha256_cert_fingerprints: [FINGERPRINT] } }]));
  return dir;
};
const localArgs = ["--json", "--offline", "--team-id", "ABCDE12345", "--aasa", "aasa", "--assetlinks", "assetlinks.json"];

test("deep links: app.json and eas.json that aren't valid JSON", () => {
  let { status, json } = run("deepLinks", ["--json", "--offline"], { cwd: linkProject({ appJson: "{ nope" }) });
  assert.equal(status, 2);
  assert.match(json.error, /app\.json is not valid JSON/);

  ({ status, json } = run("deepLinks", localArgs, { cwd: linkProject({ appJson: "﻿" + JSON.stringify({ expo: { name: "bom", scheme: "t" } }) }) }));
  assert.equal(status, 0, "a UTF-8 BOM (Windows editors) is not an error");
  assert.equal(json.configSource, "app.json");

  ({ json } = run("deepLinks", ["--json", "--offline"], { cwd: linkProject({ eas: "{ nope" }) }));
  assert.match(messagesOf(json, "warning"), /Team ID couldn't be read/);
  assert.equal(json.teamId, null);
});

// The fake expo CLI is a shebang script in node_modules/.bin, which Windows can't run.
test("deep links: uses expo hoisted to a monorepo root", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "expo-ship-kit-"));
  const app = path.join(root, "apps", "app");
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "expo"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", ".bin"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ private: true, workspaces: ["apps/*"] }));
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "app" }));
  fs.writeFileSync(path.join(app, "app.config.js"), "module.exports = {};");
  fs.writeFileSync(path.join(root, "node_modules", "expo", "package.json"), JSON.stringify({ name: "expo", version: "52.0.0", bin: { expo: "cli" } }));
  fs.writeFileSync(path.join(root, "node_modules", ".bin", "expo"), `#!/usr/bin/env node\nconsole.log(JSON.stringify({ exp: { name: "resolved", scheme: "t" } }));\n`, { mode: 0o755 });
  const { status, json } = run("deepLinks", ["--json", "--offline"], { cwd: app });
  assert.equal(status, 0, json?.error);
  assert.equal(json.configSource, "npx expo config");
});

test("deep links: --sha256 with an empty value can't run", () => {
  const dir = linkProject();
  for (const args of [[...localArgs, "--sha256", ""], [...localArgs, "--sha256"], ["--sha256", "--json", "--offline"]]) {
    const { status, json } = run("deepLinks", [...args, "--json"], { cwd: dir });
    assert.equal(status, 2, args.join(" "));
    assert.match(json.error, /empty fingerprint/);
  }
  const { status, json } = run("deepLinks", [...localArgs, "--team-id", "", "--json"], { cwd: dir });
  assert.equal(status, 2);
  assert.match(json.error, /--team-id was given an empty value/);
});

test("deep links: AASA entry shapes", () => {
  const check = (aasaDetails, opts) => run("deepLinks", [...localArgs, "--sha256", FINGERPRINT], { cwd: linkProject({ aasaDetails, pathPrefix: "/p", ...opts }) });

  let { status, json } = check([{ appIDs: "ABCDE12345.com.t.app", components: [{ "/": "/*" }] }]);
  assert.equal(status, 0, messagesOf(json, "error"));
  assert.match(messagesOf(json, "warning"), /appIDs is a string \("ABCDE12345\.com\.t\.app"\); Apple expects an array/);

  ({ status, json } = check([{ appID: "ABCDE12345.com.t.app", paths: ["NOT /p/*", "*"] }]));
  assert.equal(status, 0, "legacy singular appID is accepted");
  assert.match(messagesOf(json, "warning"), /No component matches \/p\/1/, 'a legacy "NOT " path excludes');
  ({ json } = check([{ appID: "ABCDE12345.com.t.app", paths: ["NOT /q/*", "/p/*"] }]));
  assert.equal(json.counts.warning, 0, messagesOf(json, "warning"));

  ({ json } = check([{ appIDs: ["ABCDE12345.com.t.app"], components: [{ "/": "/?/*" }] }]));
  assert.equal(json.counts.warning, 0, '"?" matches one character');
  ({ json } = check([{ appIDs: ["ABCDE12345.com.t.app"], components: [{ "/": "/??/*" }] }]));
  assert.match(messagesOf(json, "warning"), /No component matches \/p\/1/, '"?" matches exactly one character');

  ({ json } = check([{ appIDs: ["ABCDE12345.com.t.app"], components: [{ "/": "/p/*", "?": { preview: "1" }, exclude: true }, { "/": "/p/*", "#": "nope", exclude: true }, { "/": "/*" }] }]));
  assert.equal(json.counts.warning, 0, `rules that need a query or fragment don't match a plain path: ${messagesOf(json, "warning")}`);
});

test("deep links: one local file is checked once for every host", () => {
  const dir = linkProject({ hosts: ["t.example", "www.t.example"], pathPrefix: (host) => (host === "t.example" ? "/p" : "/q"),
    aasaDetails: [{ appIDs: ["ZZZZZ99999.com.t.app"], components: [{ "/": "/p/*" }] }] });
  const { json } = run("deepLinks", localArgs, { cwd: dir });
  assert.equal((messagesOf(json, "error").match(/No entry for/g) ?? []).length, 1, messagesOf(json, "error"));
  const warnings = messagesOf(json, "warning");
  assert.equal((warnings.match(/No component matches/g) ?? []).length, 1, warnings);
  assert.match(warnings, /No component matches \/q\/1/, "each host's paths are still checked");

  const samePaths = linkProject({ hosts: ["t.example", "www.t.example"], pathPrefix: "/q", aasaDetails: [{ appIDs: ["ABCDE12345.com.t.app"], components: [{ "/": "/p/*" }] }] });
  assert.equal(run("deepLinks", localArgs, { cwd: samePaths }).json.counts.warning, 1, "the same path on two hosts is one finding");
});

test("deep links: wildcard hosts and catch-all vercel redirects", () => {
  const dir = linkProject({ hosts: ["*.t.example", "t.example"] });
  fs.writeFileSync(path.join(dir, "vercel.json"), JSON.stringify({ redirects: [
    { source: "/:path(.*)", has: [{ type: "host", value: "t.example" }], destination: "https://www.t.example/:path" },
    { source: "/:path*", has: [{ type: "host", value: "t.example" }], destination: "https://www.t.example/:path*" },
    { source: "/:path((?!\\.well-known).*)", has: [{ type: "host", value: "t.example" }], destination: "https://www.t.example/:path" },
  ] }));
  const { json } = run("deepLinks", localArgs, { cwd: dir });
  const redirects = json.findings.filter((f) => /Redirects t\.example/.test(f.message)).map((f) => f.where);
  assert.deepEqual(redirects, ["vercel.json redirects[0]", "vercel.json redirects[1]"]);
  assert.ok(json.findings.some((f) => f.severity === "info" && f.where === "*.t.example" && /Wildcard host/.test(f.message)));
  assert.equal(json.findings.filter((f) => /No entry for/.test(f.message)).length, 0, "the wildcard host isn't checked against the file");
});
