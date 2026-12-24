# Release-automation plan for `numeric-formatter`: auto-publish to npm on merge to master

I read the repo and changed nothing. Two of your assumptions are slightly off, and the plan accounts for both:

- **There are no git tags.** `git ls-remote --tags origin` returns nothing. The 1.2.4 release commit is `3daae96`, which is also the last commit that changed the library's `package.json`. npm shows `latest` = 1.2.4.
- **The `**Unreleased**` changelog heading only exists on PR #41, and only in the root `README.md`.** On master, `README.md` and `projects/numeric-formatter/README.md` are identical. The library README is the one that ends up in the published package (`dist/numeric-formatter/README.md`), and PR #41 doesn't update it.

Other facts I checked:
- The library's `repository.url` is `git+https://github.com/m2aadhil/numeric-formatter.git`, which matches the repo, so provenance will accept it.
- The ng-packagr 5.7.1 output `package.json` copies the version from the library manifest and adds no `scripts` or `private` field.
- `package-lock.json` never mentions `numeric-formatter`.
- No commit on master uses conventional-commit prefixes.
- The library `package.json` has no trailing newline.

## 1. Trigger design

File: **`.github/workflows/release.yml`**. The workflow filename `release.yml` must match the npm trusted-publisher setting exactly.

```yaml
on:
  push:
    branches: [master]
    paths:
      - 'projects/numeric-formatter/src/**'
      - '!projects/numeric-formatter/src/**/*.spec.ts'
      - '!projects/numeric-formatter/src/test.ts'
      - 'projects/numeric-formatter/package.json'
      - 'projects/numeric-formatter/ng-package.json'
      - 'projects/numeric-formatter/tsconfig.lib.json'
  pull_request:            # dry-run only: tests the pipeline itself before merge
    branches: [master]
    paths:
      - '.github/workflows/release.yml'
      - '.github/scripts/**'
  workflow_dispatch:
    inputs:
      bump:    { type: choice, options: [auto, patch, minor, major], default: auto, description: 'Override auto bump' }
      dry_run: { type: boolean, default: false, description: 'Build/pack only; no publish/tag/release/push' }
concurrency: { group: release, cancel-in-progress: false }
permissions: {}            # job-level grants below
```

**Why these paths:** they are exactly the inputs that change the published tarball (source, manifest, packaging config, the library tsconfig). They leave out:
- specs and `test.ts`, which aren't in the build output;
- both READMEs, so docs-only edits ride along with the next release;
- root `package.json`, the lockfile, `karma.conf.js`, `angular.json` and `.github/**`.

The negation patterns come after the positive ones, which GitHub requires. A push matches if any changed file matches.

- **The pipeline PR on its own doesn't publish.** It only touches `.github/**`, so the `push` paths never match and no run starts. Its `pull_request` run is always a dry run.
- **PR #41 does publish.** It changes `src/lib/numeric-formatter.directive.ts`, so it matches.
- **If PR #41 merges first:** the workflow isn't on master yet, so nothing runs. After the pipeline merges, the maintainer runs `workflow_dispatch` with `bump=auto`, which gives 1.2.5.

**Job-level guards:**
```yaml
jobs:
  release:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    permissions: { contents: write, id-token: write }
    if: >-
      github.repository == 'm2aadhil/numeric-formatter' &&
      (github.event_name != 'push' || !startsWith(github.event.head_commit.message, 'chore(release):'))
    env:
      DRY_RUN: ${{ github.event_name == 'pull_request' || inputs.dry_run == true || github.ref != 'refs/heads/master' }}
```

`DRY_RUN` is also true for a `workflow_dispatch` from any branch other than master, so publishing only ever happens from master.

There are three layers of protection against a release re-triggering itself:
1. A push made with `GITHUB_TOKEN` doesn't start workflows.
2. The bump commit carries `[skip ci]`, which GitHub honours for push and pull_request events. This matters if anyone later switches the push to a PAT or App token, and it also stops any future CI workflow from running on bump commits.
3. The `chore(release):` check in the job's `if`.

Separately, the npm version-exists check (§3) makes publishing idempotent.

## 2. Version computation

**Location:** `.github/scripts/release-version.js`. It uses only Node's standard library (`child_process.execFileSync('git', …)`, `fs`). It has two subcommands.

### `compute`

