# DevTrack

A local developer dashboard for git project management and time tracking. Runs entirely on your machine — no accounts, no cloud, no telemetry.

**Features:**
- Time tracking per project (daily & weekly breakdowns) via shell integration
- Branch management — view, compare, and delete branches
- Stash management — inspect, apply, pop, or drop stashes
- Standup helper — commits across all repos in a time window
- Dirty-repo overview — all repos with uncommitted changes
- Per-branch notes
- Port management — list, kill, block/reserve local dev ports
- Action audit log for all mutating git operations

--- 

## Requirements

| Tool | Version |
|------|---------|
| Node.js | v18 or later |
| npm | v9 or later |
| Git | v2.20 or later |

> The app uses `ss` (iproute2) for port detection on Linux, with a fallback to `lsof`. Both are typically pre-installed.

---

## Setup

### 1. Clone the repository

```bash
git clone https://github.com/your-username/git-branch-manager.git
cd git-branch-manager
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment (optional)

The app works with zero configuration. If you want to override defaults, copy the example file:

```bash
cp .env.example .env
```

Then edit `.env` as needed (see [Environment Variables](#environment-variables) below).

### 4. Install the CLI globally (recommended)

```bash
npm install -g .
```

This makes the `devtrack` command available system-wide.

---

## Running the Dashboard

### Option A — via the global CLI (after step 4 above)

Navigate to any git repo and launch the dashboard:

```bash
cd /path/to/your/project
devtrack ui
```

### Option B — via npm scripts (no global install)

```bash
npm start
```

Then open [http://localhost:7700](http://localhost:7700) in your browser.

---

## Shell Integration (Time Tracking)

DevTrack tracks time by recording a heartbeat on every shell prompt. Add one line to your shell config:

**Bash** — add to `~/.bashrc`:
```bash
PROMPT_COMMAND='devtrack ping; '"$PROMPT_COMMAND"
```

**Zsh** — add to `~/.zshrc`:
```zsh
precmd() { devtrack ping }
```

After adding the line, reload your shell:
```bash
source ~/.bashrc   # or source ~/.zshrc
```

> Heartbeats are lightweight fire-and-forget calls. They never slow down your prompt.

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DEVTRACK_PORT` | `7700` | Port the dashboard server listens on |
| `DEVTRACK_CWD` | `process.cwd()` | Active project directory. Set this if you want to point the dashboard at a specific repo rather than the launch directory |

Example — run on a different port:
```bash
DEVTRACK_PORT=8888 devtrack ui
```

Example — point at a specific repo without `cd`-ing first:
```bash
DEVTRACK_CWD=/home/you/projects/myapp devtrack ui
```

---

## Available Commands

### CLI

| Command | Description |
|---------|-------------|
| `devtrack ui` | Launch the dashboard for the current directory |
| `devtrack ping` | Record an activity heartbeat (used by shell integration) |

### npm Scripts

| Script | Description |
|--------|-------------|
| `npm start` | Start the dashboard server (`src/server.js`) |
| `npm run ui` | Launch the dashboard via the CLI entry point |

---

## Data Storage

All data is stored locally under `~/.devtrack/`:

| File | Contents |
|------|----------|
| `~/.devtrack/pings.json` | Activity heartbeats (last ~50 000 kept) |
| `~/.devtrack/notes.json` | Per-branch notes |
| `~/.devtrack/commands.json` | Audit log of mutating git operations (last 500) |

No data ever leaves your machine.

---

## Uninstalling

```bash
# Remove the global CLI
npm uninstall -g devtrack

# Remove stored data (optional)
rm -rf ~/.devtrack
```

---

## License

MIT
