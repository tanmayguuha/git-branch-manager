'use strict';

// Tiny, dependency-free activity tracker.
// `devtrack ping` appends a heartbeat; the dashboard derives sessions from gaps.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = path.join(os.homedir(), '.devtrack');
const PINGS_FILE = path.join(DATA_DIR, 'pings.json');

// Heartbeats closer together than this belong to the same session.
const SESSION_GAP_MS = 30 * 60 * 1000; // 30 minutes
// How long a single trailing ping counts for (so a one-off ping isn't 0ms).
const PING_WEIGHT_MS = 60 * 1000; // 1 minute

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(PINGS_FILE)) fs.writeFileSync(PINGS_FILE, '[]');
}

function readPings() {
  try {
    ensureStore();
    return JSON.parse(fs.readFileSync(PINGS_FILE, 'utf8')) || [];
  } catch {
    return [];
  }
}

function recordPing(cwd) {
  try {
    ensureStore();
    const pings = readPings();
    pings.push({ path: cwd, name: path.basename(cwd), time: Date.now() });
    // Keep the file from growing unbounded — last ~50k pings is plenty.
    const trimmed = pings.slice(-50000);
    fs.writeFileSync(PINGS_FILE, JSON.stringify(trimmed));
  } catch {
    // Never break the user's shell prompt over a tracking failure.
  }
}

// Group a project's pings into sessions, returning [{start, end, ms}].
function sessionsFor(pings) {
  if (!pings.length) return [];
  const sorted = [...pings].sort((a, b) => a.time - b.time);
  const sessions = [];
  let cur = { start: sorted[0].time, end: sorted[0].time };
  for (let i = 1; i < sorted.length; i++) {
    const t = sorted[i].time;
    if (t - cur.end <= SESSION_GAP_MS) {
      cur.end = t;
    } else {
      sessions.push(cur);
      cur = { start: t, end: t };
    }
  }
  sessions.push(cur);
  return sessions.map((s) => ({
    start: s.start,
    end: s.end,
    ms: Math.max(s.end - s.start, PING_WEIGHT_MS),
  }));
}

module.exports = { recordPing, readPings, sessionsFor, SESSION_GAP_MS };
