'use strict';

// Thin wrapper around the git CLI. Every call is scoped to a repo path.

const { execFile } = require('child_process');

// ASCII unit separator — never appears in commit messages, safe field delimiter.
const SEP = '\x1f';

function git(repoPath, args, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', repoPath, ...args],
      { timeout, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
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

const stashDrop = (p, i) => git(p, ['stash', 'drop', `stash@{${i}}`]);
const stashApply = (p, i) => git(p, ['stash', 'apply', `stash@{${i}}`]);
const stashPop = (p, i) => git(p, ['stash', 'pop', `stash@{${i}}`]);
const stashClear = (p) => git(p, ['stash', 'clear']);

module.exports = {
  git,
  repoInfo,
  listBranches,
  deleteBranches,
  listStashes,
  stashDrop,
  stashApply,
  stashPop,
  stashClear,
};
