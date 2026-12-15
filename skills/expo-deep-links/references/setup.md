# Deep link setup

Checked against docs.expo.dev (iOS Universal Links, Android App Links), Apple's "Supporting
associated domains" and TN3155, and developer.android.com App Links on 2026-12-15.

## App config

```json
{
  "expo": {
    "scheme": "myapp",
    "ios": {
      "bundleIdentifier": "com.example.app",
      "associatedDomains": ["applinks:example.com", "applinks:www.example.com"]
    },
    "android": {
      "package": "com.example.app",
      "intentFilters": [
        {
          "action": "VIEW",
          "autoVerify": true,
          "data": [
            { "scheme": "https", "host": "example.com", "pathPrefix": "/product" },
            { "scheme": "https", "host": "www.example.com", "pathPrefix": "/product" }
          ],
          "category": ["BROWSABLE", "DEFAULT"]
        }
      ]
    }
  }
}
```

- `associatedDomains` entries are `applinks:<host>[:port]` — never `https://` or a path.
- `example.com` and `www.example.com` are different hosts: list each one you link to, and host the
  files on each.
- EAS Build turns on the Associated Domains capability for the App ID from the entitlement.
- Both keys are native: changing them needs a new build. Expo Go can't test universal links; use a
  development build.

## apple-app-site-association

Served at `https://<host>/.well-known/apple-app-site-association` — no extension, HTTPS, no redirect,
`Content-Type: application/json`, at most 128 KB, reachable by Apple's CDN from any IP (no bot
challenge, geo-block or login).

```json
{
  "applinks": {
    "details": [
      {
        "appIDs": ["ABCDE12345.com.example.app"],
        "components": [
          { "/": "/product/*" },
          { "/": "/admin/*", "exclude": true }
        ]
      }
    ]
  }
}
```

`ABCDE12345` is the Team ID (Apple Developer → Membership details). Components match in order; the
first match wins, so put exclusions before broader patterns.

Since iOS 14 devices read the file from Apple's CDN, which picks up changes within about a day:

```bash
curl -i https://app-site-association.cdn-apple.com/a/v1/example.com   # what devices get
```

To skip the CDN while testing, add `applinks:example.com?mode=developer` to a development build and
turn on Settings → Developer → Associated Domains Development on the device.

## assetlinks.json

Served at `https://<host>/.well-known/assetlinks.json` — HTTPS, no redirect,
`Content-Type: application/json`.

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.example.app",
      "sha256_cert_fingerprints": [
        "<Play app signing key SHA-256>",
        "<upload key SHA-256, for builds installed outside Play>"
      ]
    }
  }
]
```

With Play App Signing (every new app), Play re-signs the app: the fingerprint that matters for store
installs is the **app signing key** on the Play Console's Play app signing page. `eas credentials -p
android` shows the upload key, which only matches internal/APK builds.

## Hosting notes

- Expo Router web: put both files in `public/.well-known/`; they're copied to the export.
- Static hosts often serve an extensionless file as `application/octet-stream`: add a header rule for
  `/.well-known/apple-app-site-association`.
- Redirecting the bare domain to `www` (or the reverse) breaks the redirected host — serve the files
  on both.

## Test

iOS (development or release build, not Expo Go):

- Tap the link from Notes or Messages. Typing it in Safari's address bar never opens the app.
- `xcrun simctl openurl booted https://example.com/product/1` on a simulator.

Android:

```bash
adb shell pm get-app-links com.example.app                     # verification state per host
adb shell pm verify-app-links --re-verify com.example.app      # retry after fixing the file
adb shell am start -a android.intent.action.VIEW -d "https://example.com/product/1"
```

Google's view of the file:
`https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://example.com&relation=delegate_permission/common.handle_all_urls`

## Routing inside the app

With Expo Router, `https://example.com/product/1` opens `app/product/[id].tsx` — the URL path is the
route. To map old or marketing URLs, export `redirectSystemPath` from `app/+native-intent.tsx`.
Without Expo Router, configure React Navigation's `linking.prefixes` with both the scheme and
`https://example.com`.

## Firebase Dynamic Links

Shut down on 2025-08-25: `*.page.link` URLs no longer resolve. Replace them with links on your own
domain set up as above, and remove `@react-native-firebase/dynamic-links`.
