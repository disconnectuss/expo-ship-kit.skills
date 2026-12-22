#!/usr/bin/env node
// expo-ota-updates / ota-or-build.mjs
// Decide whether the changes between two git refs can ship as an EAS Update (OTA) or need a new
// store build. Heuristic and explainable; confirm with `eas fingerprint:compare` when in doubt.
// Zero dependencies. Node 18+, git.
//
// Usage:
//   node ota-or-build.mjs [--base <ref>] [--head <ref>] [--project <dir>] [--json]
//   --base defaults to the latest tag reachable from HEAD; with no tags, pass it explicitly.
//   --head defaults to the working tree (uncommitted changes included).
// Exit codes: 0 = OTA is fine, 1 = needs a build, 3 = unsure (verify with fingerprint), 2 = could not run.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const projectDir = path.resolve(opt("--project") ?? process.cwd());
const asJson = args.includes("--json");

const git = (...a) => {
  const r = spawnSync("git", a, { cwd: projectDir, encoding: "utf8" });
  return r.status === 0 ? r.stdout : undefined;
};
const fail = (m) => {
  if (asJson) console.log(JSON.stringify({ error: m }));
  else console.error(`ota-or-build: ${m}`);
  process.exit(2);
};
if (git("rev-parse", "--is-inside-work-tree")?.trim() !== "true") fail("Not a git repository.");

const head = opt("--head");
let base = opt("--base");
// Guessing origin/main or HEAD~1 could hide a native change that is already merged but not in the store build.
if (!args.includes("--base")) base = git("describe", "--tags", "--abbrev=0")?.trim() || fail("No git tag found. Pass --base <commit or tag the current store build was made from>.");
// A leading "-" would reach git as an option.
const checkRef = (name, ref) => (ref && !ref.startsWith("-") && git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`)) || fail(`Unknown ${name} ref "${ref ?? ""}" (pass a commit, branch or tag).`);
checkRef("--base", base);
if (args.includes("--head")) checkRef("--head", head);

// Paths are relative to the git root; map project-relative names. Git paths always use "/".
const prefix = git("rev-parse", "--show-prefix").trim().replace(/\/$/, "");
const P = (rel) => (prefix ? `${prefix}/${rel}` : rel).replace(/\\/g, "/");
const strip = (p) => (prefix && p.startsWith(prefix + "/") ? p.slice(prefix.length + 1) : p);

// -z: unquoted names (non-ASCII too); --no-renames: a file moved out of ios/ lists its old path as well.
const names = (out) => (out ?? "").split("\0").filter(Boolean).map(strip);
const changed = names(git("diff", "--name-only", "-z", "--no-renames", base, ...(head ? [head] : [])));
if (!head) changed.push(...names(git("ls-files", "-z", "--others", "--exclude-standard")));

const show = (ref, rel) => git("show", `${ref}:${P(rel)}`);
const readAt = (ref, rel) => (ref ? show(ref, rel) : fs.existsSync(path.join(projectDir, rel)) ? fs.readFileSync(path.join(projectDir, rel), "utf8") : undefined);
const native = []; // reasons a build is required
const unsure = []; // reasons we can't be sure
const ota = []; // things that are fine OTA
const classified = new Set(); // changed files some rule accounted for; the rest go on the verify list

// Expo and EAS read app.json and eas.json as JSON5, so allow comments and trailing commas outside strings.
const parseJsonc = (text) => {
  let out = "";
  for (let i = 0, inString = false; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (!(c === "," && /^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[}\]]/.test(text.slice(i + 1)))) {
      if (c === '"') inString = true;
      out += c;
    }
  }
  return JSON.parse(out.replace(/^\uFEFF/, ""));
};

// undefined = file missing, null = unreadable (reported, so it isn't mistaken for "unchanged")
const json = (s, label) => {
  if (!s) return undefined;
  try {
    return parseJsonc(s);
  } catch (e) {
    unsure.push(`${label} couldn't be parsed (${e.message}) — compare it by hand.`);
    return null;
  }
};

