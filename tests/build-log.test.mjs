// Imported by scripts.test.mjs, which CI runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, FIXTURES, run, git, gitCopy, rulesOf, messagesOf } from "./helpers.mjs";

test("build log: .json syntax errors aren't a JS bundle failure, but Metro's are", () => {
  const ids = (line) => run("buildLog", ["-", "--json"], { input: line + "\n" }).json.matches.map((m) => m.id);
  assert.ok(!ids("SyntaxError: Unexpected token } in JSON at position 12 while parsing /home/expo/workingdir/build/app.json").includes("js-bundle"));
  assert.ok(ids("SyntaxError: /home/expo/workingdir/build/src/App.tsx: Unexpected token (12:4)").includes("js-bundle"));
});

test("build log: fixes that change the binary say rebuild, others say resubmit", () => {
  const next = (id) => run("buildLog", ["-", "--json"], { input: { "play-apk": "APKs are not allowed for this application.", "ios-icon-alpha": "ERROR ITMS-90717: Invalid App Store Icon.", "play-permission": "Google Api Error: The caller does not have permission" }[id] + "\n" }).json.matches.find((m) => m.id === id).next;
  assert.match(next("play-apk"), /^Rebuild/);
  assert.match(next("ios-icon-alpha"), /^Rebuild/);
  assert.match(next("play-permission"), /^Resubmit the same build/);
});

test("build log: unreadable log with --json prints a JSON error", () => {
  const { status, json } = run("buildLog", ["does-not-exist.log", "--json"]);
  assert.equal(status, 2);
  assert.match(json.error, /can't read does-not-exist\.log/);
});
