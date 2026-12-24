#!/usr/bin/env node
'use strict';

/*
 * Release version helper for numeric-formatter.
 *
 *   node .github/scripts/release-version.js compute
 *   node .github/scripts/release-version.js apply <version>
 *   node .github/scripts/release-version.js selftest
 *
 * compute: derives the next semver from the newest vX.Y.Z tag (or, when no tag
 *          exists yet, from the manifest version) and the commits since then,
 *          using conventional-commit rules. BUMP=auto|patch|minor|major
 *          overrides the automatic choice. Writes key=value pairs to
 *          $GITHUB_OUTPUT when set, otherwise prints them.
 * apply:   writes <version> into projects/numeric-formatter/package.json and
 *          turns the first "**Unreleased**" changelog heading of each README
 *          into "**<version>**", saving the block as release notes.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LIB_MANIFEST_REL = path.join('projects', 'numeric-formatter', 'package.json');
const LIB_MANIFEST = path.join(REPO_ROOT, LIB_MANIFEST_REL);
const READMES = [path.join(REPO_ROOT, 'README.md'), path.join(REPO_ROOT, 'projects', 'numeric-formatter', 'README.md')];
const LEVELS = ['patch', 'minor', 'major'];

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
}

function readManifestVersion() {
  const pkg = JSON.parse(fs.readFileSync(LIB_MANIFEST, 'utf8'));
  return String(pkg.version || '').trim();
}

function parseSemver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value).trim());
  if (!match) {
    return null;
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function bump(version, level) {
  const base = parseSemver(version);
  if (!base) {
    throw new Error('Cannot parse version "' + version + '" (only plain X.Y.Z is supported)');
  }
  if (level === 'major') return (base.major + 1) + '.0.0';
  if (level === 'minor') return base.major + '.' + (base.minor + 1) + '.0';
  return base.major + '.' + base.minor + '.' + (base.patch + 1);
}

function highestTag() {
  const raw = git(['tag', '--list', 'v*']);
  const tags = raw.split('\n').filter((line) => /^v\d+\.\d+\.\d+$/.test(line.trim()));
  if (!tags.length) {
    return null;
  }
  let best = tags[0].trim();
  for (const tag of tags) {
    const t = tag.trim();
    if (compareSemver(parseSemver(t), parseSemver(best)) > 0) {
      best = t;
    }
  }
  return best;
}

function baseFromManifest() {
  // The last commit that touched the library manifest is where the current
  // published version came from when no release tag exists yet.
  try {
    const commit = git(['log', '-1', '--format=%H', '-Gversion', '--', LIB_MANIFEST_REL]);
    return commit.split('\n')[0].trim();
  } catch (error) {
    return '';
  }
}

function levelForCommit(subject, body) {
  if (/^[a-z]+(\([^)]*\))?!:/i.test(subject) || /^BREAKING[ -]CHANGE:/m.test(body || '')) {
    return 'major';
  }
  if (/^feat(\([^)]*\))?:/i.test(subject)) {
    return 'minor';
  }
  return 'patch';
}

function maxLevel(levels) {
  let result = null;
  for (const level of levels) {
    if (result === null || LEVELS.indexOf(level) > LEVELS.indexOf(result)) {
      result = level;
    }
  }
  return result;
}

function compute() {
  const requested = (process.env.BUMP || 'auto').trim().toLowerCase();
  if (requested !== 'auto' && LEVELS.indexOf(requested) === -1) {
    throw new Error('BUMP must be one of auto, patch, minor, major (got "' + requested + '")');
  }

  const tag = highestTag();
  let previous;
  let base;
  let baseTag = '';
  if (tag) {
    previous = tag.slice(1);
    base = tag;
    baseTag = tag;
  } else {
    previous = readManifestVersion();
    if (!parseSemver(previous)) {
      throw new Error('Manifest version in ' + LIB_MANIFEST_REL + ' is not X.Y.Z: "' + previous + '"');
    }
    base = baseFromManifest();
  }

  const logArgs = ['log', '--no-merges', '--format=%s%x1f%b%x1e'];
  if (base) {
    logArgs.push(base + '..HEAD');
  } else {
    logArgs.push('HEAD');
  }
  const raw = git(logArgs);
  const subjects = [];
  const levels = [];
  for (const record of raw.split('\x1e')) {
    const entry = record.replace(/^\n+/, '');
    if (!entry.trim()) {
      continue;
    }
    const parts = entry.split('\x1f');
    const subject = (parts[0] || '').trim();
    const body = parts.slice(1).join('\x1f');
    if (!subject || subject.indexOf('chore(release):') === 0) {
      continue;
    }
    subjects.push(subject);
    levels.push(levelForCommit(subject, body));
  }

  let skip = false;
  let level;
  if (requested !== 'auto') {
    level = requested;
  } else if (subjects.length === 0) {
    skip = true;
    level = 'none';
  } else {
    level = maxLevel(levels);
  }

  const version = skip ? previous : bump(previous, level);
  return {
    version,
    previous,
    bump: level,
    base: baseTag || (base ? base.slice(0, 7) : 'none'),
    base_tag: baseTag,
    skip: skip ? 'true' : 'false',
    commit_count: String(subjects.length)
  };
}

function writeOutputs(values) {
  const lines = Object.keys(values).map((key) => key + '=' + values[key]);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  }
  lines.forEach((line) => console.log(line));
}

function captureUnreleasedBlock(lines) {
  const notes = [];
  let inside = false;
  for (const line of lines) {
    if (!inside) {
      if (/^\*\*Unreleased\*\*\s*$/.test(line)) {
        inside = true;
      }
      continue;
    }
    if (/^\*\*\d+\.\d+\.\d+\*\*/.test(line)) {
      break;
    }
    notes.push(line);
  }
  return notes.join('\n').trim();
}

