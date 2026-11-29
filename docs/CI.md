# GitHub Actions without getting flagged

This page is the honest record of the account suspension, what most likely caused it, and the
rules this repository now follows so it cannot happen again.

## What actually happened

Facts, taken from this repository's own history rather than memory:

| When (UTC) | What |
| --- | --- |
| 2026-11-27, ~13:40 | the previous account was suspended — every API call returned `403 Your account is suspended`, and `chugc` was flagged with it |
| 2026-11-27, 13:47–13:49 | three `Permissions probe` runs — a diagnostic workflow pushed *three times* in two minutes to find out why `GITHUB_TOKEN` was being denied |
| 2026-11-27 | **161 workflow runs** in one day (~190 runner-minutes) |
| 2026-11-28 | 85 runs (~108 min) |
| 2026-11-29 | the account was reconnected as `numb-netizen`; 16 runs |

Over three days this repository alone created **263 runs**: 104 `Checks`, 87 `Docs` (then
`Proof HTML`), 26 `Auto Assign`, 25 `Deploy to GitHub Pages`, 18 `Release packages`, 3 probes —
about **5.4 hours of runner time**, plus **5.2 GB of artefacts** sitting in storage (a Free org gets
500 MB).

What we can verify about the *cause*: nothing. GitHub does not say which rule was hit, and
[does not tell you in the suspension mail either](https://github.com/orgs/community/discussions/201254).
What we can say is what the traffic looked like from the outside, and it looked exactly like the
pattern behind most suspensions reported by other people with new accounts:

- an account **created 3 weeks earlier** (`2026-11-06`) and an organisation **created 5 days
  earlier** (`2026-11-23`);
- an **unusual burst** of workflow runs (161 in a day) on a brand-new repository, most of them
  triggered by pushing to **every branch** (`on: push: branches: ['**']`);
- many **releases in a few days** (nine releases, each with ~380 MB of binaries) — which is exactly
  the "new account, heavy Actions usage, several build artefacts published in one day" shape that
  other people report being auto-flagged for;
- **380 MB artefacts** piling up in storage, i.e. Actions used as a file host;
- and — the part that makes it worse — a **diagnostic workflow pushed three times in two minutes**.

There is one more thing in the history worth naming, and it is not ours: the repository's first
commit was made by a third party (`hsc2027`) before any of this work existed, and that account no
longer resolves. A brand-new org whose first commits come from an account GitHub has since removed
is another signal a classifier weighs — it cannot tell "a collaborator who deleted their account"
from "a throwaway account".

None of that is a Terms-of-Service violation on its own. All of it together is what an abuse
classifier is built to notice. The honest conclusion is: *the account was flagged for looking like
a build farm, and this repository was the farm.*

Two things that did **not** happen and should not be repeated:

- **Do not create another free account to get around a suspension.** GitHub treats that as ban
  evasion and suspends the new one too — usually within a day, because it is linked by IP, CLI and
  repository contents.
- **Do not open a second ticket** while the first is open. Duplicates go to the back of the queue.

## The rules this repository now follows

The goal is not "no CI" — it is *one run per change, cheap on the merge, expensive only where it
buys something*.

1. **No workflow runs on every branch.** `checks.yml` runs on `pull_request` and on `push` to
   `main` only. The old `on: push: branches: ['**']` meant every WIP branch got the full suite on
   every commit, and the same tree was then tested again on main.
2. **Superseded runs are cancelled.** Every workflow has a `concurrency` group with
   `cancel-in-progress: true`, so pushing five times costs one run, not five.
3. **The browser QA runs on the pull request, not again on main.** It already ran on the exact tree
   that was merged. (`Run workflow` in the Actions tab still starts it against `main` by hand.)
4. **Packaging never runs on a push.** `release.yml` is triggered by a `v*` tag or by hand. It is
   the only expensive workflow here (~9 min), and it now stages the Electron runtime **once** and
   packs all four packages from that tree instead of building four times.
5. **Artefacts are temporary.** They expire in **1 day**, and the release job deletes them as soon
   as the files are on the Release page. The Release page is the real download location and has no
   storage quota; the 500 MB artefact bucket does.
6. **No scheduled workflows, no workflow-to-workflow chaining.** Nothing here runs on a timer.
7. **Actions is not used as a computer.** No mining, scraping loops, proxies, or "run this for me"
   jobs — that is explicitly outside what Actions is for, and it is the first thing reviewers look
   at.
8. **One pull request at a time, and batch the pushes.** Two open PRs = two full suites.
9. **The repository stays public.** On a private repository the same work burns a 2,000-minute
   monthly quota and turns a free account into a paid-looking one.

### Before / after

Measured, not estimated: three PRs (#27, #28, #29 — four commits, one docs-only) and their three
merges came to **19 runs / 10 runner-minutes** in total, the largest item being a 9-minute release
build started by hand from the old tag. A docs-only PR now costs **one 6-second `Docs` run**; a
merge to `main` costs `Checks/test` (~35 s) + `Pages` (~40 s), and the separate `Docs` push run
(~10 s) only when documentation changed.

| | Before | After |
| --- | --- | --- |
| Runs per push to a branch | 2 (`Checks` + `Proof HTML`) | 0 |
| Runs per push to `main` | 4 (`Checks` ×2 jobs, `Pages`, `Proof HTML`) | 2 (`Checks/test` ~35 s, `Pages` ~36 s) |
| Runs per pull request | 4 | 2–3 (`Checks` ×2; `Docs` only when docs changed) |
| Runs for a docs-only PR | 3 | 1 (`Docs`, ~10 s) |
| Runner-minutes per typical merge | ~2.5 | ~1.2 |
| Artefact storage | 5.2 GB of leftovers | 0 — one 1.3 MB Pages artefact, 1 day, auto-replaced |
| Runs in the first three days | 263 | target: under ~40 |

## If it happens again

1. **Stop pushing.** Every push while flagged creates one more run for someone to review.
2. **One ticket** — <https://support.github.com/contact> → *Account suspension / Appeal*. Say what
   the account is for, link the repository, and state plainly that the project builds release
   packages and its CI is throttled (this page is that statement).
3. **Check the mail** (including spam) for the automated "how do you plan to use GitHub?" reply —
   answering that is what usually ends the review.
4. **Keep working locally.** Nothing here needs CI: `npm test`, `npm run test:docs`, `npm run e2e`, `npm run dist`
   produce the same evidence on a laptop. Push once, not twenty times.
5. If the organisation was flagged too, an **organisation owner** has to be the one to appeal, and
   *Organisation settings → People / Third-party access* should be trimmed to people you recognise —
   an org whose members include accounts that have since been removed looks suspicious by default.

## Every workflow, and its local equivalent

| Workflow | Trigger | What it proves | Run it locally with |
| --- | --- | --- | --- |
| `checks.yml` → `test` | PR, push to `main` | engine, extension, links, bridge, headless boot, single-file build, packaging icons | `npm test && node scripts/package.mjs` |
| `checks.yml` → `browser-qa` | PR (or manual) | 96 real-Chromium checks: windows, tiling, overview, Alt+Tab, downloads, lock screen, mobile, the three site apps | `npm run e2e` |
| `docs.yml` | PR touching docs, push to `main` | every relative link resolves and no download name is stale — offline, no third-party action | `npm run test:docs` |
| `pages.yml` | push to `main` | the playable demo is deployed | `npm run build && npm start` |
| `release.yml` → `web` | tag `v*` or manual | single HTML + `.html.gz`, extension zip | `npm run package && npm run pack:extension` |
| `release.yml` → `linux` | tag `v*` or manual | `.deb`, `.rpm`, `.AppImage`, `.tar.gz`, `.pacman`, `SHA256SUMS` | `npm run dist` |
| `release.yml` → `arch` | tag `v*` or manual | `cgc-download-manager-<v>-1-x86_64.pkg.tar.gz` — a real pacman package built with `tar`, no fpm | `npm run test:arch` |
| `flatpak.yml` | manual only | `.flatpak` — the one package every distro can install; kept out of the release because the runner cannot install the Flathub runtime | `npm run test:flatpak && node scripts/pack-flatpak.mjs` |
| `auto-assign.yml` | new issue/PR | the issue lands on the maintainer | — |
