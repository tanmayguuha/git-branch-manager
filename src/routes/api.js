'use strict';

const express = require('express');
const path = require('path');
const os = require('os');
const fs = require('fs');

const { readPings, sessionsFor } = require('../tracker');
const store = require('../store');
const system = require('../system');
const git = require('../git');
const lint = require('../lint');
const typecheck = require('../typecheck');

const router = express.Router();

// Finds git repos under the home directory (max depth 4), plus the active
// repo even if it lives outside that tree (a different drive, a mapped
// network path, etc) — otherwise the standup helper and uncommitted-changes
// overview would never see the very project devtrack is pointed at. Shared
// by the project switcher, standup helper and the uncommitted-changes
// overview. A plain recursive walk (rather than shelling out to the Unix
// `find` command) so this works on native Windows too, not just POSIX shells.
function scanRepos() {
  const home = os.homedir();
  const maxDepth = 4;
  const results = [];
  const seen = new Set();

  function add(repoPath) {
    if (seen.has(repoPath)) return;
    seen.add(repoPath);
    results.push({ name: path.basename(repoPath), path: repoPath });
  }

  function walk(dir, depth) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // permission denied, etc — skip this branch
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === '.git') {
        add(dir);
        continue;
      }
      if (entry.name === 'node_modules') continue;
      if (depth < maxDepth) walk(path.join(dir, entry.name), depth + 1);
    }
  }

  walk(home, 1);

  if (fs.existsSync(path.join(activeRepo, '.git'))) add(activeRepo);

  return results;
}

