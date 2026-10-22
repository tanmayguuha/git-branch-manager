'use strict';

// Runs the target repo's own ESLint (never installs anything) and normalizes
// the report so the UI can show which files have which issues.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Points at ESLint's actual JS entry point (not the node_modules/.bin shim) so
// it can be run with `node <path>` directly — the .bin shim is a shell script
// on POSIX and an extensionless file on Windows that execFile() can't launch
// without a shell.
function findEslintBin(repoPath) {
  const bin = path.join(repoPath, 'node_modules', 'eslint', 'bin', 'eslint.js');
  return fs.existsSync(bin) ? bin : null;
}

function readPkgEslintConfig(repoPath) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoPath, 'package.json'), 'utf8'));
    return pkg.eslintConfig || null;
  } catch {
    return null;
  }
}

const CONFIG_FILES = [
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts',
  '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml',
];

function hasConfig(repoPath) {
  return CONFIG_FILES.some((f) => fs.existsSync(path.join(repoPath, f))) || !!readPkgEslintConfig(repoPath);
}

// Resolves `target` (a relative path the user typed) against `repoPath` and
// makes sure it doesn't escape it via `..` — returns null (meaning "lint
// everything") for an empty target, or throws for an out-of-repo path.
function resolveTarget(repoPath, target) {
  if (!target || !target.trim()) return null;
  const rel = target.trim();
  const abs = path.resolve(repoPath, rel);
  if (abs !== repoPath && !abs.startsWith(repoPath + path.sep)) {
    throw new Error('Path must be inside the repository.');
  }
  if (!fs.existsSync(abs)) {
    throw new Error('No such file or directory: ' + rel);
  }
  return rel;
}

// Resolves and runs ESLint against `repoPath` (optionally scoped to a single
// relative `target` file/directory within it), returning its raw JSON report.
// Rejects with a friendly, actionable message when ESLint (or its config)
// isn't set up — this never falls back to `npx` so it can't trigger installs.
function runEslint(repoPath, target) {
  return new Promise((resolve, reject) => {
    const bin = findEslintBin(repoPath);
    if (!bin) {
      return reject(new Error('ESLint is not installed in this project. Run `npm install eslint --save-dev` to enable this.'));
    }
    if (!hasConfig(repoPath)) {
      return reject(new Error('No ESLint configuration found in this project.'));
    }
    let rel;
    try {
      rel = resolveTarget(repoPath, target);
    } catch (e) {
      return reject(e);
    }
    // Run ESLint's JS entry point through the current `node` binary, with cwd
    // set to repoPath — keeps error output short (no leaked absolute paths)
    // and works cross-platform without needing a shell. Large/type-aware
    // projects can take a while, so give ESLint several minutes rather than
    // the previous 30s.
    execFile(
      process.execPath,
      [bin, rel || '.', '--format', 'json'],
      { cwd: repoPath, timeout: 5 * 60 * 1000, maxBuffer: 100 * 1024 * 1024 },
      (err, stdout, stderr) => {
        // ESLint exits 1 when it finds lint errors — that's a normal result, not a failure.
        if (!stdout) {
          if (err && err.killed) {
            return reject(new Error('ESLint timed out after 5 minutes.'));
          }
          return reject(new Error((stderr || (err && err.message) || 'eslint failed').toString().trim().split('\n')[0]));
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('could not parse eslint output'));
        }
      }
    );
  });
}

// Flattens eslint's raw per-file JSON into { files, errorCount, warningCount, filesLinted }.
function summarize(results, repoPath) {
  let errorCount = 0;
  let warningCount = 0;
  const files = results
    .filter((r) => r.messages && r.messages.length)
    .map((r) => {
      errorCount += r.errorCount;
      warningCount += r.warningCount;
      return {
        path: path.relative(repoPath, r.filePath),
        errorCount: r.errorCount,
        warningCount: r.warningCount,
        messages: r.messages.map((m) => ({
          line: m.line,
          column: m.column,
          severity: m.severity === 2 ? 'error' : 'warning',
          message: m.message,
          ruleId: m.ruleId,
        })),
      };
    })
    .sort((a, b) => (b.errorCount - a.errorCount) || (b.warningCount - a.warningCount));

  return { files, errorCount, warningCount, filesLinted: results.length };
}

module.exports = { runEslint, summarize };
