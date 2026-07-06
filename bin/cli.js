#!/usr/bin/env node

const { startServer } = require('../lib/server/index.js');

const args = process.argv.slice(2);
let mcpUrl = null;

for (const arg of args) {
  if (arg.startsWith('--url=')) {
    mcpUrl = arg.slice('--url='.length);
  }
}

if (!mcpUrl) {
  console.error('Usage: mcp-bench --url=<http mcp URL>');
  process.exit(1);
}

const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 0;

startServer({ mcpUrl, port });