// Run an async fn over items with limited concurrency (keeps multi-repo git
// scans from spawning dozens of processes at once).
async function mapLimit(items, limit, fn) {
  const out = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// The repo devtrack was launched from. Mutable so the UI can switch projects.
let activeRepo = process.env.DEVTRACK_CWD || process.cwd();

// ---------------------------------------------------------------------------
// Project / repo selection
// ---------------------------------------------------------------------------

// Returns the repo devtrack was launched from (or the last switched-to repo).
router.get('/current-repo', (req, res) => {
  res.json({ repoPath: activeRepo, name: path.basename(activeRepo) });
});

// Scans home directory for git repos (max depth 4).
router.get('/scan-repos', (req, res) => {
  res.json(scanRepos());
});

// Switch active repo (stored in memory for this server process).
router.post('/switch-repo', (req, res) => {
  const { repoPath } = req.body || {};
  if (repoPath) activeRepo = repoPath;
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Time-tracking summary (Dashboard)
// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;

router.get('/summary', (req, res) => {
  const pings = readPings();
  const now = Date.now();
  const weekAgo = now - 7 * DAY;

  // Group pings by project path.
  const byProject = new Map();
  for (const p of pings) {
    if (!byProject.has(p.path)) byProject.set(p.path, []);
    byProject.get(p.path).push(p);
  }

  const weekly = [];
  const daily = {}; // { 'YYYY-MM-DD': { projectName: ms } }

  for (const [projPath, projPings] of byProject) {
    const name = path.basename(projPath);
    const sessions = sessionsFor(projPings);
    let totalMs = 0;
    let sessionCount = 0;
    for (const s of sessions) {
      if (s.end < weekAgo) continue;
      totalMs += s.ms;
      sessionCount++;
      const key = new Date(s.start).toISOString().slice(0, 10);
      daily[key] = daily[key] || {};
      daily[key][name] = (daily[key][name] || 0) + s.ms;
    }
    if (totalMs > 0) weekly.push({ name, path: projPath, totalMs, sessions: sessionCount });
  }

  weekly.sort((a, b) => b.totalMs - a.totalMs);
  res.json({ weekly, daily });
});

router.get('/sessions', (req, res) => {
  const pings = readPings();
  const byProject = new Map();
  for (const p of pings) {
    if (!byProject.has(p.path)) byProject.set(p.path, []);
    byProject.get(p.path).push(p);
  }
  let all = [];
  for (const [projPath, projPings] of byProject) {
    const name = path.basename(projPath);
    for (const s of sessionsFor(projPings)) {
      all.push({ name, path: projPath, start: s.start, end: s.end, ms: s.ms });
    }
  }
  all.sort((a, b) => b.start - a.start);
  res.json(all.slice(0, 200));
});

// ---------------------------------------------------------------------------
// Repo detail / branches / stashes
// ---------------------------------------------------------------------------

const pickRepo = (req) => (req.body && req.body.repoPath) || activeRepo;

router.post('/repo/info', async (req, res) => {
  try {
    res.json(await git.repoInfo(pickRepo(req)));
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/branches', async (req, res) => {
  try {
    res.json(await git.listBranches(pickRepo(req)));
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/branches/delete', async (req, res) => {
  try {
    const branches = (req.body && req.body.branches) || [];
    res.json({ results: await git.deleteBranches(pickRepo(req), branches) });
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/branches/unmerged-commits', async (req, res) => {
  try {
    const { branch } = req.body || {};
    if (!branch) return res.status(400).json({ error: 'branch is required' });
    res.json(await git.branchUnmergedCommits(pickRepo(req), branch));
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/commits/show', async (req, res) => {
  try {
    const { hash, full } = req.body || {};
    if (!hash) return res.status(400).json({ error: 'hash is required' });
    res.json(await git.commitShow(pickRepo(req), hash, { full: !!full }));
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/stashes', async (req, res) => {
  try {
    res.json(await git.listStashes(pickRepo(req)));
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/stashes/show', async (req, res) => {
  try {
    res.json(await git.stashShow(pickRepo(req), req.body.index, { full: !!req.body.full }));
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/stashes/drop', async (req, res) => {
  try {
    await git.stashDrop(pickRepo(req), req.body.index);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/stashes/apply', async (req, res) => {
  try {
    await git.stashApply(pickRepo(req), req.body.index);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/stashes/pop', async (req, res) => {
  try {
    await git.stashPop(pickRepo(req), req.body.index);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

router.post('/stashes/drop-all', async (req, res) => {
  try {
    await git.stashClear(pickRepo(req));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || 'git error').trim() });
  }
});

// ---------------------------------------------------------------------------
// Standup helper — commits across all repos within a time window
// ---------------------------------------------------------------------------

router.post('/standup', async (req, res) => {
  const { range = 'yesterday', author, repoPath } = req.body || {};

  // Resolve the time window into a git --since string.
  const now = new Date();
  let since;
  if (range === 'today') {
    since = new Date(now); since.setHours(0, 0, 0, 0);
  } else if (range === 'week') {
    since = new Date(now.getTime() - 7 * DAY);
  } else { // yesterday → since the start of yesterday
    since = new Date(now); since.setDate(now.getDate() - 1); since.setHours(0, 0, 0, 0);
  }
  const sinceISO = since.toISOString();

  // Default the author to the active repo's configured git user.
  let who = author;
  if (!who) {
    try { who = (await git.git(repoPath || activeRepo, ['config', 'user.name'])).trim(); } catch { who = ''; }
  }

  const repos = scanRepos();
  const results = await mapLimit(repos, 6, async (r) => {
    try {
      const commits = await git.commitsSince(r.path, sinceISO, who);
      return commits.length ? { name: r.name, path: r.path, commits } : null;
    } catch {
      return null;
    }
  });

  res.json({
    range,
    author: who,
    since: sinceISO,
    repos: results.filter(Boolean),
  });
});

// ---------------------------------------------------------------------------
// Uncommitted-changes overview — dirty working trees across all repos
// ---------------------------------------------------------------------------

router.get('/dirty', async (req, res) => {
  const repos = scanRepos();
  const results = await mapLimit(repos, 6, async (r) => {
    try {
      const s = await git.quickStatus(r.path);
      return s.dirty ? { name: r.name, path: r.path, ...s } : null;
    } catch {
      return null;
    }
  });
  res.json({ repos: results.filter(Boolean) });
});

// ---------------------------------------------------------------------------
// Per-branch notes
// ---------------------------------------------------------------------------

router.post('/notes', (req, res) => {
  res.json({ notes: store.getNotes(pickRepo(req)) });
});

router.post('/notes/save', (req, res) => {
  const { branch, text } = req.body || {};
  if (!branch) return res.status(400).json({ error: 'branch is required' });
  store.setNote(pickRepo(req), branch, text || '', Date.now());
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// ESLint issues
// ---------------------------------------------------------------------------

router.post('/lint', async (req, res) => {
  const repoPath = pickRepo(req);
  try {
    const results = await lint.runEslint(repoPath, req.body && req.body.path);
    res.json(lint.summarize(results, repoPath));
  } catch (err) {
    res.status(500).json({ error: err.message || 'lint failed' });
  }
});

// ---------------------------------------------------------------------------
// TypeScript type-check
// ---------------------------------------------------------------------------

router.post('/typecheck', async (req, res) => {
  const repoPath = pickRepo(req);
  try {
    const raw = await typecheck.runTypecheck(repoPath);
    res.json(typecheck.summarize(raw, repoPath));
  } catch (err) {
    res.status(500).json({ error: err.message || 'type check failed' });
  }
});

// ---------------------------------------------------------------------------
// Port manager
// ---------------------------------------------------------------------------

router.get('/ports', async (req, res) => {
  try {
    res.json({ ports: await system.listPorts() });
  } catch (err) {
    res.status(500).json({ error: err.message || 'could not list ports' });
  }
});

router.post('/ports/kill', async (req, res) => {
  try {
    await system.killPid((req.body || {}).pid);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'could not kill process' });
  }
});

router.post('/ports/block', async (req, res) => {
  try {
    await system.blockPort((req.body || {}).port);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'could not block port' });
  }
});

router.post('/ports/unblock', async (req, res) => {
  try {
    await system.unblockPort((req.body || {}).port);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'could not unblock port' });
  }
});

module.exports = router;
