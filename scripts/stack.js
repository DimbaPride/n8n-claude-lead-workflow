'use strict';
/**
 * Starts the whole local demo stack with a FRESH n8n data folder (so dedupe state is empty):
 *   mock Sheets+Slack (8788) -> LLM gateway (8787) -> n8n (5678) with both workflows imported and published.
 * Ctrl-C stops everything it started.  Usage: NODE24=/path/to/node24 node scripts/stack.js
 */
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const n8nBin = path.join(root, 'node_modules', 'n8n', 'bin', 'n8n');
const data = path.join(root, '.n8n-data');
const nodeBin = process.env.NODE24 || process.execPath;
const major = Number(spawnSync(nodeBin, ['-p', 'process.versions.node.split(".")[0]'], { encoding: 'utf8' }).stdout);
if (!(major >= 24)) { console.error(`n8n 2.x needs Node >= 24 (found ${major}). Set NODE24 to a Node 24 binary.`); process.exit(1); }
if (!fs.existsSync(n8nBin)) { console.error('n8n is not installed: run npm install (see README).'); process.exit(1); }

fs.rmSync(data, { recursive: true, force: true });
const env = { ...process.env, N8N_USER_FOLDER: data, N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false', N8N_PERSONALIZATION_ENABLED: 'false', N8N_PORT: '5678' };
const children = [];
const run = (args) => { const r = spawnSync(nodeBin, [n8nBin, ...args], { env, encoding: 'utf8' }); if (r.status !== 0) { console.error(r.stdout + r.stderr); process.exit(1); } return r.stdout; };

console.log('importing credentials and workflows into a fresh n8n instance...');
run(['import:credentials', `--input=${path.join(root, 'workflow/credentials/demo-credentials.json')}`]);
run(['import:workflow', `--input=${path.join(root, 'workflow/error-handler.workflow.json')}`]);
run(['import:workflow', `--input=${path.join(root, 'workflow/lead-intake.workflow.json')}`]);
run(['publish:workflow', '--id=leadIntakeErrors01']);
run(['publish:workflow', '--id=leadIntakeClaude01']);

const logs = fs.openSync(path.join(root, '.stack.log'), 'w');
const start = (cmd, args, e = env) => { const c = spawn(cmd, args, { env: e, stdio: ['ignore', logs, logs], windowsHide: true }); children.push(c); return c; };
start(process.execPath, [path.join(root, 'mock/mock-server.js')]);
start(process.execPath, [path.join(root, 'gateway/llm-gateway.js')]);
start(nodeBin, [n8nBin, 'start']);
const stop = () => { for (const c of children) { try { c.kill(); } catch { /* already gone */ } } process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);

(async () => {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch('http://127.0.0.1:5678/webhook/lead-intake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (r.status === 422) { console.log('stack ready: n8n http://127.0.0.1:5678 | gateway :8787 | mock :8788  (logs: .stack.log)'); return; }
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.error('n8n did not become ready in 120s, see .stack.log'); stop();
})();
