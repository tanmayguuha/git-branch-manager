'use strict';

// Inspect and free up local dev ports. Linux-first: uses `ss` (iproute2),
// falling back to `lsof`. Every call is best-effort and never throws.

const { execFile } = require('child_process');
const net = require('net');

// Ports we are actively holding open so nothing else on the system can bind
// to them. port -> net.Server kept listening for the lifetime of this process.
const reserved = new Map();

// The port this dashboard itself is running on, so we can surface and manage it.
let currentPort = null;
function setCurrentPort(p) { currentPort = parseInt(p, 10) || null; }

// The usual suspects for local dev servers.
const COMMON_PORTS = [
  3000, 3001, 4000, 4200, 5000, 5173, 5174, 8000, 8080, 8081, 8888, 9000, 9229,
];

function run(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : stdout.toString());
    });
  });
}

// Returns [{ port, pid, process }] for whichever common ports are listening.
async function listPorts() {
  const byPort = new Map();

  // Try `ss -ltnp` first — one line per listening socket.
  const ss = await run('ss', ['-ltnp']);
  if (ss) {
    for (const line of ss.split('\n')) {
      // ...  *:5173  ...  users:(("node",pid=12345,fd=23))
      const portMatch = line.match(/:(\d+)\s/);
      const pidMatch = line.match(/pid=(\d+)/);
      const nameMatch = line.match(/users:\(\("([^"]+)"/);
      if (!portMatch) continue;
      const port = parseInt(portMatch[1], 10);
      if (!COMMON_PORTS.includes(port) || byPort.has(port)) continue;
      byPort.set(port, {
        port,
        pid: pidMatch ? parseInt(pidMatch[1], 10) : null,
        process: nameMatch ? nameMatch[1] : 'unknown',
      });
    }
  }

  // Fill gaps with lsof for any port ss missed (e.g. no -p permission).
  for (const port of COMMON_PORTS) {
    if (byPort.has(port)) continue;
    const out = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn']);
    if (!out) continue;
    let pid = null;
    let proc = 'unknown';
    for (const line of out.split('\n')) {
      if (line[0] === 'p') pid = parseInt(line.slice(1), 10);
      else if (line[0] === 'c') proc = line.slice(1);
    }
    if (pid) byPort.set(port, { port, pid, process: proc });
  }

  const result = Array.from(byPort.values());

  // Surface the dashboard's own port (often outside COMMON_PORTS) so the user
  // can see and manage it — flagged so the UI guards it behind a confirmation.
  if (currentPort) {
    const existing = result.find((x) => x.port === currentPort);
    if (existing) {
      existing.current = true;
    } else {
      result.push({ port: currentPort, pid: process.pid, process: 'devtrack (this dashboard)', current: true });
    }
  }

  // Surface ports we're actively holding, flagged so the UI offers "unblock".
  for (const port of reserved.keys()) {
    const existing = result.find((x) => x.port === port);
    if (existing) {
      existing.reserved = true;
      existing.process = 'devtrack (reserved)';
    } else {
      result.push({ port, pid: null, process: 'devtrack (reserved)', reserved: true });
    }
  }

  return result.sort((a, b) => a.port - b.port);
}

function killPid(pid) {
  return new Promise((resolve, reject) => {
    const n = parseInt(pid, 10);
    if (!n || n <= 1) return reject(new Error('refusing to kill pid ' + pid));
    try {
      process.kill(n, 'SIGTERM');
      // Escalate to SIGKILL shortly after if it's still alive.
      setTimeout(() => {
        try { process.kill(n, 0); process.kill(n, 'SIGKILL'); } catch { /* already gone */ }
      }, 1500);
      resolve();
    } catch (err) {
      reject(err);
    }
  });
}

// Bind a placeholder server to a port and hold it open. Retries briefly to
// ride out TIME_WAIT after we've just freed the port from another process.
function holdPort(port, attempt, resolve, reject) {
  const srv = net.createServer();
  srv.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 12) {
      setTimeout(() => holdPort(port, attempt + 1, resolve, reject), 300);
    } else {
      reject(err);
    }
  });
  srv.listen(port, '0.0.0.0', () => {
    reserved.set(port, srv);
    resolve();
  });
}

// Best-effort: every PID currently listening on a port. `ss` sometimes can't
// attribute an owner (no permission) where `lsof`/`fuser` still can.
async function pidsOnPort(port) {
  const pids = new Set();
  const lsof = await run('lsof', ['-t', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN']);
  for (const s of lsof.split(/\s+/)) { const n = parseInt(s, 10); if (n > 1) pids.add(n); }
  if (!pids.size) {
    const fu = await run('fuser', [`${port}/tcp`]);
    for (const s of fu.split(/\s+/)) { const n = parseInt(s, 10); if (n > 1) pids.add(n); }
  }
  return Array.from(pids);
}

// Stop whatever is using `port`, then reserve it so nothing else can bind.
async function blockPort(port) {
  const p = parseInt(port, 10);
  if (!p || p < 1 || p > 65535) throw new Error('invalid port ' + port);
  if (reserved.has(p)) return; // already held by us

  // Free it: kill every process we can find listening on the port.
  const pids = await pidsOnPort(p);
  for (const pid of pids) await killPid(pid).catch(() => { /* may already be gone */ });

  try {
    await new Promise((resolve, reject) => holdPort(p, 0, resolve, reject));
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      throw new Error(
        pids.length
          ? `could not free :${p} — its process ignored the kill signal`
          : `could not free :${p} — it's held by a process devtrack can't access ` +
            `(owned by another user, sudo, or a container). Free it manually, then block.`
      );
    }
    throw err;
  }
}

// Release a port we were holding so it's available again.
function unblockPort(port) {
  return new Promise((resolve) => {
    const p = parseInt(port, 10);
    const srv = reserved.get(p);
    if (!srv) return resolve();
    reserved.delete(p);
    srv.close(() => resolve());
  });
}

module.exports = { listPorts, killPid, blockPort, unblockPort, setCurrentPort, COMMON_PORTS };
