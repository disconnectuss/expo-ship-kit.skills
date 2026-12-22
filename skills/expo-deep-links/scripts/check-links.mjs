#!/usr/bin/env node
// expo-deep-links / check-links.mjs
// Check iOS Universal Links and Android App Links end to end: the app config, then the
// apple-app-site-association and assetlinks.json files each linked domain serves.
// Zero dependencies. Node 18+.
//
// Usage:
//   node check-links.mjs [--project <dir>] [--config <resolved-config.json>] [--json]
//                        [--team-id <APPLE_TEAM_ID>] [--sha256 <fingerprint>]...
//                        [--aasa <file>] [--assetlinks <file>] [--offline]
//   --team-id defaults to appleTeamId in an eas.json submit profile.
//   --sha256  the Play Console "App signing key certificate" fingerprint (repeatable).
//   --aasa / --assetlinks validate local files (before you deploy them) instead of fetching.
//   --offline checks the app config only.
// Exit codes: 0 = no errors, 1 = errors, 2 = could not run.

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";

const AASA_MAX_BYTES = 128 * 1024; // Apple: uncompressed, iOS 9.3.1+
const FETCH_TIMEOUT_MS = 10_000;
const HANDLE_ALL_URLS = "delegate_permission/common.handle_all_urls";
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const optAll = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const projectDir = path.resolve(opt("--project") ?? process.cwd());
const asJson = args.includes("--json");
const aasaFile = opt("--aasa");
const assetlinksFile = opt("--assetlinks");
const offline = args.includes("--offline");
const expectedFingerprints = optAll("--sha256").map((f) => f.toUpperCase());

const findings = [];
const add = (severity, platform, where, message, fix) => findings.push({ severity, platform, where, message, fix });
const err = (...a) => add("error", ...a);
const warn = (...a) => add("warning", ...a);
const info = (...a) => add("info", ...a);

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

// Missing → undefined; present but not valid JSON → onInvalid().
const readJson = (p, onInvalid = () => undefined) => {
  let text;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
  try {
    return parseJsonc(text);
  } catch {
    return onInvalid();
  }
};

function fail(msg) {
  if (asJson) console.log(JSON.stringify({ error: msg }));
  else console.error(`check-links: ${msg}`);
  process.exit(2);
}

// An unset CI variable (`--sha256 ${{ vars.X }}`) must not silently skip the fingerprint or Team ID check.
const emptyValue = (name) => args.some((a, i) => a === name && (!args[i + 1] || args[i + 1].startsWith("--")));
if (emptyValue("--sha256")) fail("--sha256 was given an empty fingerprint (an unset CI variable?). Pass the Play app signing SHA-256, or drop --sha256.");
if (emptyValue("--team-id")) fail("--team-id was given an empty value (an unset CI variable?). Pass the Apple Team ID, or drop --team-id.");

// Resolve like Node does, so a monorepo's hoisted node_modules counts.
const expoInstalled = () =>
  (createRequire(path.join(projectDir, "package.json")).resolve.paths("expo") ?? []).some((dir) => fs.existsSync(path.join(dir, "expo", "package.json")));

function loadConfig() {
  const explicit = opt("--config");
  if (explicit) {
    const j = readJson(path.resolve(explicit), () => fail(`--config ${explicit} is not valid JSON`)) ?? fail(`Could not read --config ${explicit}`);
    return { config: j.expo ?? j.exp ?? j, source: explicit };
  }
  // Prefer the resolved config (handles app.config.js/ts).
  if (expoInstalled()) {
    try {
      const out = execSync("npx --no-install expo config --json", { cwd: projectDir, stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 }).toString();
      const j = JSON.parse(out);
      return { config: j.exp ?? j, source: "npx expo config" };
    } catch {
      /* fall through */
    }
  }
  const appJson = readJson(path.join(projectDir, "app.json"), () => fail("app.json is not valid JSON."));
  if (appJson) return { config: appJson.expo ?? appJson, source: "app.json" };
  if (["app.config.ts", "app.config.js"].some((f) => fs.existsSync(path.join(projectDir, f))))
    fail("Found app.config.* but could not resolve it. Run `npm install` first, or pass --config with the output of `npx expo config --json`.");
  fail("No app.json / app.config.* found. Run from the Expo project root or pass --project.");
}

