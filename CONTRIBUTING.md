# Contributing

## Updating a store or EAS rule

1. Cite the official source in the PR (Apple App Review Guidelines / Upcoming Requirements, Google
   Play Console Help, docs.expo.dev, the EAS CLI changelog).
2. Change the reference text and any script constant that encodes the rule.
3. Bump `metadata.rules-checked-on` in the `SKILL.md` of each skill you re-checked (and
   `RULES_CHECKED_ON` in `skills/app-store-review-guard/scripts/preflight.mjs` together with that
   skill). The tests require every date to be less than 120 days old, and CI runs weekly, so a
   stale skill turns red on its own. GitHub turns off scheduled workflows after 60 days without
   activity in the repo; if that happens, re-enable `test` under Actions.
4. Add a line to `CHANGELOG.md`.

## Changing a script

- Keep each skill self-contained (no shared modules, no dependencies): a skill folder must still work
  when copied or zipped on its own.
- Add or update a case in the skill's file under `tests/` (all imported by `tests/scripts.test.mjs`;
  shared helpers are in `tests/helpers.mjs`). A new build-log pattern needs a real log line in
  `LOG_SAMPLES`; the suite fails without one.
- Run `node --test tests/scripts.test.mjs` (Node 18+). CI runs it on Linux and Windows.

## Agent evals

`evals/` holds `claude plugin eval` cases. If you change how a skill behaves, run the related cases:

```bash
claude plugin eval . --allow-tools Bash,Write,Edit --scaffold --tag <skill-name> --runs 1
```
