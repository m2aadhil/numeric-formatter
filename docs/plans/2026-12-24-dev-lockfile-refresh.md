# Plan: `chore/dev-lockfile-refresh`: fix the jasmine-core peer conflict, move the lock to v3, fold in safe bumps

**Facts checked on master 6e330f5 today (I changed nothing):**
- **Specs:** both exist, `numeric-formatter.service.spec.ts` and `numeric-formatter.directive.spec.ts` (#41 is in). `ng test` on master gives **TOTAL: 45 SUCCESS**. The test baseline is **N = 45**, not 1.
- **Audit:** 134 vulnerable packages (critical 22, high 70, moderate 32, low 10).
- **Peer ranges you asked about:**
  - `karma-jasmine@2.0.1`: peer `karma: *`. Its `jasmine-core ^3.3` is a normal dependency, not a peer.
  - `karma-jasmine-html-reporter@1.5.2`: peers `karma >=0.9`, `karma-jasmine >=1.1`, `jasmine-core >=3.5`.
  - `karma-chrome-launcher@2.2.0` and `karma-coverage-istanbul-reporter` (installed version is 2.0.6, not 2.0.1): no peers.
  - `@angular-devkit/build-angular@0.803.25`: peers `typescript >=3.1 <3.6` and `@angular/compiler-cli ^8`, both met. It has no karma peer.
  - Result: karma 6 causes no peer conflict, and `jasmine-core ~3.5.0` satisfies both `^3.3` and `>=3.5`.
- **Lock:** v1 with 970 top-level entries. `fsevents@1.2.11` is optional and darwin-only, and its nested deps are `bundled`. Root `tmp` is 0.0.33.
- **Release workflow:** `on.push.paths` covers only `projects/numeric-formatter/{src/**, package.json, ng-package.json, tsconfig.lib.json}`. `pull_request` covers only `.github/workflows/release.yml` and `.github/scripts/**`. So the root `package.json`/`package-lock.json` don't trigger a release on push or merge. They also mean **no CI runs on this PR at all**, so local checks are the only gate (see step 7).

## 1. Execution sequence (separate commits so you can roll back one step)

```bash
git fetch origin && git worktree add -b chore/dev-lockfile-refresh /tmp/nf-refresh origin/master
cd /tmp/nf-refresh
FLAGS="--package-lock-only --ignore-scripts --no-audit --no-fund"
```

**Step A: peer fix and v3 conversion (commit 1)**
1. In `package.json`, change `"jasmine-core": "~3.4.0"` to `"~3.5.0"`. Nothing else.
2. Run `npm install $FLAGS --lockfile-version=3`.
   - How npm 12 (arborist) handles a v1 lock: it loads it as an "old lockfile" and fetches a manifest for every entry to fill in deps, peers, engines and os.
   - It keeps every pinned version that still satisfies its dependents' ranges. It does not move `^1.4.0`-style ranges to newer versions. Only invalid nodes are re-resolved, which here should be just jasmine-core.
   - Two kinds of drift are possible:
     - (a) npm ≥7 adds peers that v1 never recorded. These show up as *added* entries.
     - (b) A few dedupe or hoisting moves, where a path changes but the version doesn't.
3. Check with the diff script below. Accept only jasmine-core 3.4.0 → 3.5.x, plus added or moved entries you can explain. Then run the full checkpoint (section 2, steps 1–4).

**Step B: transitive bumps within existing ranges (commit 2)**
```bash
npm update $FLAGS --no-save lodash follow-redirects @babel/traverse js-yaml proxy-addr websocket-driver \
  cipher-base pbkdf2 sha.js browserify-sign on-headers compression express body-parser serve-static \
  send cookie http-cache-semantics mkdirp protractor
git diff --exit-code package.json   # must be empty; --no-save guards against npm update saving ranges
```
- **Why `npm update` and not the other options:**
  - `npm update <name>` updates every copy of `<name>` in the tree to the highest version its dependents' ranges allow. Results may land slightly above the Dependabot targets (for example a newer 4.17/4.18 lodash). That's fine; record the actual versions.
  - `npm install --no-save <pkg>@<ver>` adds a root-level node outside `package.json`, so the lock and manifest disagree. Avoid it.
  - Avoid `overrides`: they stay in `package.json` permanently.
- Bundled `fsevents/node_modules/*` copies (minimist, mkdirp, brace-expansion) are not touched. Leave them. Linux `npm ci` skips fsevents, but `npm audit` still counts them.
- **tmp:** defer. The root `tmp` 0.0.33 is pinned by `external-editor`, and selenium-webdriver nests its own copy. 0.2.x is outside both ranges, and the PR (#60) is grouped with Angular CLI 22.
- Run the checkpoint.

**Step C: karma 4 → 6 (commit 3, the risky step)**
1. In `package.json`, change `"karma": "~4.1.0"` to `"~6.4.4"`.
2. Run `npm install $FLAGS`. This pulls socket.io 4.x, engine.io 6, ws 8, flatted 3 and tmp 0.2 under karma.
3. Run `npm update $FLAGS --no-save ws`. This moves `webpack-dev-server`'s nested ws to the latest 6.2.x.
4. **socket.io can't be bumped on its own.** Only karma uses it; confirm with `npm explain socket.io`. karma 4.1.0 pins it exactly at 2.1.1, so socket.io, ws and flatted only move with karma 6.
5. **Decision criteria.** Keep karma 6 only if all of these hold:
   - flagless `npm ci` passes;
   - `ng test` gives **TOTAL: 45 SUCCESS** with exit 0 on **3 consecutive runs**, with no "Disconnected", "Executed 0 of" or "ERROR" lines (karma 6's deprecation WARN about the config object is OK);
   - the build still passes.
6. **Fallback:** run `git reset --hard HEAD~0 && git checkout HEAD -- package.json package-lock.json` (discards step C only). Then record in the PR as **Deferred**: karma 6.4.4, socket.io, socket.io-parser, ws, flatted (the karma-grouped Dependabot PRs), with the reason (the observed failure).

**Diff script** (keep it outside the repo, e.g. `/tmp/scripts/lockdiff.js`). Usage: `node /tmp/scripts/lockdiff.js <(git show origin/master:package-lock.json) package-lock.json`
```js
const fs=require('fs');const flat=l=>{const m={};if(l.packages){for(const[k,v]of Object.entries(l.packages))if(k)m[k]=v.version;}
 else{const w=(d,p)=>{for(const[n,v]of Object.entries(d||{})){const k=p+'node_modules/'+n;m[k]=v.version;w(v.dependencies,k+'/');}};w(l.dependencies,'');}return m;};
const[a,b]=process.argv.slice(2).map(f=>flat(JSON.parse(fs.readFileSync(f))));
for(const k of new Set([...Object.keys(a),...Object.keys(b)]).values())if(a[k]!==b[k])console.log((a[k]||'-').padEnd(10),'→',(b[k]||'-').padEnd(10),k);
```
Pipe through `sort -k4` and paste a summary into the PR. Every line must map to an intended package, one of its declared deps (e.g. the express family, karma 6 deps), or an explained hoisting move.

## 2. Checkpoint and verification (on a clean copy, after each step and at the end)
```bash
rm -rf /tmp/nf-verify && mkdir /tmp/nf-verify && git archive HEAD | tar -x -C /tmp/nf-verify && cd /tmp/nf-verify
node -p "require('./package-lock.json').lockfileVersion"            # 3
npm ci --ignore-scripts --no-audit --no-fund                          # no ERESOLVE, no flags
NODE_OPTIONS=--openssl-legacy-provider npm run build                  # "Built Angular Package!"
NODE_OPTIONS=--openssl-legacy-provider CHROME_BIN=/tmp/chrome-nosandbox.sh \
  npx ng test --watch=false --browsers=ChromeHeadless --progress=false   # TOTAL: 45 SUCCESS
npm ls --all >/dev/null 2>&1 && echo tree-ok                         # or: npm ls --all 2>&1 | grep -E 'invalid|UNMET|ELSPROBLEMS'
npm audit --json | node -pe 'JSON.parse(require("fs").readFileSync(0)).metadata.vulnerabilities'
npx ng lint > /tmp/lint-after.txt 2>&1; echo $?                      # compare with the same run on master; don't fix lint
```
- **Audit target:** total below 120. None of these should remain as top-level nodes: lodash, follow-redirects, @babel/traverse, js-yaml, express, karma, socket.io (the last two only if step C landed). Remaining entries that are acceptable: fsevents-bundled brace-expansion/minimist/mkdirp, nested minimist copies, tmp, protractor/selenium, and Angular toolchain items.
- **Commit `git` commit with the actual numbers in the message.**
- **`@types/jasmine ~3.3.8`:** no change needed. jasmine-core is runtime-only, and tsconfig `types: ["jasmine","node"]` still compiles. The test run proves it.
- **`karma-jasmine-html-reporter ^1.4.0`:** leave it. It resolves to 1.5.2, whose `jasmine-core >=3.5` peer is now met.

## 3. Commit and PR
- **Commits** (squash-merge is fine):
  1. `chore(deps): bump jasmine-core to ~3.5.0 and regenerate lockfile as v3`
  2. `chore(deps): refresh vulnerable transitive dev dependencies in lockfile`
  3. `chore(deps-dev): bump karma from 4.1.0 to 6.4.4` (only if it passed)
  - Each ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Using `chore` means no version bump. The paths are outside the release triggers anyway.
- **Title:** `chore(deps): fix jasmine-core peer conflict, lockfile v3, safe dev-dependency refresh`
- **Body:**
  - **Why:** v1 lock plus `jasmine-core ~3.4` against `karma-jasmine-html-reporter@1.5.2` (peer `>=3.5`) means `npm ci` hits ERESOLVE under npm ≥7, which blocks 40 Dependabot PRs.
  - **What:** the package.json changes, a table of bumps (old → new, taken from the diff script), and the Deferred list (tmp, brace-expansion/minimist in fsevents, the Angular 22 toolchain, plus karma if it was dropped).
  - **Numbers:** audit before 134 (22/70/32/10) and after; verification output (lockfileVersion 3, `npm ci` OK, "Built Angular Package!", TOTAL 45 SUCCESS, lint unchanged).
  - **Scope:** "Root workspace devDependencies/lockfile only; the published `projects/numeric-formatter/package.json` (peerDependencies, runtime) is unchanged; no release is triggered."
  - Ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- **After merge:** close the 40 open Dependabot PRs as superseded, with a comment pointing to this PR. Don't merge them. Dependabot will then rebase future PRs onto the v3 lock.

## 4. Risks and edge cases
- **New ERESOLVE after the jasmine bump** (e.g. a typescript peer or a peer npm adds itself). Diagnose with:
  - `npm install $FLAGS --strict-peer-deps 2>&1 | sed -n '/ERESOLVE/,/complete log/p'`
  - `npm explain <pkg>`
  - `npm ls --all 2>&1 | grep -E 'invalid|UNMET'`
  - Fix it with a `package.json` range change. `--legacy-peer-deps` is allowed only for local diagnosis, never for generating the committed lock, because CI runs flagless `npm ci`.
- **npm 12 rewriting optional entries:** fsevents stays `optional: true, os: ["darwin"]`. Linux `npm ci` skips it. Don't touch it.
- **CI uses npm ≥11.5.1 on Node 26:** it reads lockfile v3 natively (supported since npm 7). The `npm ci` consistency check passes as long as `packages[""]` matches `package.json`, which the npm-generated lock guarantees.
- **No PR CI:** the only extra check is a manual run, `gh workflow run release.yml --ref chore/dev-lockfile-refresh -f dry_run=true`. `DRY_RUN` is forced true on non-master refs, so it runs `npm ci` with npm 11 plus the tests and doesn't publish. It's still an outward-facing action, so run it only if you approve it.
- **karma 6 with the Angular 8 builder:** 6.4.1 was verified earlier. 6.4.4 with jasmine-core 3.5 still needs the 3× rerun, and if it fails, use the fallback above.
- **Missing advisories:** `npm update` stays inside ranges, so any package whose fixed version is outside its dependents' ranges won't move. List those as deferred; don't force them.