const { config, source } = loadConfig();
const ios = config.ios ?? {};
const android = config.android ?? {};
const pkg = readJson(path.join(projectDir, "package.json")) ?? {};
const deps = { ...pkg.dependencies, ...pkg.devDependencies };
const readEas = () => readJson(path.join(projectDir, "eas.json"), () => void warn("ios", "eas.json", "Not valid JSON, so the Team ID couldn't be read from it.", "Fix eas.json, or pass --team-id.")) ?? {};
const teamId = opt("--team-id") ?? Object.values(readEas().submit ?? {}).map((p) => p.ios?.appleTeamId).find(Boolean);

// ---------- app config: iOS ----------
const iosHosts = [];
for (const entry of ios.associatedDomains ?? []) {
  if (!String(entry).startsWith("applinks:")) continue;
  const host = entry.slice("applinks:".length).replace(/\?mode=\w+$/, "");
  if (/:\/\/|\//.test(host)) {
    err("ios", "ios.associatedDomains", `"${entry}" has a protocol or path, so iOS never matches it.`, `Use the bare host: "applinks:${host.replace(/^\w+:\/\//, "").split("/")[0]}".`);
    continue;
  }
  iosHosts.push(host);
}
if (iosHosts.length && !ios.bundleIdentifier)
  err("ios", "ios.bundleIdentifier", "Universal links are configured but there's no bundleIdentifier.", "Set ios.bundleIdentifier; the AASA file lists <TeamID>.<bundleIdentifier>.");

// ---------- app config: Android ----------
const androidHosts = [];
const linkPaths = []; // { host, sample, label }: paths the app claims, checked against the AASA
for (const [i, filter] of (android.intentFilters ?? []).entries()) {
  const where = `android.intentFilters[${i}]`;
  const data = [filter.data ?? []].flat();
  const webHosts = data.filter((d) => /^https?$/.test(d.scheme ?? "") && d.host).map((d) => d.host);
  if (!webHosts.length) continue;
  for (const d of data) {
    const hosts = d.host ? [d.host] : webHosts;
    if (d.path) hosts.forEach((host) => linkPaths.push({ host, sample: d.path, label: `path "${d.path}"` }));
    if (d.pathPrefix) {
      const sample = d.pathPrefix.endsWith("/") ? `${d.pathPrefix}1` : `${d.pathPrefix}/1`;
      hosts.forEach((host) => linkPaths.push({ host, sample, label: `pathPrefix "${d.pathPrefix}"` }));
    }
  }
  if (filter.autoVerify !== true) {
    warn("android", where, `Links to ${webHosts.join(", ")} aren't verified, so Android opens a chooser or the browser instead of the app.`, 'Add "autoVerify": true and host assetlinks.json on each domain.');
    continue;
  }
  const categories = [filter.category ?? []].flat();
  const missing = ["BROWSABLE", "DEFAULT"].filter((c) => !categories.includes(c));
  if (missing.length) err("android", where, `autoVerify filter is missing category ${missing.join(" and ")}.`, 'Use "category": ["BROWSABLE", "DEFAULT"].');
  if (filter.action !== "VIEW") err("android", where, `autoVerify filter has action "${filter.action ?? "(none)"}".`, 'Use "action": "VIEW".');
  if (!data.some((d) => d.scheme === "https")) err("android", where, "autoVerify filter has no https scheme; App Links only verify over https.", 'Add { "scheme": "https", "host": "…" }.');
  androidHosts.push(...webHosts);
}
if (androidHosts.length && !android.package)
  err("android", "android.package", "App Links are configured but there's no android.package.", "Set android.package; assetlinks.json names it.");

// ---------- app config: both ----------
const declaresLinks = (ios.associatedDomains ?? []).some((d) => String(d).startsWith("applinks:")) ||
  (android.intentFilters ?? []).some((f) => [f.data ?? []].flat().some((d) => /^https?$/.test(d.scheme ?? "")));
if (!declaresLinks)
  info("both", "config", "No universal links (ios.associatedDomains) or verified App Links (android.intentFilters with autoVerify).", "Only custom-scheme links can open the app. See references/setup.md to add web links.");
