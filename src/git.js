'use strict';

// Thin wrapper around the git CLI. Every call is scoped to a repo path.

const { execFile } = require('child_process');
const path = require('path');
const { logCommand } = require('./store');

// ASCII unit separator — never appears in commit messages, safe field delimiter.
const SEP = '\x1f';

// Subcommands that change state — these are worth recording in the action log.
// devtrack's own read polls (status, log, for-each-ref…) are intentionally skipped.
const MUTATING = new Set([
  'push', 'commit', 'merge', 'rebase', 'reset', 'checkout', 'switch',
  'pull', 'cherry-pick', 'revert', 'tag', 'clean',
]);
function isMutating(args) {
  if (args[0] === 'branch') return args.some((a) => /^-[dDm]$/.test(a));
  if (args[0] === 'stash') return ['drop', 'apply', 'pop', 'clear', 'push', 'save'].includes(args[1]);
  return MUTATING.has(args[0]);
}

function git(repoPath, args, { timeout = 8000, now = Date.now() } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', repoPath, ...args],
      { timeout, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (isMutating(args)) {
          logCommand({
            repo: path.basename(repoPath),
            repoPath,
            command: 'git ' + args.join(' '),
            success: !err,
            error: err ? (stderr || err.message || '').toString().trim().split('\n')[0] : null,
            time: now,
          });
        }
        if (err) {
          err.stderr = (stderr || '').toString();
          return reject(err);
        }
        resolve(stdout.toString());
      }
    );
  });
}

async function repoInfo(repoPath) {
  const current = (await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();

  // Ahead / behind vs upstream (0/0 if no upstream).
  let ahead = 0;
  let behind = 0;
  try {
    const counts = (
      await git(repoPath, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'])
    ).trim();
    const [b, a] = counts.split(/\s+/).map((n) => parseInt(n, 10) || 0);
    behind = b;
    ahead = a;
  } catch {
    /* no upstream configured */
  }

  // Working tree status.
  const status = (await git(repoPath, ['status', '--porcelain'])).split('\n').filter(Boolean);
  let modified = 0;
  let staged = 0;
  let untracked = 0;
  for (const line of status) {
    const x = line[0];
    const y = line[1];
    if (x === '?' && y === '?') untracked++;
    else {
      if (x !== ' ' && x !== '?') staged++;
      if (y !== ' ' && y !== '?') modified++;
    }
  }

  // Recent commits.
  const log = (await git(repoPath, ['log', '-10', `--pretty=format:%h${SEP}%s${SEP}%cr${SEP}%an`]))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, subject, date, author] = l.split(SEP);
      return { hash, subject, date, author };
    });

  return { current, ahead, behind, modified, staged, untracked, recentCommits: log };
}

async function listBranches(repoPath) {
  const current = (await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();

  // Merged branches (into current HEAD).
  const mergedSet = new Set(
    (await git(repoPath, ['branch', '--merged']))
      .split('\n')
      .map((l) => l.replace('*', '').trim())
      .filter(Boolean)
  );

  const fmt = `%(refname:short)${SEP}%(objectname:short)${SEP}%(contents:subject)`;

  const local = (await git(repoPath, ['for-each-ref', `--format=${fmt}`, 'refs/heads/']))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, commit, subject] = l.split(SEP);
      return {
        name,
        type: 'local',
        current: name === current,
        merged: mergedSet.has(name),
        commit: subject || commit,
      };
    });

  const remote = (await git(repoPath, ['for-each-ref', `--format=${fmt}`, 'refs/remotes/']))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, commit, subject] = l.split(SEP);
      return { name, commit, subject };
    })
    // Drop the symbolic "<remote>/HEAD" pointer rows.
    .filter((r) => !/\/HEAD$/.test(r.name))
    .map((r) => ({
      name: r.name,
      type: 'remote',
      current: false,
      merged: mergedSet.has(r.name),
      commit: r.subject || r.commit,
    }));

  return { local, remote, current };
}

