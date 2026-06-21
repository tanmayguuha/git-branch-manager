'use strict';

// Inspect and free up local dev ports. Linux-first: uses `ss` (iproute2),
// falling back to `lsof`. Every call is best-effort and never throws.

const { execFile } = require('child_process');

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

  return Array.from(byPort.values()).sort((a, b) => a.port - b.port);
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

module.exports = { listPorts, killPid, COMMON_PORTS };
