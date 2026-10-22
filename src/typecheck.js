'use strict';

// Runs the target repo's own TypeScript type-checker (its `typecheck` script
// via pnpm, or a local `tsc --noEmit` — never installs anything, same policy
// as lint.js) and normalizes the diagnostics into the same { files,
// errorCount, warningCount } shape lint.summarize() produces, so the UI can
// render both with one shared file-tree component.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Points at tsc's actual JS entry point (not the node_modules/.bin shim) so
// it can be run with `node <path>` directly — the .bin shim is a shell script
// on POSIX and an extensionless file on Windows that execFile() can't launch
// without a shell.
function findTscBin(repoPath) {
  const bin = path.join(repoPath, 'node_modules', 'typescript', 'lib', 'tsc.js');
  return fs.existsSync(bin) ? bin : null;
}

function readPkgScripts(repoPath) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoPath, 'package.json'), 'utf8'));
    return pkg.scripts || {};
  } catch {
    return {};
  }
}

function hasTsconfig(repoPath) {
  return fs.existsSync(path.join(repoPath, 'tsconfig.json'));
}

// Matches tsc's non-pretty diagnostic format, e.g.:
//   src/foo.ts(12,34): error TS2322: Type 'string' is not assignable to type 'number'.
const DIAG_RE = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.+)$/;

function diagnosticLines(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => DIAG_RE.test(l));
}

// pnpm/npm print a "> pkg@version scriptname" (and "> actual command") banner
// to stdout/stderr before running the script — strip those so error messages
// surface the real failure instead of this lifecycle noise.
function firstRealLine(text) {
  const line = (text || '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !/^>\s/.test(l));
  return line || '';
}

// Runs type-checking against `repoPath`, preferring the repo's own
// `typecheck` package.json script (via pnpm) and falling back to its local
// `tsc --noEmit`. Resolves with the raw diagnostic text; rejects with a
// friendly, actionable message when neither is available.
function runTypecheck(repoPath) {
  return new Promise((resolve, reject) => {
    const opts = { cwd: repoPath, timeout: 5 * 60 * 1000, maxBuffer: 100 * 1024 * 1024 };

    function handle(missingBinMessage) {
      return (err, stdout, stderr) => {
        // tsc (and scripts that wrap it) exit 1 when there are type errors —
        // that's a normal result, not a failure.
        if (err && err.killed) {
          return reject(new Error('Type check timed out after 5 minutes.'));
        }
        if (err && err.code === 'ENOENT') {
          return reject(new Error(missingBinMessage));
        }
        const text = (stdout || '') + '\n' + (stderr || '');
        if (diagnosticLines(text).length) return resolve(text);
        if (err) {
          return reject(new Error(firstRealLine(stderr) || firstRealLine(stdout) || err.message || 'type check failed'));
        }
        resolve(''); // clean run, no diagnostics
      };
    }

    const scripts = readPkgScripts(repoPath);
    if (scripts.typecheck) {
      // Run via `npm run`, not the project's own package manager (pnpm/yarn/…):
      // npm ships with node and `npm run <script>` just reads package.json and
      // executes it with node_modules/.bin on PATH, regardless of which tool
      // installed the dependencies. `shell: true` is required on Windows,
      // where npm is an `npm.cmd` shim that execFile can't launch directly.
      // No extra flags appended here: pnpm/npm tack `-- extra args` onto the
      // end of the whole script string, which can attach to the wrong command
      // in a chained script (e.g. `tsc --noEmit && next build`). Piped (non-TTY)
      // stdout already makes tsc non-pretty by default, so this isn't needed.
      execFile(
        'npm',
        ['run', 'typecheck'],
        { ...opts, shell: true },
        handle('`npm` was not found on PATH.')
      );
      return;
    }

    const tsc = findTscBin(repoPath);
    if (tsc && hasTsconfig(repoPath)) {
      execFile(
        process.execPath,
        [tsc, '--noEmit', '--pretty', 'false'],
        opts,
        handle('`tsc` was not found.')
      );
      return;
    }

    reject(new Error('No `typecheck` script in package.json and no local TypeScript compiler found. Add a `typecheck` script (e.g. "tsc --noEmit") or run `npm install typescript --save-dev`.'));
  });
}

// Parses tsc's raw diagnostic text into { files, errorCount, warningCount },
// matching lint.summarize()'s shape (TS error codes fill the `ruleId` slot).
function summarize(raw, repoPath) {
  const byFile = new Map();
  let errorCount = 0;
  let warningCount = 0;

  raw.split('\n').forEach((line) => {
    const m = DIAG_RE.exec(line.trim());
    if (!m) return;
    const [, file, lineNo, col, severity, code, message] = m;
    const rel = path.isAbsolute(file) ? path.relative(repoPath, file) : file;
    if (!byFile.has(rel)) byFile.set(rel, { path: rel, errorCount: 0, warningCount: 0, messages: [] });
    const entry = byFile.get(rel);
    if (severity === 'error') { entry.errorCount++; errorCount++; }
    else { entry.warningCount++; warningCount++; }
    entry.messages.push({ line: Number(lineNo), column: Number(col), severity, message, ruleId: code });
  });

  const files = [...byFile.values()].sort((a, b) => (b.errorCount - a.errorCount) || (b.warningCount - a.warningCount));
  return { files, errorCount, warningCount };
}

module.exports = { runTypecheck, summarize };