async function deleteBranches(repoPath, branches) {
  const results = [];
  for (const b of branches) {
    try {
      if (b.type === 'remote') {
        // refs/remotes/<remote>/<branch>  ->  push <remote> --delete <branch>
        const parts = b.name.split('/');
        const remote = parts.shift();
        const branch = parts.join('/');
        await git(repoPath, ['push', remote, '--delete', branch], { timeout: 20000 });
      } else {
        await git(repoPath, ['branch', '-D', b.name]);
      }
      results.push({ name: b.name, success: true });
    } catch (err) {
      results.push({
        name: b.name,
        success: false,
        error: (err.stderr || err.message || 'failed').trim().split('\n')[0],
      });
    }
  }
  return results;
}

async function listStashes(repoPath) {
  const out = await git(repoPath, ['stash', 'list', `--pretty=format:%gd${SEP}%gs${SEP}%cr${SEP}%h`]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l, i) => {
      const [ref, message, date, hash] = l.split(SEP);
      const m = ref && ref.match(/stash@\{(\d+)\}/);
      return {
        index: m ? parseInt(m[1], 10) : i,
        message: (message || '').replace(/^WIP on /, '').replace(/^On /, ''),
        date,
        hash,
      };
    });
}

// Commits authored by `author` since `sinceISO`, for the standup helper.
// Looks across all local branches (--all) so work on any branch is captured.
async function commitsSince(repoPath, sinceISO, author) {
  const args = [
    'log', '--all', '--no-merges',
    `--since=${sinceISO}`,
    `--pretty=format:%h${SEP}%s${SEP}%cI${SEP}%an${SEP}%D`,
  ];
  if (author) args.push(`--author=${author}`);
  const out = await git(repoPath, args);
  const seen = new Set();
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, subject, iso, an, refs] = l.split(SEP);
      return { hash, subject, iso, author: an, refs: (refs || '').trim() };
    })
    // --all can surface the same commit on multiple refs; de-dupe by hash.
    .filter((c) => (seen.has(c.hash) ? false : seen.add(c.hash)));
}

// Cheap working-tree summary for the multi-repo "uncommitted changes" view.
async function quickStatus(repoPath) {
  const current = (await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const lines = (await git(repoPath, ['status', '--porcelain'])).split('\n').filter(Boolean);
  let modified = 0, staged = 0, untracked = 0;
  for (const line of lines) {
    const x = line[0], y = line[1];
    if (x === '?' && y === '?') untracked++;
    else {
      if (x !== ' ' && x !== '?') staged++;
      if (y !== ' ' && y !== '?') modified++;
    }
  }
  return { current, modified, staged, untracked, dirty: lines.length > 0 };
}

// Inspect a single stash without applying it: per-file add/delete counts plus
// the patch, so the user can judge whether a stash is worth keeping.
// `full: true` widens the diff context so each file comes back in its entirety
// (unchanged lines included), for a whole-file view with changes highlighted.
async function stashShow(repoPath, index, { full = false } = {}) {
  const ref = `stash@{${parseInt(index, 10)}}`;

  // --numstat: "<added>\t<deleted>\t<path>" per file ('-' for binary files).
  const numstat = (await git(repoPath, ['stash', 'show', '--numstat', ref]).catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [add, del, ...rest] = l.split('\t');
      return {
        path: rest.join('\t'),
        additions: add === '-' ? null : parseInt(add, 10),
        deletions: del === '-' ? null : parseInt(del, 10),
        binary: add === '-' && del === '-',
      };
    });

  // Unified diff of the stashed changes (read-only — never touches the tree).
  // -U100000 effectively asks git for unlimited context = the full file.
  const args = ['stash', 'show', '-p'];
  if (full) args.push('-U100000');
  args.push(ref);
  const diff = await git(repoPath, args, { timeout: 20000 });

  return { index: parseInt(index, 10), full, files: numstat, diff };
}