if (!config.scheme)
  info("both", "scheme", "No `scheme`.", 'Custom-scheme links (myapp://) and OAuth redirects need one: "scheme": "myapp".');
if (iosHosts.length && androidHosts.length) {
  const onlyIos = iosHosts.filter((h) => !androidHosts.includes(h));
  const onlyAndroid = androidHosts.filter((h) => !iosHosts.includes(h));
  if (onlyIos.length || onlyAndroid.length)
    info("both", "hosts", `Hosts differ between platforms (iOS only: ${onlyIos.join(", ") || "—"}; Android only: ${onlyAndroid.join(", ") || "—"}).`, "Fine if intended; otherwise the same link opens the app on one platform and the browser on the other.");
}
const dynamicLinks = Object.keys(deps).filter((d) => /dynamic-links/.test(d));
const pageLinkHosts = [...iosHosts, ...androidHosts].filter((h) => h.endsWith(".page.link"));
if (dynamicLinks.length || pageLinkHosts.length)
  err("both", "Firebase Dynamic Links", `Uses ${[...dynamicLinks, ...pageLinkHosts].join(", ")}. Firebase Dynamic Links shut down on 2025-08-25; these links no longer resolve.`,
    "Move to universal links / App Links on your own domain, and remove the dependency.");

// shortcut: only vercel.json host redirects whose source is a catch-all or /.well-known; add netlify/_redirects if users ask.
const vercel = readJson(path.join(projectDir, "vercel.json")) ?? {};
for (const [i, r] of (vercel.redirects ?? []).entries()) {
  const host = (r.has ?? []).find((h) => h.type === "host")?.value;
  const catchAll = /^\/(\(\.\*\)|:\w+([*+]|\(\.\*\))|\.well-known)/.test(r.source ?? "");
  if (host && catchAll && [...iosHosts, ...androidHosts].includes(host))
    err("both", `vercel.json redirects[${i}]`, `Redirects ${host} to ${r.destination}, including /.well-known/. Neither Apple nor Android follows redirects for the association files.`,
      `Exclude /.well-known/ from the redirect (e.g. "source": "/((?!\\\\.well-known).*)"), or declare the host the redirect lands on in the app.`);
}

// ---------- hosted files ----------
async function load(url, file) {
  if (file) {
    try {
      return { status: 200, body: fs.readFileSync(path.resolve(file), "utf8"), fromFile: true };
    } catch {
      fail(`Could not read ${file}`);
    }
  }
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    return { status: res.status, location: res.headers.get("location"), contentType: res.headers.get("content-type") ?? "", body: await res.text() };
  } catch (e) {
    return { failed: e.cause?.code ?? e.name };
  }
}

// Shared checks for both files; returns the parsed JSON or undefined.
function checkResponse(r, platform, where, { contentTypeSeverity }) {
  if (r.failed) return void warn(platform, where, `Could not fetch (${r.failed}).`, "Check that the domain resolves and serves HTTPS, or rerun with network access.");
  if (r.status >= 300 && r.status < 400) return void err(platform, where, `Redirects (${r.status}) to ${r.location}. Neither Apple nor Android follows redirects for this file.`, "Serve it directly on this exact host, including www vs. bare domain.");
  if (r.status !== 200) return void err(platform, where, `HTTP ${r.status}.`, "Host the file at this exact path; check that bot protection / WAF rules don't block it.");
  if (!r.fromFile && !/application\/json/i.test(r.contentType))
    add(contentTypeSeverity, platform, where, `Served as "${r.contentType || "no content-type"}".`, "Serve it with Content-Type: application/json (files without an extension often get text/plain or octet-stream).");
  try {
    return JSON.parse(r.body);
  } catch {
    err(platform, where, "Not valid JSON.", "Validate the file; no comments or trailing commas.");
  }
}

// A local file inside .well-known/ is deployed under its own name, so the name must be exact.
function checkDeployedName(file, expected, platform) {
  if (!file || path.basename(path.dirname(path.resolve(file))) !== ".well-known") return;
  if (path.basename(file) !== expected)
    err(platform, file, `Deployed as /.well-known/${path.basename(file)}, but devices only fetch /.well-known/${expected}.`, `Rename it to ${expected}${expected.includes(".") ? "" : " (no extension), and serve it as application/json"}.`);
}

