# expo-ship-kit

Five [Agent Skills](https://agentskills.io) that take an Expo / React Native app from "it works on my
phone" to "it's live in both stores" — and keep it there.

![release-check.mjs flagging a dev-client production profile, a localhost URL and a secret in an EXPO_PUBLIC_ variable](docs/release-preflight.png)

| Skill | Ask it… | What it brings |
|---|---|---|
| **expo-release-preflight** | "Cutting the production build tonight — anything that'll bite me?" | `release-check.mjs`: gitignored assets that won't upload, committed `ios/`/`android/` that silently ignore app.json, localhost URLs and leaked keys, EAS environment vs `EXPO_PUBLIC_` usage, versions, channels, runtimeVersion, optional expo-doctor. Release smoke-test checklist. |
| **eas-build-submit** | "My EAS build failed in Run fastlane" · "Set up CI for this app" | `diagnose-build-log.mjs`: matches ~30 known build/submit failures (pods, signing, Gradle, JS bundling, OOM, ITMS errors, Play draft app, versionCode reuse…) earliest-first. `check-eas-config.mjs`: validates eas.json, submit profiles, committed credentials, rollouts, workflows. Annotated eas.json, submit guides, EAS Workflows examples. |
| **expo-ota-updates** | "Can I ship this fix as an update tonight?" | `ota-or-build.mjs`: diffs two git refs and says OTA / needs a build / verify, with reasons (native deps checked in node_modules, native app.json keys, plugins, patches, icons). Runtime version policies, channels, `--environment`, rollouts and rollbacks. |
| **expo-deep-links** | "My universal link opens Safari, not the app" · "Android shows an open-with chooser" | `check-links.mjs`: checks `associatedDomains` / `intentFilters`, then fetches each domain's apple-app-site-association and assetlinks.json without redirects (status, content type, 128 KB limit, Team ID + bundle ID, package, Play app signing fingerprint) and Apple's CDN copy. Validates local files before deploy. Setup templates, Expo Router routing, Firebase Dynamic Links migration. |
| **app-store-review-guard** | "Will Apple reject this?" · "Rejected under 4.8, what now?" · "Write my review notes" | `preflight.mjs`: permission strings, privacy manifest, ATT, account deletion, Sign in with Apple, IAP vs Stripe, third-party AI consent, hidden features (2.5.19), target API 36, sensitive Android permissions, icon alpha. Rejection playbook and review-notes template. |

Every script is zero-dependency Node (18+), prints a human report or `--json`, and exits non-zero on
blockers — so they work in CI as well as inside an agent.

## Install

**Claude Code (plugin):**

```text
/plugin marketplace add disconnectuss/expo-ship-kit.skills
/plugin install expo-ship-kit@expo-ship-kit
```

Skills are then available as `/expo-ship-kit:expo-release-preflight` etc., and trigger automatically
when relevant.

**Any agent that reads SKILL.md** (Codex CLI, Cursor, Gemini CLI, Claude Code without plugins…):

```bash
npx skills add disconnectuss/expo-ship-kit.skills
```

or copy a folder from `skills/` into your agent's skills directory (e.g. `~/.claude/skills/`).

**Claude.ai and skill marketplaces:** download a skill zip from the [latest release](https://github.com/disconnectuss/expo-ship-kit.skills/releases/latest)
and upload it as a custom skill, or zip a folder from `skills/` yourself.

**Agensi (via MCP, free):** [expo-release-preflight](https://www.agensi.io/skills/expo-release-preflight) ·
[eas-build-submit](https://www.agensi.io/skills/eas-build-submit-doctor-for-expo) ·
[expo-ota-updates](https://www.agensi.io/skills/expo-ota-updates-ship-or-build) ·
[app-store-review-guard](https://www.agensi.io/skills/app-store-rejection-guard-for-expo) ·
[expo-deep-links](https://www.agensi.io/skills/expo-deep-link-doctor-universal-links-app-links)

## Run the scripts directly

```bash
node skills/expo-release-preflight/scripts/release-check.mjs --run-expo-checks
node skills/eas-build-submit/scripts/check-eas-config.mjs
node skills/eas-build-submit/scripts/diagnose-build-log.mjs build.log
node skills/expo-ota-updates/scripts/ota-or-build.mjs --base v1.4.0
node skills/app-store-review-guard/scripts/preflight.mjs
node skills/expo-deep-links/scripts/check-links.mjs --team-id ABCDE12345 --sha256 <play-app-signing-sha256>
```

Run them from your Expo project root (or pass `--project <dir>`).

### In CI: release check

The scripts have no dependencies and exit with 1 on errors, so they work as a CI step. This GitHub
Actions job runs the release check on every pull request to `main`, so a blocker fails the PR instead
of the store build:

```yaml
# .github/workflows/release-check.yml
name: release-check
on:
  pull_request:
    branches: [main]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # tags, so a version that was already released is flagged
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npm install # app.config.* is resolved with the project's own expo package
      - run: curl -fsSL -o "$RUNNER_TEMP/release-check.mjs" https://raw.githubusercontent.com/disconnectuss/expo-ship-kit.skills/v0.1.10/skills/expo-release-preflight/scripts/release-check.mjs
      - run: node "$RUNNER_TEMP/release-check.mjs" --profile production
```

Add `--run-expo-checks` to also run expo-doctor and `npx expo install --check` (needs network).

### In CI: deep link files

This job checks the deep link config and the files in `public/.well-known/` before they're deployed:

```yaml
# .github/workflows/deep-links.yml
name: deep-links
on:
  pull_request:
    paths: ["app.json", "app.config.*", "eas.json", "public/.well-known/**", "vercel.json"]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npm install
      - run: curl -fsSL -o "$RUNNER_TEMP/check-links.mjs" https://raw.githubusercontent.com/disconnectuss/expo-ship-kit.skills/v0.1.10/skills/expo-deep-links/scripts/check-links.mjs
      - run: >
          node "$RUNNER_TEMP/check-links.mjs" --offline
          --aasa public/.well-known/apple-app-site-association
          --assetlinks public/.well-known/assetlinks.json
          --sha256 "${{ vars.PLAY_APP_SIGNING_SHA256 }}"
```

`PLAY_APP_SIGNING_SHA256` is a repository variable (not a secret: the fingerprint is public in
assetlinks.json) holding the App signing key SHA-256 from the Play Console. If it isn't set, the
script exits with 2 instead of skipping the check. After a deploy, run the
same script without `--offline`, `--aasa` and `--assetlinks` to check what the domain really serves;
Apple's CDN can lag up to a day behind, and that shows as a warning, not a failure.

## Freshness

Store rules and EAS behaviour change several times a year. Everything here was first checked on
**29 Oct 2026** against Apple's App Review Guidelines (16 Oct 2026) and upcoming requirements, Google
Play Console Help, Expo SDK 58 and the EAS docs. The four store and EAS skills were last re-checked on
**20 Dec 2026**, and expo-deep-links on **15 Dec 2026**. Each `SKILL.md` carries
`metadata.rules-checked-on`, and the tests fail when one is more than 120 days old.
PRs that update a rule should cite the official source and bump that date.

## Tests

The scripts have deterministic tests against the eval fixtures (no dependencies, runs in CI):

```bash
node --test tests/scripts.test.mjs
```

`evals/` holds one or more agent test cases per skill in the format `claude plugin eval` reads,
including a clean project that must not be flagged:

```bash
claude plugin eval . --allow-tools Bash,Write,Edit --scaffold
claude plugin eval . --allow-tools Bash,Write,Edit --scaffold --tag app-store-review-guard --runs 1
```

### Measured results (22 Dec 2026)

From the [`eval` workflow](.github/workflows/eval.yml) (manual trigger, macOS runner): Claude Sonnet 5.6
as the agent, default haiku judge, one run per cell, kit 0.1.9, all nine cases in one run ($2.78). With
the kit, the agent ran the skill's script in every case (`preflight.mjs`, `release-check.mjs`,
`check-links.mjs`, `ota-or-build.mjs`, `diagnose-build-log.mjs` + `check-eas-config.mjs`). The workflow
fails if the agent's shell was blocked or any run errored.

| Case | Without kit | With kit |
|---|---|---|
| audit-clean-expo-project (kit 0.1.10, reworked fixture, 3 runs) | 0.67 | 0.78 |
| audit-flags-risky-expo-project (kit 0.1.10, 3 runs) | 0.67 | 1.00 |
| ota-hotfix-vs-native-change | 1.00 | 1.00 |
| release-preflight-finds-config-traps | 1.00 | 1.00 |
| build-submit-diagnoses-play-draft | 1.00 | 1.00 |
| review-notes-ev-charging-app | 0.75 | 0.75 |
| triage-login-services-rejection | 1.00 | 1.00 |
| deep-links-open-the-browser | 0.67 | 1.00 |
| deep-links-hosted-files | 1.00 | 1.00 |

Single runs vary, so read the numbers as a direction, not a benchmark. The two audit rows are from
later runs the same day with kit 0.1.10 (3 runs per arm):

- **audit-flags-risky-expo-project:** in 0.1.9 the report flagged the missing account deletion and
  Google Sign-In without Sign in with Apple but didn't cite 5.1.1(v) and 4.8, which those graders
  require (0.67). 0.1.10 tells the agent to put the guideline on every finding.
- **audit-clean-expo-project:** the old fixture wasn't really clean (a lockfile with no transitive
  dependencies, a plain green placeholder icon, no safe-area handling), and the agent rightly blocked it
  (0.33 on both arms). After the rework the verdict is "Ready" in 3 of 3 runs with the kit and 2 of 3
  without. The remaining misses are the judge reading "a broken privacy link is a likely rejection",
  written under the manual checks, as a listed rejection.
- **review-notes-ev-charging-app:** both arms miss where to find route sharing and the dark mode toggle.

The hosted-files case hides five mistakes in the AASA, assetlinks.json and vercel.json; Sonnet finds them
without the kit too.

## License

MIT © Fatma Aktas