const stashDrop = (p, i) => git(p, ['stash', 'drop', `stash@{${i}}`]);
const stashApply = (p, i) => git(p, ['stash', 'apply', `stash@{${i}}`]);
const stashPop = (p, i) => git(p, ['stash', 'pop', `stash@{${i}}`]);
const stashClear = (p) => git(p, ['stash', 'clear']);

// Commits on `branch` that are not reachable from main/master, with a flag
// indicating whether each commit has been pushed to its remote tracking branch.
async function branchUnmergedCommits(repoPath, branch) {
  let base = null;
  for (const candidate of ['main', 'master', 'develop']) {
    try {
      await git(repoPath, ['rev-parse', '--verify', candidate]);
      base = candidate;
      break;
    } catch { /* try next */ }
  }
  if (!base) return { commits: [], base: null, branch };

  const fmt = `%h${SEP}%s${SEP}%cr${SEP}%an${SEP}%H`;
  let out = '';
  try {
    out = await git(repoPath, ['log', `${base}..${branch}`, `--pretty=format:${fmt}`, '--no-merges']);
  } catch {
    return { commits: [], base, branch };
  }

  const commits = out.split('\n').filter(Boolean).map((l) => {
    const [hash, subject, date, author, fullHash] = l.split(SEP);
    return { hash, subject, date, author, fullHash, pushed: false };
  });

  if (!commits.length) return { commits: [], base, branch };

  // Which commits are NOT yet on the remote tracking branch?
  const unpushedHashes = new Set();
  try {
    const unpushed = await git(repoPath, ['log', `origin/${branch}..${branch}`, '--pretty=format:%H']);
    unpushed.split('\n').filter(Boolean).forEach((h) => unpushedHashes.add(h.trim()));
  } catch {
    // No upstream configured — all commits are local-only.
    commits.forEach((c) => unpushedHashes.add(c.fullHash));
  }

  commits.forEach((c) => {
    c.pushed = !unpushedHashes.has(c.fullHash);
    delete c.fullHash;
  });

  return { commits, base, branch };
}

// Full diff + per-file stats for a single commit (read-only, never touches the tree).
async function commitShow(repoPath, hash, { full = false } = {}) {
  const safeHash = (hash || '').replace(/[^a-f0-9A-F]/g, '').slice(0, 40);
  if (!safeHash) throw new Error('invalid commit hash');

  // Per-file add/delete counts (empty --format= suppresses the commit header).
  const numstatOut = (await git(repoPath, ['show', '--numstat', '--format=', safeHash]).catch(() => ''));
  const files = numstatOut.split('\n').filter(Boolean).map((l) => {
    const [add, del, ...rest] = l.split('\t');
    return {
      path: rest.join('\t'),
      additions: add === '-' ? null : parseInt(add, 10),
      deletions: del === '-' ? null : parseInt(del, 10),
      binary: add === '-',
    };
  });

  // Commit metadata without the patch.
  const metaOut = (await git(repoPath, ['show', '--no-patch',
    `--pretty=format:%h${SEP}%s${SEP}%cr${SEP}%an${SEP}%b`, safeHash])).trim();
  const parts = metaOut.split(SEP);
  const [shortHash, subject, date, author] = parts;
  const body = parts.slice(4).join('').trim();

  // Unified diff — -U100000 gives unlimited context (whole-file mode).
  const diffArgs = ['show', '-p'];
  if (full) diffArgs.push('-U100000');
  diffArgs.push(safeHash);
  const diff = await git(repoPath, diffArgs, { timeout: 20000 });

  return { hash: shortHash, subject, date, author, body, files, diff };
}

module.exports = {
  git,
  repoInfo,
  listBranches,
  deleteBranches,
  commitsSince,
  quickStatus,
  listStashes,
  stashShow,
  stashDrop,
  stashApply,
  stashPop,
  stashClear,
  branchUnmergedCommits,
  commitShow,
};