- **Input:** env `BUMP` (`auto|patch|minor|major`, default `auto`).
- **Output:** writes `version`, `previous`, `bump`, `base`, `commits` and `skip` to `$GITHUB_OUTPUT`, or prints them to stdout when that variable isn't set (for local runs).

Algorithm:
1. **Base version.**
   - List tags with `git tag --list 'v*'` and keep only those matching `^v(\d+)\.(\d+)\.(\d+)$`, so prerelease tags are ignored. Take the highest by numeric semver.
   - If a tag exists, `previous` is that tag's version and `base` is the tag.
   - If no tag exists, `previous` is the version in `projects/numeric-formatter/package.json`, and `base` is the last commit that changed it: `git log -1 --format=%H -G'"version"' -- projects/numeric-formatter/package.json`, which is `3daae96` today. If even that is missing, use the whole history.
   - If the manifest version isn't plain `X.Y.Z`, exit with an error. **Prereleases are out of scope.**
2. **Commit range** = `git log --no-merges --format=%s%x1f%b%x1e <base>..HEAD`.
   - The `A..B` form works even when the tag isn't an ancestor of HEAD, because it excludes the tag's ancestors. That covers the unreachable-tag case in §3.
   - `--no-merges` means a PR merged with a merge commit is judged by its own commits. A squash-merged PR is judged by its PR title and body.
   - Drop subjects starting with `chore(release):`.
3. **Level per commit**, taking the highest across all commits:
   - **major** if the subject matches `/^\w+(\([^)]*\))?!:/`, or the body matches the footer regex `/^BREAKING[ -]CHANGE:/m`. This is footer-anchored so that prose like "no breaking change" doesn't count.
   - **minor** if the subject matches `/^feat(\([^)]*\))?:/i`.
   - **patch** otherwise. This includes `fix:`, `perf:`, any other type, and subjects that don't follow conventional commits.
4. **Override:** if `BUMP` isn't `auto`, it replaces the computed level, even when that means a lower bump.
5. **Empty range:** if there are no commits and `BUMP=auto`, output `skip=true` and log a notice. Every later step is conditioned on `skip != 'true'`. An explicit override still releases, because the maintainer asked for it.
6. `version` = `previous` bumped at that level, resetting the lower parts.

**Expected result for PR #41.** Its commit subject is "Fix HIGH-severity validation bugs: paste/drop, IME input, selection edits", which isn't conventional, so it's a **patch**: base 1.2.4 at `3daae96` gives **1.2.5**. A squash-merge titled "Fix HIGH-severity … (#41)" gives the same result.

⚠ Give the pipeline PR's commits or squash title a `ci:` or `chore:` prefix, not `feat:`. Otherwise that commit falls inside the range for the next release and forces a minor bump.

### `apply <version>`

1. **Library manifest.** Read `projects/numeric-formatter/package.json`, set `version`, and write it back with `JSON.stringify(obj, null, 2)`. Keep the original trailing-newline state; today the file has none.
2. **Changelog heading.** For each of `README.md` and `projects/numeric-formatter/README.md`, independently: find the **first** line matching `/^\*\*Unreleased\*\*\s*$/` and replace it with `**X.Y.Z**`.
   - Capture the lines below it, up to the next `/^\*\*\d+\.\d+\.\d+\*\*/` line or the end of the file, as release notes. Use the root README's block first, then the library README's.
   - **If the heading isn't in a file, leave that file untouched and log `::notice::No Unreleased heading in <file>`.** It is not an error.
3. **Release notes file.** If the captured notes, once trimmed, aren't empty, write them to `$RUNNER_TEMP/release-notes.md`. Otherwise write no file.
4. Print the list of changed files.

**Files that get the new version:** only `projects/numeric-formatter/package.json`, plus the README headings.
- Root `package.json` stays at 0.0.0. It is the private workspace and is never published, and changing it would also mean editing the lockfile for no benefit.
- `package-lock.json` describes the root package only and doesn't mention the library, so the build doesn't need it changed.

## 3. Workflow steps, in order

