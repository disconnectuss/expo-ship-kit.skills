# Security

## Reporting a vulnerability

Please report privately through GitHub: **Security → Report a vulnerability** on
[disconnectuss/expo-ship-kit.skills](https://github.com/disconnectuss/expo-ship-kit.skills/security/advisories/new).
Don't open a public issue. Expect a first reply within a week.

## What the scripts do on your machine

All scripts are zero-dependency Node and never write files. They run a few local commands in the
project you point them at, and one script makes network requests:

| Command | Run by | Why |
|---|---|---|
| `git` (read-only subcommands) | `release-check.mjs`, `check-eas-config.mjs`, `ota-or-build.mjs` | ignored/tracked files, diffs, tags |
| `npx --no-install expo config --json` | `preflight.mjs`, `release-check.mjs`, `check-links.mjs`, when the project has `app.config.*` and `expo` is installed | resolve `app.config.*`; this executes the project's own config file |
| `npx --yes expo-doctor@latest`, `npx expo install --check` | `release-check.mjs`, only with `--run-expo-checks` | dependency checks; downloads expo-doctor from npm |
| HTTPS `GET` of `https://<domain>/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json` and Apple's CDN copy (`app-site-association.cdn-apple.com`) | `check-links.mjs`, unless `--offline` or local files are passed | check what each linked domain serves; Apple sees the domain names you check |

Only run them on projects whose `app.config.*` you trust, as with any Expo CLI command.

## Skill instructions

`SKILL.md` files are instructions an AI agent follows. Install this kit from this repository or a
fork you have reviewed, and review changes to `skills/**/SKILL.md` like code.