// ---------- native folders & native-ish files ----------
for (const f of changed) {
  if (/^(ios|android)\//.test(f)) native.push(`Native project file changed: ${f}`);
  else if (/(^|\/)(Podfile|Podfile\.lock|.*\.podspec|build\.gradle|settings\.gradle|gradle\.properties|.*\.xcconfig|AndroidManifest\.xml|Info\.plist|CMakeLists\.txt)$/.test(f))
    native.push(`Native build file changed: ${f}`);
  else if (/^modules\/[^/]+\/(ios|android)\//.test(f) || /(^|\/)expo-module\.config\.json$/.test(f))
    native.push(`Local Expo module native code changed: ${f}`);
  else if (/\.(swift|mm?|h|hpp|c|cc|cpp|kt|kts|java|gradle)$/.test(f)) native.push(`Native source file changed: ${f}`);
  else if (/^patches\/.+\.patch$/.test(f)) unsure.push(`patch-package patch changed: ${f} (native if it patches ios/ or android/ files)`);
  else if (/^plugins\/|app\.plugin\.js$|withPlugin|config-plugin/i.test(f)) native.push(`Config plugin changed: ${f}`);
  else if (/^\.fingerprintignore$|^fingerprint\.config\.js$/.test(f)) unsure.push(`Fingerprint configuration changed: ${f}`);
  else continue;
  classified.add(f);
}
// patches: inspect content when possible
for (const f of changed.filter((c) => /^patches\/.+\.patch$/.test(c))) {
  const body = readAt(head, f) ?? "";
  if (/^\+\+\+ .*\/(ios|android)\//m.test(body) || /\.(m|mm|swift|java|kt|h|cpp|gradle|podspec)\b/.test(body)) {
    native.push(`Patch touches native code: ${f}`);
    const i = unsure.findIndex((u) => u.includes(f));
    if (i >= 0) unsure.splice(i, 1);
  }
}

// ---------- dependencies ----------
const pkgBase = json(show(base, "package.json"), `package.json at ${base}`);
const pkgHead = json(readAt(head, "package.json"), "package.json");
const depsOf = (p) => ({ ...(p?.dependencies ?? {}) });
const db = depsOf(pkgBase);
const dh = depsOf(pkgHead);
const depChanges = [];
if (pkgBase !== null && pkgHead !== null)
  for (const name of new Set([...Object.keys(db), ...Object.keys(dh)])) if (db[name] !== dh[name]) depChanges.push({ name, from: db[name], to: dh[name] });
// Look upward like Node's resolver, so packages hoisted to a monorepo root are found.
const pkgDir = (name, d = projectDir) => fs.existsSync(path.join(d, "node_modules", name)) ? path.join(d, "node_modules", name) : path.dirname(d) === d ? undefined : pkgDir(name, path.dirname(d));
const isNativePkg = (name) => {
  const dir = pkgDir(name);
  if (!dir) return undefined;
  const has = (f) => fs.existsSync(path.join(dir, f));
  if (has("ios") || has("android") || has("expo-module.config.json") || has("app.plugin.js")) return true;
  try {
    if (fs.readdirSync(dir).some((f) => f.endsWith(".podspec"))) return true;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    if (pj.codegenConfig || pj["react-native"]?.includes?.("android")) return true;
  } catch {}
  return false;
};
const KNOWN_NATIVE = /^(expo-|@expo\/(?!vector-icons)|react-native(?!-web)|@react-native|@react-native-|@shopify\/react-native-skia|@sentry\/react-native|@stripe\/stripe-react-native|lottie-react-native)/;
const KNOWN_JS = /^(@expo\/vector-icons|zustand|jotai|redux|@reduxjs|@tanstack|axios|date-fns|dayjs|lodash|zod|i18next|react-i18next|@supabase\/supabase-js|firebase$|nativewind|tailwindcss|clsx|immer|swr|graphql|@apollo\/client|uuid|nanoid)/;
for (const c of depChanges) {
  const verdict = isNativePkg(c.name);
  const label = `${c.name} ${c.from ?? "(new)"} → ${c.to ?? "(removed)"}`;
  if (c.name === "expo" || c.name === "react-native") native.push(`${label} — SDK / React Native change`);
  else if (verdict === true) native.push(`${label} — package contains native code`);
  else if (verdict === false) ota.push(`${label} — JS-only package (no native code in node_modules)`);
  else if (KNOWN_JS.test(c.name)) ota.push(`${label} — JS-only package`);
  else if (KNOWN_NATIVE.test(c.name)) native.push(`${label} — likely native (not installed locally to confirm)`);
  else unsure.push(`${label} — install dependencies to check whether it has native code`);
}
if (changed.some((f) => /^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/.test(f)) && !depChanges.length)
  unsure.push("Lockfile changed without package.json changes — transitive native dependencies may have moved; verify with fingerprint.");

// ---------- app config ----------
const NATIVE_KEYS = ["name", "scheme", "plugins", "ios", "android", "icon", "splash", "orientation", "userInterfaceStyle", "notification",
  "runtimeVersion", "updates", "newArchEnabled", "jsEngine", "primaryColor", "backgroundColor", "locales", "experiments"];
const appBase = json(show(base, "app.json"), `app.json at ${base}`);
const appHead = json(readAt(head, "app.json"), "app.json");
let runtimePolicy;
if ((appBase || appHead) && appBase !== null && appHead !== null) {
  const a = appBase?.expo ?? appBase ?? {};
  const b = appHead?.expo ?? appHead ?? {};
  runtimePolicy = b.runtimeVersion?.policy ?? (typeof b.runtimeVersion === "string" ? `custom "${b.runtimeVersion}"` : undefined);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    if (k === "version") {
      if (["appVersion", "nativeVersion"].includes(runtimePolicy)) native.push(`app.json version ${a.version} → ${b.version}: with the ${runtimePolicy} policy this is a new runtime, so existing builds won't receive the update`);
      else ota.push(`app.json version ${a.version} → ${b.version} (doesn't affect a ${runtimePolicy ?? "fingerprint"} runtime)`);
    } else if (NATIVE_KEYS.includes(k)) native.push(`app.json "${k}" changed — native configuration`);
    else if (k === "extra") ota.push('app.json "extra" changed (delivered with the update manifest)');
    else unsure.push(`app.json "${k}" changed`);
  }
}
if (changed.some((f) => /^app\.config\.(js|ts|mjs|cjs)$/.test(f)))
  unsure.push("app.config.* changed — dynamic config can affect native settings; verify with fingerprint.");

// Read by the dependency and app config checks above.
for (const f of changed) if (/^(package|app)\.json$|^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$|^app\.config\.(js|ts|mjs|cjs)$/.test(f)) classified.add(f);

// Images baked into the binary: every icon/image path anywhere in the config (plugin options included), except web.
const nativeAssetRefs = new Set();
const collectImages = (node, top = true) => {
  for (const [k, v] of Object.entries(node ?? {})) {
    if (top && k === "web") continue;
    if (typeof v === "string" && /^(icon|image|foregroundImage|backgroundImage|monochromeImage)$/.test(k)) nativeAssetRefs.add(path.posix.normalize(v.replace(/\\/g, "/")));
    else if (v && typeof v === "object") collectImages(v, false);
  }
};
collectImages(appHead?.expo ?? appHead);
for (const f of changed.filter((c) => nativeAssetRefs.has(c) && !classified.has(c))) {
  native.push(`Native asset changed: ${f} (icon/splash are baked into the binary)`);
  classified.add(f);
}
const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;
const unknownImages = appHead ? [] : changed.filter((f) => IMAGE.test(f) && !classified.has(f));
if (unknownImages.length) unsure.push(`${unknownImages.length} image file(s) changed and app.json can't be read statically, so icon/splash images can't be told apart: ${unknownImages.join(", ")}`);
unknownImages.forEach((f) => classified.add(f));

// JS / assets
const jsFiles = changed.filter((f) => /\.([cm]?[jt]sx?|json|css)$/.test(f) && !classified.has(f) && f !== "eas.json");
const assetFiles = changed.filter((f) => /\.(png|jpe?g|webp|gif|svg|ttf|otf|mp3|mp4|lottie)$/i.test(f) && !classified.has(f));
const offApp = changed.filter((f) => /\.(md|mdx|txt)$|(^|\/)(LICENSE|\.gitignore|\.gitattributes|\.editorconfig|\.prettierrc[^/]*|\.eslintrc[^/]*|\.prettierignore|\.eslintignore)$|^\.(github|vscode|husky)\//i.test(f) && !classified.has(f));
if (jsFiles.length) ota.push(`${jsFiles.length} JS/TS file(s) changed`);
if (assetFiles.length) ota.push(`${assetFiles.length} asset file(s) changed (shipped with the update)`);
if (offApp.length) ota.push(`${offApp.length} file(s) that don't ship in the app (docs, CI, editor config)`);
if (changed.includes("eas.json")) unsure.push("eas.json changed — doesn't affect the runtime, but channel/environment changes only apply to new builds");
for (const f of [...jsFiles, ...assetFiles, ...offApp, "eas.json"]) classified.add(f);
for (const f of changed.filter((c) => !classified.has(c))) unsure.push(`${f} — not recognised; check whether it's native code`);

// ---------- verdict ----------
const verdict = native.length ? "build" : unsure.length ? "unsure" : changed.length ? "ota" : "nothing";
const result = { base, head: head ?? "working tree", changedFiles: changed.length, runtimePolicy: runtimePolicy ?? "not set", verdict, native, unsure, ota };

if (asJson) console.log(JSON.stringify(result, null, 2));
else {
  const title = {
    build: "NEEDS A NEW BUILD — an OTA update would not match the native code in existing builds.",
    unsure: "PROBABLY OTA, BUT VERIFY — some changes might affect native code.",
    ota: "OTA UPDATE IS FINE — only JavaScript/assets changed.",
    nothing: "No changes between the refs.",
  }[verdict];
  console.log(`\nota-or-build: ${base} → ${result.head} (${changed.length} files, runtimeVersion: ${result.runtimePolicy})\n`);
  console.log(title + "\n");
  if (native.length) console.log("Requires a build:\n" + native.map((r) => "  ✖ " + r).join("\n") + "\n");
  if (unsure.length) console.log("Check:\n" + unsure.map((r) => "  ? " + r).join("\n") + "\n");
  if (ota.length) console.log("OTA-safe:\n" + ota.map((r) => "  ✓ " + r).join("\n") + "\n");
  if (!runtimePolicy) console.log('Note: no runtimeVersion in app.json (or it\'s set in app.config.*). Without one, updates can reach incompatible builds. Use { "policy": "fingerprint" }.\n');
  if (verdict !== "ota" && verdict !== "nothing") console.log("Confirm: `eas fingerprint:compare` (compares your project with a build's fingerprint).");
}
process.exit({ ota: 0, nothing: 0, build: 1, unsure: 3 }[verdict]);