| # | Step | Details |
|---|---|---|
| 1 | `actions/checkout@v4` | `fetch-depth: 0` (full history plus all tags). Keep the default `persist-credentials: true` so `git push` uses `GITHUB_TOKEN`. |
| 2 | `actions/setup-node@v4` | `node-version: 26`: Active LTS since Oct 2026 and the version build and test were verified on locally. 24 also works. `cache: npm`. **No `registry-url`**: it writes an `.npmrc` with `_authToken=${NODE_AUTH_TOKEN}` and a placeholder token, which can get in the way of OIDC. Pass `--registry` on publish instead. |
| 3 | Ensure npm ≥ 11.5.1 | Print `npm --version`. Compare with `node -e` (split on `.` and compare numerically). If it's older, run `npm install -g npm@11`, then check again and fail if it's still older. This runs **before** `npm ci`, so one npm CLI is used for the whole job. A global install doesn't touch the project's `node_modules`. |
| 4 | Install | `npm ci --ignore-scripts --no-audit --no-fund`. Reads the v1 lockfile; already verified with npm 12. |
| 5 | Test (gate) | `env: NODE_OPTIONS=--openssl-legacy-provider`; `CHROME_BIN=$(which google-chrome) npx ng test --watch=false --browsers=ChromeHeadless --progress=false`. The built-in launcher works with master's karma config and with PR #41's. Lint is **not** run as a gate. |
| 6 | Compute | `BUMP: ${{ inputs.bump \|\| 'auto' }} node .github/scripts/release-version.js compute`, with `id: ver`. |
| 7 | Apply and commit locally | `git config user.name "github-actions[bot]"`; `git config user.email "41898283+github-actions[bot]@users.noreply.github.com"`; `node .github/scripts/release-version.js apply "$VERSION"`; `git add projects/numeric-formatter/package.json README.md projects/numeric-formatter/README.md`; `git commit -m "chore(release): v$VERSION [skip ci]"`. Nothing is pushed yet. Bumping **before** the build means `dist/package.json` and the published README carry the new version. |
| 8 | Build | `NODE_OPTIONS=--openssl-legacy-provider npm run build`, then fail unless `node -p "require('./dist/numeric-formatter/package.json').version"` equals `$VERSION`. |
| 9 | Pack preview | In `dist/numeric-formatter`, run `npm pack --dry-run` to log the tarball contents. |
| 10 | Version-exists check | `[ "$(npm view "numeric-formatter@$VERSION" version 2>/dev/null)" = "$VERSION" ]` and record the result as `exists=true/false`. For a missing version of an existing package, npm prints nothing and exits 0, so compare the output rather than the exit code. |
| 11 | Publish | `if: env.DRY_RUN != 'true' && steps.exists.outputs.exists != 'true'`; `working-directory: dist/numeric-formatter`; `npm publish --access public --provenance --registry=https://registry.npmjs.org/`. No token is involved. npm ≥ 11.5.1 sees the GitHub Actions OIDC environment (`ACTIONS_ID_TOKEN_REQUEST_URL`, which exists because of `id-token: write`), requests an OIDC token for the npm audience, and exchanges it for a short-lived publish credential tied to the trusted publisher. Trusted publishing generates provenance on its own; `--provenance` is redundant but states the intent. If the version already exists, log `::warning::vX already on npm — assuming earlier attempt; skipping publish` and keep going. |
| 12 | Tag and push | `if: DRY_RUN != 'true'`. If `git ls-remote --tags origin "refs/tags/v$VERSION"` is empty: `git tag -a "v$VERSION" -m "v$VERSION"` on the bump commit, then `git push origin "refs/tags/v$VERSION"`. Then `git fetch origin master`; if master has moved, `git rebase origin/master` (only the one bump commit). Then `git push origin HEAD:refs/heads/master`. |
| 13 | GitHub Release | `env: GH_TOKEN: ${{ github.token }}`. Skip if `gh release view "v$VERSION"` succeeds. Otherwise run `gh release create "v$VERSION" --title "v$VERSION" --verify-tag --generate-notes`, adding `--notes-file "$RUNNER_TEMP/release-notes.md"` when that file exists. gh puts the changelog text first, then the auto-generated PR list and the "Full Changelog" compare link. |
| 14 | Summary | Write version, bump level, range, published yes/no and links to `$GITHUB_STEP_SUMMARY`. |

Steps 7 onward also carry `if: steps.ver.outputs.skip != 'true'`.

**Why the order is publish → tag → push version commit → release:** npm is the only step that can't be undone, and nothing reaches the repo until it succeeds. The table shows what each failure leaves behind and what a re-run does:

