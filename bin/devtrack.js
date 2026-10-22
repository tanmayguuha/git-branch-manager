#!/usr/bin/env node
'use strict';

const path = require('path');
const { recordPing } = require('../src/tracker');

const cmd = process.argv[2];

switch (cmd) {
  case 'ping': {
    // Lightweight heartbeat — called from PROMPT_COMMAND / precmd.
    // Records that the user is active in the current working directory.
    recordPing(process.cwd());
    break;
  }

  case 'ui': {
    // Expose the launch directory so the server treats it as the active repo.
    process.env.DEVTRACK_CWD = process.cwd();
    const port = process.env.DEVTRACK_PORT || 7700;
    const startServer = require('../src/server');
    startServer(port, () => {
      const url = `http://localhost:${port}`;
      console.log(`\n  devtrack ui running at ${url}`);
      console.log(`  active project: ${path.basename(process.cwd())} (${process.cwd()})\n`);
    });
    break;
  }

  default:
    console.log(`devtrack — local developer dashboard

Usage:
  devtrack ui      Launch the dashboard for the current project folder
  devtrack ping    Record an activity heartbeat (wire into your shell prompt)

Shell setup:
  bash  ->  PROMPT_COMMAND='devtrack ping'
  zsh   ->  precmd() { devtrack ping }
`);
}
