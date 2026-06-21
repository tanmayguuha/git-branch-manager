'use strict';

const express = require('express');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

const { readPings, sessionsFor } = require('../tracker');
const git = require('../git');

const router = express.Router();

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
  try {
    const result = execSync(
      `find ${os.homedir()} -maxdepth 4 -name ".git" -type d 2>/dev/null`,
      { timeout: 8000, maxBuffer: 10 * 1024 * 1024 }
    )
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((p) => p.replace(/\/\.git$/, ''))
      .map((p) => ({ name: path.basename(p), path: p }));
    res.json(result);
  } catch {
    res.json([]);
  }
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

router.post('/stashes', async (req, res) => {
  try {
    res.json(await git.listStashes(pickRepo(req)));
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

module.exports = router;