| Failure point | State left behind | Re-run behaviour |
|---|---|---|
| Before publish (tests, build, OIDC rejected) | Nothing changed anywhere | Clean retry |
| Publish succeeded, tag push failed | On npm, no tag | Same version is computed (still no tag), the exists check skips publish, then tag, push and release proceed. This is safe because only this workflow can publish, if the maintainer turns on "disallow tokens" (§7). |
| Tag pushed, master push failed (protection or rebase conflict) | Tag points at the exact published commit; master manifest still says the old version | Re-run finds the tag, the range is empty and it skips. Fix by hand: cherry-pick the bump, or let the next release write the correct version (`apply` sets the version explicitly, so it heals itself). The tag isn't an ancestor of master, which the `tag..HEAD` range already handles. |
| Release creation failed | Published, tagged, pushed | Run `gh release create vX.Y.Z --verify-tag --generate-notes` by hand. A re-run skips on the empty range. |

The tag is created **before** the rebase on purpose, so it marks exactly the content that was published, not whatever newer commits master picked up in the meantime.

## 4. Helper script

There is one file: `.github/scripts/release-version.js`. Its subcommands, inputs and outputs are in §2. It has no dependencies and no `package.json` changes.

Optionally, add a `selftest` subcommand that checks the bump function against fixed subjects (`feat: x` → minor, `fix!: x` → major, a body with `BREAKING CHANGE: y` → major, `Fix HIGH-…` → patch).

## 5. Repo-specific pitfalls