const appIdsOf = (d) => [].concat(d?.appIDs ?? d?.appID ?? []);

// AASA components match in order and the first match wins; "*" and "?" are wildcards.
function aasaCovers(entry, urlPath) {
  const rules = entry.components ??
    (entry.paths ?? []).map((p) => (p.startsWith("NOT ") ? { "/": p.slice(4), exclude: true } : { "/": p }));
  const toRegex = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  // The sample URL has no query or fragment, so rules that require one can't match it.
  const rule = rules.find((c) => c["?"] === undefined && c["#"] === undefined && (c["/"] === undefined || toRegex(c["/"]).test(urlPath)));
  return Boolean(rule) && !rule.exclude;
}

// hosts: one fetched host, or every host when checking one local file.
async function checkAasa(hosts) {
  const host = hosts[0];
  const where = aasaFile ?? `https://${host}/.well-known/apple-app-site-association`;
  const r = await load(`https://${host}/.well-known/apple-app-site-association`, aasaFile);
  const aasa = checkResponse(r, "ios", where, { contentTypeSeverity: "warning" });
  if (!aasa) return;
  if (Buffer.byteLength(r.body) > AASA_MAX_BYTES) err("ios", where, `File is ${Math.round(Buffer.byteLength(r.body) / 1024)} KB; Apple ignores files over 128 KB.`, "Use components with wildcards instead of listing paths.");
  const details = aasa.applinks?.details;
  if (!Array.isArray(details) || !details.length) return void err("ios", where, "No applinks.details.", "See references/setup.md for the file format.");
  const bundle = ios.bundleIdentifier;
  const want = teamId && bundle ? `${teamId}.${bundle}` : undefined;
  for (const d of details.filter((d) => typeof d.appIDs === "string"))
    warn("ios", where, `appIDs is a string ("${d.appIDs}"); Apple expects an array.`, `Use "appIDs": ["${d.appIDs}"].`);
  const ids = details.flatMap(appIdsOf);
  const listsApp = (id) => (want ? id === want : id?.endsWith(`.${bundle}`));
  const exact = details.find((d) => appIdsOf(d).some(listsApp));
  // With only the Team ID wrong, keep checking the bundle's entry so its other problems show up too.
  const match = exact ?? details.find((d) => appIdsOf(d).some((id) => id?.endsWith(`.${bundle}`)));
  if (!exact) err("ios", where, `No entry for ${want ?? `<TeamID>.${bundle}`} (file lists: ${ids.join(", ") || "none"}).`, "Add it to appIDs; the Team ID is in the Apple Developer account → Membership details.");
  if (!match) return;
  if (!want) info("ios", where, `Found ${appIdsOf(match).find((id) => id.endsWith(`.${bundle}`))}; pass --team-id to confirm the Team ID prefix.`);
  if (!(match.components?.length || match.paths?.length)) err("ios", where, "The app's entry has no components (or paths), so no URL opens the app.", 'Add e.g. "components": [{ "/": "/*" }].');
  else for (const { sample, label } of new Map(linkPaths.filter((p) => hosts.includes(p.host) && !aasaCovers(match, p.sample)).map((p) => [p.label, p])).values())
    warn("ios", where, `No component matches ${sample} (${label} in android.intentFilters), so those links open the app on Android but Safari on iOS.`, `Add a component like { "/": "${sample.replace(/[^/]*$/, "*")}" }.`);

  if (r.fromFile || offline || !exact) return;
  // Since iOS 14 devices fetch the file from Apple's CDN, not from your server.
  const cdn = await load(`https://app-site-association.cdn-apple.com/a/v1/${host}`);
  const appId = appIdsOf(match).find((id) => id.endsWith(`.${bundle}`));
  if (cdn.failed) warn("ios", "Apple CDN", `Could not fetch Apple's cached copy for ${host} (${cdn.failed}).`);
  else if (cdn.status !== 200) warn("ios", "Apple CDN", `Apple's CDN has no copy for ${host} (HTTP ${cdn.status}).`, "Its crawler must reach the file from any IP without a redirect or bot challenge. It re-checks within about a day.");
  else if (!cdn.body.includes(appId)) warn("ios", "Apple CDN", `Apple's cached copy for ${host} doesn't list ${appId} yet; devices still see the old file.`, "Wait for the CDN to refresh (up to about a day). For testing, use applinks:host?mode=developer on a development build.");
}

