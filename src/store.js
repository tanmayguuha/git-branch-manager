'use strict';

// Small JSON-file persistence for things that outlive a single request:
// per-branch notes and an audit log of mutating actions devtrack performs.
// Mirrors the dependency-free, fail-soft style of tracker.js.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = path.join(os.homedir(), '.devtrack');
const NOTES_FILE = path.join(DATA_DIR, 'notes.json');
const COMMANDS_FILE = path.join(DATA_DIR, 'commands.json');

const MAX_COMMANDS = 500;

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJSON(file, fallback) {
  try {
    ensureDir();
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) || fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(file, data) {
  try {
    ensureDir();
    fs.writeFileSync(file, JSON.stringify(data));
  } catch {
    // Persistence is best-effort; never throw into a request handler.
  }
}

// ---------- Per-branch notes ----------
// Stored as { "<repoPath>\x1f<branch>": { text, updated } }.

const noteKey = (repoPath, branch) => `${repoPath}\x1f${branch}`;

function getNotes(repoPath) {
  const all = readJSON(NOTES_FILE, {});
  const prefix = `${repoPath}\x1f`;
  const out = [];
  for (const [key, val] of Object.entries(all)) {
    if (!key.startsWith(prefix)) continue;
    out.push({ branch: key.slice(prefix.length), text: val.text, updated: val.updated });
  }
  out.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  return out;
}

function setNote(repoPath, branch, text, now) {
  const all = readJSON(NOTES_FILE, {});
  const key = noteKey(repoPath, branch);
  if (!text || !text.trim()) {
    delete all[key];
  } else {
    all[key] = { text: text.trim(), updated: now };
  }
  writeJSON(NOTES_FILE, all);
}

// ---------- Action / command audit log ----------

function logCommand(entry) {
  const list = readJSON(COMMANDS_FILE, []);
  list.push(entry);
  writeJSON(COMMANDS_FILE, list.slice(-MAX_COMMANDS));
}

function readCommands() {
  return readJSON(COMMANDS_FILE, []).slice().reverse(); // newest first
}

module.exports = { getNotes, setNote, logCommand, readCommands };
