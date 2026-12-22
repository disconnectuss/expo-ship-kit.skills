---
name: expo-deep-links
description: Set up and debug deep links in Expo / React Native apps — iOS Universal Links (associatedDomains + apple-app-site-association), Android App Links (intentFilters with autoVerify + assetlinks.json), custom schemes and Expo Router link handling. Checks the app config and the files each domain actually serves, including Apple's CDN copy and the Play app signing fingerprint. Use this whenever someone says links open in Safari / the browser instead of the app, Android shows an "open with" chooser, asks about universal links, app links, AASA, assetlinks.json, associatedDomains, intentFilters, autoVerify, deep linking, or is migrating off Firebase Dynamic Links — even if they just say "my link doesn't open the app".
license: MIT
compatibility: Node.js 18+ for scripts/check-links.mjs (network access to fetch the hosted files). adb / a device for the test commands.
metadata:
  version: "0.1.10"
  rules-checked-on: "2026-12-15"
  part-of: expo-ship-kit
---

# Expo Deep Links

A web link opens the app only when both sides agree: the app claims the domain (iOS
`associatedDomains`, Android `intentFilters` with `autoVerify`), and the domain vouches for the app
(`apple-app-site-association`, `assetlinks.json`). Either side being slightly wrong fails silently —
the link just opens the browser. Most bugs are in the hosted files, not the code.

Script path is relative to this skill's folder (in a Claude Code plugin:
`${CLAUDE_PLUGIN_ROOT}/skills/expo-deep-links`).

## 1. Run the check

```bash
node <skill-dir>/scripts/check-links.mjs --team-id ABCDE12345 --sha256 14:6D:E9:…
node <skill-dir>/scripts/check-links.mjs --aasa public/.well-known/apple-app-site-association \
  --assetlinks public/.well-known/assetlinks.json      # validate files before deploying them
node <skill-dir>/scripts/check-links.mjs --offline     # app config only, no network
```

It reads the resolved app config, then for each linked host fetches both files without following
redirects (neither platform does), checks status, content type, JSON shape, the 128 KB AASA limit,
that the file names this app (`<TeamID>.<bundleIdentifier>`, `android.package`), that the AASA
components cover the paths the Android intent filters claim, the signing fingerprints, and the copy
Apple's CDN actually hands to devices. Local files inside a `.well-known/` folder must carry the exact
deployed name (no `.json` on the AASA), and a `vercel.json` host redirect over `/.well-known/` is
flagged. `--team-id` falls back to `appleTeamId` in an eas.json submit profile. Exit codes: 0 ok, 1 errors, 2 could not run.

Ask for the **Play app signing** SHA-256 (Play Console → the app's Play app signing page → App
signing key certificate) and pass it as `--sha256`. It's the most common Android
failure: the file lists only the upload key from `eas credentials`, so builds from Play never verify.

No shell or no network? Read the files yourself (`curl -i` both URLs) and walk the same checks.

## 2. "The link opens the browser" — triage

Ask which platform, how the build was installed, and how the link was opened. Then, in order:

1. **Wrong test.** Universal links don't work in Expo Go, and on iOS typing or pasting the URL into
   Safari's address bar, or tapping a link to the same domain from inside the site, never opens the
   app. Tap it from Notes or Messages on a development or release build.
2. **Config changed after the build.** `associatedDomains` and `intentFilters` are native: changing
   them needs a new build, not an EAS Update.
3. **The hosted file** (the script's errors): redirect (www vs. bare domain, http→https), 404, wrong
   content type, bot protection blocking Apple's crawler, wrong Team ID / bundle ID / package, upload
   key instead of app signing key.
4. **iOS caching.** Devices get the AASA from Apple's CDN, which can lag a day behind your server.
   For testing, add `applinks:example.com?mode=developer` and turn on Settings → Developer →
   Associated Domains Development on the device.
5. **Android verification state.** `adb shell pm get-app-links <package>` shows per-host status;
   `adb shell pm verify-app-links --re-verify <package>` retries after you fix the file.
6. **The app opens but lands on the wrong screen.** That's routing, not linking: with Expo Router
   the path must match a route file; rewrite incoming URLs in `app/+native-intent.tsx`
   (`redirectSystemPath`).

## 3. Set up links

Walk `references/setup.md`: app config for both platforms, the two file templates, hosting
(including Expo Router web's `public/.well-known/`), and the test commands. Firebase Dynamic Links
shut down on 2025-08-25; migrating means the same setup on your own domain.

## 4. Report

Answer with: which side is broken (app config, hosted file, or test method), the exact change (key or
file contents), whether it needs a new build, and how to verify it on a device. If it needs a build,
hand off to `expo-release-preflight` and `eas-build-submit`.