async function checkAssetlinks([host]) {
  const where = assetlinksFile ?? `https://${host}/.well-known/assetlinks.json`;
  const statements = checkResponse(await load(`https://${host}/.well-known/assetlinks.json`, assetlinksFile), "android", where, { contentTypeSeverity: "error" });
  if (!statements) return;
  if (!Array.isArray(statements)) return void err("android", where, "Must be a JSON array of statements.");
  const forApp = statements.filter((s) => s.relation?.includes(HANDLE_ALL_URLS) && s.target?.namespace === "android_app" && s.target?.package_name === android.package);
  if (!forApp.length) {
    const packages = statements.map((s) => s.target?.package_name).filter(Boolean);
    return void err("android", where, `No handle_all_urls statement for ${android.package} (file lists: ${packages.join(", ") || "none"}).`, "See references/setup.md for the statement format.");
  }
  const fingerprints = forApp.flatMap((s) => s.target.sha256_cert_fingerprints ?? []).map((f) => String(f).toUpperCase());
  const malformed = fingerprints.filter((f) => !FINGERPRINT.test(f));
  if (malformed.length) err("android", where, `Malformed SHA-256 fingerprint(s): ${malformed.join(", ")}.`, "Use 32 colon-separated hex pairs, e.g. 14:6D:E9:…");
  const missing = expectedFingerprints.filter((f) => !fingerprints.includes(f));
  if (missing.length) err("android", where, `Missing signing key fingerprint(s): ${missing.join(", ")}.`, "Add them to sha256_cert_fingerprints.");
  else if (!expectedFingerprints.length)
    info("android", where, `Lists ${fingerprints.length} fingerprint(s): ${fingerprints.join(", ") || "none"}.`,
      "Pass --sha256 with the App signing key certificate SHA-256 from the Play Console's Play app signing page to check it. The upload key from `eas credentials -p android` only covers builds installed outside Play.");
}

const hostsOf = (list) => [...new Set(list)].filter((h) => {
  if (!h.startsWith("*.")) return true;
  info("both", h, "Wildcard host: the file can't be fetched for it.", `Check each real subdomain's file, e.g. https://www.${h.slice(2)}/.well-known/.`);
  return false;
});
checkDeployedName(aasaFile, "apple-app-site-association", "ios");
checkDeployedName(assetlinksFile, "assetlinks.json", "android");
// A local file has the same contents for every host, so it's checked once against all of them.
const batches = (hosts, file) => (file ? (hosts.length ? [hosts] : []) : offline ? [] : hosts.map((h) => [h]));
for (const hosts of batches(hostsOf(iosHosts), aasaFile)) await checkAasa(hosts);
for (const hosts of batches(hostsOf(androidHosts), assetlinksFile)) await checkAssetlinks(hosts);

// ---------- output ----------
const order = { error: 0, warning: 1, info: 2 };
findings.sort((a, b) => order[a.severity] - order[b.severity]);
const counts = Object.fromEntries(["error", "warning", "info"].map((s) => [s, findings.filter((f) => f.severity === s).length]));

if (asJson) {
  console.log(JSON.stringify({ configSource: source, iosHosts, androidHosts, teamId: teamId ?? null, counts, findings }, null, 2));
} else {
  const icon = { error: "✖", warning: "▲", info: "·" };
  console.log(`\nexpo-deep-links — ${config.name ?? "app"} (config: ${source})`);
  console.log(`iOS: ${iosHosts.join(", ") || "no universal links"} · Android: ${androidHosts.join(", ") || "no verified App Links"}\n`);
  for (const sev of ["error", "warning", "info"]) {
    const list = findings.filter((f) => f.severity === sev);
    if (!list.length) continue;
    console.log(`${sev.toUpperCase()}S (${list.length})`);
    for (const f of list) {
      console.log(`  ${icon[sev]} [${f.platform}] ${f.where}: ${f.message}`);
      if (f.fix) console.log(`      → ${f.fix}`);
    }
    console.log("");
  }
  console.log(`Summary: ${counts.error} error(s), ${counts.warning} warning(s), ${counts.info} info.`);
}
process.exit(counts.error ? 1 : 0);