- **webpack 4 on Node ≥ 17:** set `NODE_OPTIONS=--openssl-legacy-provider` **only** on the test and build steps. npm doesn't need it.
- **Chrome:** `ubuntu-latest` has `google-chrome` preinstalled. Use `ChromeHeadless` and set `CHROME_BIN` explicitly. `CI=true` suppresses the Angular CLI analytics prompt.
  - If the first run fails with "No usable sandbox" (the AppArmor user-namespace restriction on Ubuntu 24.04), add a step before the tests: `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.
  - Once PR #41 is merged, switching to `--browsers=ChromeHeadlessNoSandbox` (or `npm run test:ci`) is an alternative.
- **v1 lockfile with npm 11/12:** `npm ci` reads it without rewriting it. `--ignore-scripts` is safe; the build was verified with it.
- **Root `"private": true`:** irrelevant, because only `dist/numeric-formatter` is published.
- **Editing the library manifest version** doesn't affect ng-packagr. It copies the field and adds `main`, `module` and so on. Step 8 checks the result.
- **Should tests gate the release?** Yes. On master there's only one trivial spec, but the gate still proves the test bundle compiles. After PR #41 there are 44 directive specs, so the gate becomes meaningful. It costs about a minute.
- **The published README is the library README,** and PR #41 only adds the Unreleased block to the root README. The 1.2.5 tarball's README changelog will therefore stop at 1.2.4. Either copy the block into `projects/numeric-formatter/README.md` in PR #41 or a follow-up, or accept it; the workflow deliberately doesn't sync the two files.
- **`dist` has no LICENSE file.** ng-packagr 5 only copies one if it's in the library folder. This is already true today and is out of scope.
- **npm upgrade order:** upgrade before `npm ci` (step 3), not with `npx npm@11` at publish time, so OIDC detection and the version check use the same binary.

## 6. Verification

**Locally:**
1. Check the script against real history:
   - `node .github/scripts/release-version.js compute` on the pipeline branch should give previous 1.2.4, base `3daae96`, patch, 1.2.5 (from the pipeline commits).
   - In a scratch branch (`git switch -c tmp-verify master && git merge --no-ff origin/fix/high-severity-validation-bugs`), it should give 1.2.5 / patch.
2. Check the rules in a scratch repo under `/tmp`:
   - `feat:` → 1.3.0; `fix!:` → 2.0.0; a `BREAKING CHANGE:` footer → 2.0.0; `BUMP=minor` with zero commits → 1.3.0;
   - `BUMP=auto` with zero commits → `skip=true`;
   - with tag `v1.2.4` present → the tag is used as the base;
   - with tag `v2.0.0-rc.1` present → it is ignored.
3. On the scratch branch, run `apply 1.2.5`, then `git diff`. The root README heading should become `**1.2.5**`, the library README should be unchanged with a notice, and the manifest should still have no trailing newline. Confirm `$RUNNER_TEMP/release-notes.md` has the four bullets; set `RUNNER_TEMP=/tmp/x` locally.
4. Run `NODE_OPTIONS=--openssl-legacy-provider npm run build`, check that `dist/numeric-formatter/package.json` says 1.2.5, and run `npm pack --dry-run`. Then discard with `git checkout . && git switch -`.
5. Optionally lint the YAML with `actionlint`.

**On GitHub:**
- The pipeline PR's `pull_request` run is a full dry run: install, test, compute, apply, build, pack, exists check. Confirm that steps 11–13 show as skipped.
- After merge, confirm **no** run started on that push.
- Optionally, run `workflow_dispatch` with `dry_run=true` on master.

**npmjs.com:** under package `numeric-formatter` → Settings → Trusted Publisher, confirm the fields listed in "What the maintainer must do" below.

**Acceptance checklist for the first real release (merging PR #41):**
- [ ] One run started, and the tests passed.
- [ ] `npm view numeric-formatter version` returns 1.2.5, and the npm page shows a provenance badge linking to this repo and `release.yml`.
- [ ] Tag `v1.2.5` exists and points at the bump commit.
- [ ] Master's latest commit is `chore(release): v1.2.5 [skip ci]`; the library manifest says 1.2.5; the root README heading says `**1.2.5**`.
- [ ] The bump commit did **not** start another run.
- [ ] GitHub Release `v1.2.5` exists, with the changelog bullets and generated notes.
- [ ] `npm i numeric-formatter@1.2.5` contains `bundles/` and `fesm*/`.

## 7. Risks and fallbacks

- **OIDC rejected (E401/E403/E404 on publish):**
  - npm CLI older than 11.5.1 (step 3 prevents this);
  - the workflow filename doesn't match `release.yml`;
  - wrong user or repo in the npm settings;
  - an environment name was entered on npm (leave it empty);
  - `id-token: write` is missing.
  
  Nothing is pushed in any of these cases. Fix the setting and re-run.
- **Provenance mismatch:** `repository.url` matches today. Keep it unchanged.
- **Branch protection or rulesets on master:** I couldn't check, because `gh` isn't installed here. If master requires PRs, the `GITHUB_TOKEN` push in step 12 is rejected after publish and tag (see the failure table). Fix by adding "GitHub Actions" as a bypass actor in a ruleset, or cherry-pick the bump by hand.
- **Concurrent merges:** the `release` concurrency group serializes runs. GitHub keeps only one pending run and cancels older pending ones; this is acceptable because each run releases everything since the last tag. A master that moves mid-run is handled by the fetch-and-rebase in step 12.
- **npm 2FA settings:** "Require 2FA and disallow tokens" is compatible with trusted publishing and is **recommended**, because it makes the "version exists, so we published it" assumption hold.
- **Chrome sandbox on the runner:** see §5 for the sysctl fallback.
- **Fallback for any blocked release:** re-run, or use `workflow_dispatch` with a `bump` override.
  - Last resort: publish by hand with `npm run build && cd dist/numeric-formatter && npm publish` (needs the maintainer's 2FA), then push a matching `vX.Y.Z` tag and bump commit so the next automatic computation stays correct.
  - If "disallow tokens" is on, a manual publish needs interactive 2FA login, which still works.

## What the maintainer must do

**On npmjs.com,** before the first library change merges (it can be done before or after the pipeline PR): open package **numeric-formatter** → **Settings** → **Trusted Publisher** → **GitHub Actions** and enter:
- **Organization or user:** `m2aadhil`
- **Repository:** `numeric-formatter`
- **Workflow filename:** `release.yml` (filename only, not `.github/workflows/…`)
- **Environment:** leave empty
- **Allowed actions:** tick **`npm publish`** (direct publish). Since 2026-09-03 new trusted-publisher configs allow only `npm stage publish` by default, and the workflow runs `npm publish` — without this tick the first publish fails. `npm dist-tag` is not needed.

Save. Then, recommended: under **Publishing access**, choose "Require two-factor authentication and disallow tokens" — trusted publishing is not a token, so the workflow still publishes.

**Optional:** create a baseline tag so the version computation and generated release notes have a clean starting point:
```
git tag -a v1.2.4 3daae96 -m v1.2.4
git push origin v1.2.4
```
The script works without it, using the manifest version and `3daae96`.

**Merge order:** merge the pipeline PR first (with a `ci:` title), then PR #41, which releases 1.2.5. If PR #41 merges first, run the workflow by hand afterwards (Actions → Release → Run workflow, `bump=auto`).