function apply(version) {
  if (!parseSemver(version) || String(version).charAt(0) === 'v') {
    throw new Error('apply needs a plain X.Y.Z version, got "' + version + '"');
  }
  const changed = [];

  const rawManifest = fs.readFileSync(LIB_MANIFEST, 'utf8');
  const manifest = JSON.parse(rawManifest);
  manifest.version = version;
  const hadNewline = rawManifest.endsWith('\n');
  const nextManifest = JSON.stringify(manifest, null, 2) + (hadNewline ? '\n' : '');
  if (nextManifest !== rawManifest) {
    fs.writeFileSync(LIB_MANIFEST, nextManifest);
    changed.push(LIB_MANIFEST_REL);
  }

  let notes = '';
  for (const readme of READMES) {
    const rel = path.relative(REPO_ROOT, readme);
    if (!fs.existsSync(readme)) {
      console.log('::notice::No README at ' + rel);
      continue;
    }
    const raw = fs.readFileSync(readme, 'utf8');
    const lines = raw.split('\n');
    const index = lines.findIndex((line) => /^\*\*Unreleased\*\*\s*\r?$/.test(line));
    if (index === -1) {
      console.log('::notice::No Unreleased heading in ' + rel);
      continue;
    }
    const captured = captureUnreleasedBlock(lines);
    if (!notes && captured) {
      notes = captured;
    }
    lines[index] = '**' + version + '**';
    const next = lines.join('\n');
    if (next !== raw) {
      fs.writeFileSync(readme, next);
      changed.push(rel);
    }
  }

  const notesFile = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'release-notes.md');
  let hasNotes = false;
  if (notes) {
    fs.writeFileSync(notesFile, notes + '\n');
    hasNotes = true;
  } else {
    try {
      fs.unlinkSync(notesFile);
    } catch (error) {
      // nothing to remove
    }
  }
  writeOutputs({ has_notes: hasNotes ? 'true' : 'false', notes_file: notesFile });
  console.log('changed files: ' + (changed.length ? changed.join(', ') : '(none)'));
}

function selftest() {
  const failures = [];
  const check = (name, actual, expected) => {
    if (actual !== expected) {
      failures.push(name + ': expected ' + expected + ', got ' + actual);
    }
  };
  check('feat -> minor', levelForCommit('feat: add something', ''), 'minor');
  check('feat(scope) -> minor', levelForCommit('feat(input): add something', ''), 'minor');
  check('fix -> patch', levelForCommit('fix: repair thing', ''), 'patch');
  check('fix! -> major', levelForCommit('fix!: drop old behaviour', ''), 'major');
  check('type(scope)! -> major', levelForCommit('chore(api)!: rework', ''), 'major');
  check('BREAKING CHANGE footer -> major', levelForCommit('fix: thing', 'Some text\n\nBREAKING CHANGE: everything'), 'major');
  check('non conventional -> patch', levelForCommit('Fix HIGH-severity validation bugs', ''), 'patch');
  check('prose mentioning breaking change -> patch', levelForCommit('fix: tidy', 'No breaking change here'), 'patch');
  check('bump patch', bump('1.2.4', 'patch'), '1.2.5');
  check('bump minor', bump('1.2.4', 'minor'), '1.3.0');
  check('bump major', bump('1.2.4', 'major'), '2.0.0');
  check('maxLevel', maxLevel(['patch', 'minor', 'patch']), 'minor');
  check('maxLevel empty', maxLevel([]), null);
  check('parse', parseSemver('v1.2.4').minor, 2);
  check('parse prerelease', parseSemver('1.2.4-rc.1'), null);
  if (failures.length) {
    failures.forEach((failure) => console.error('SELFTEST FAIL ' + failure));
    process.exit(1);
  }
  console.log('selftest: all checks passed');
}

function main() {
  const command = process.argv[2];
  const argument = process.argv[3];
  if (command === 'compute') {
    const values = compute();
    writeOutputs(values);
    if (values.skip === 'true') {
      console.log('::notice::No release-worthy commits since ' + values.base + '; skipping');
    } else {
      console.log('next version: ' + values.version + ' (' + values.bump + ' bump from ' + values.previous + ', base ' + values.base + ', ' + values.commit_count + ' commit(s))');
    }
  } else if (command === 'apply') {
    apply(argument);
  } else if (command === 'selftest') {
    selftest();
  } else {
    console.error('Usage: release-version.js compute | apply <version> | selftest');
    process.exit(2);
  }
}

try {
  main();
} catch (error) {
  console.error('release-version: ' + (error && error.message ? error.message : error));
  process.exit(1);
}
