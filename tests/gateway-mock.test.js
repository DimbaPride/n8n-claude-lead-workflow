'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGateway, buildClaudeArgs, messageText, FAULT_MODES } = require('../gateway/llm-gateway');
const { createMock } = require('../mock/mock-server');

async function serve(server) { await new Promise((r) => server.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${server.address().port}`; }
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json() }));
const req = { model: 'claude-sonnet-5-5', system: 'sys', max_tokens: 100, tools: [{ name: 'record_lead_analysis', input_schema: { type: 'object' } }], tool_choice: { type: 'tool', name: 'record_lead_analysis' }, messages: [{ role: 'user', content: 'hello' }] };

test('gateway: CLI is isolated (no tools, MCP, settings, slash commands, session persistence)', () => {
  const a = buildClaudeArgs({ system: 'S', schema: { type: 'object' }, model: 'sonnet' });
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(a.includes(flag), flag);
  assert.equal(a[a.indexOf('--tools') + 1], ''); assert.equal(a[a.indexOf('--setting-sources') + 1], '');
  assert.equal(a[a.indexOf('--system-prompt') + 1], 'S'); assert.equal(a[a.indexOf('--json-schema') + 1], '{"type":"object"}');
});
test('gateway: answers in the Anthropic tool_use shape and passes system/user/schema to the runner', async () => {
  let seen; const { server } = createGateway({ run: async (x) => { seen = x; return { data: { intent: 'other' }, usage: { input_tokens: 3, output_tokens: 4 } }; } });
  const base = await serve(server);
  const r = await post(`${base}/v1/messages`, req);
  assert.equal(r.status, 200); assert.equal(r.json.stop_reason, 'tool_use');
  assert.deepEqual(r.json.content[0], { type: 'tool_use', id: r.json.content[0].id, name: 'record_lead_analysis', input: { intent: 'other' } });
  assert.equal(seen.system, 'sys'); assert.equal(seen.user, 'hello'); assert.deepEqual(seen.schema, { type: 'object' });
  server.close();
});
test('gateway: injected faults hit exactly the next N calls, then normal service resumes', async () => {
  const { server, state } = createGateway({ run: async () => ({ data: { ok: 1 }, usage: {} }) });
  const base = await serve(server);
  assert.equal((await post(`${base}/admin/faults`, { mode: 'nonsense' })).status, 400);
  await post(`${base}/admin/faults`, { mode: 'empty', count: 1 });
  assert.deepEqual((await post(`${base}/v1/messages`, req)).json.content, []);
  assert.equal((await post(`${base}/v1/messages`, req)).json.content[0].type, 'tool_use');
  await post(`${base}/admin/faults`, { mode: 'http500', count: 2 });
  assert.equal((await post(`${base}/v1/messages`, req)).status, 500);
  await post(`${base}/admin/faults`, { mode: 'clear' });
  assert.equal((await post(`${base}/v1/messages`, req)).status, 200);
  for (const mode of FAULT_MODES.filter((m) => m !== 'http500')) { await post(`${base}/admin/faults`, { mode, count: 1 }); assert.equal((await post(`${base}/v1/messages`, req)).status, 200); }
  assert.equal(state.faulted, 2 + 4);
  server.close();
});
test('gateway: a failing CLI becomes a retryable 529 error, bad requests become 400', async () => {
  const { server } = createGateway({ run: async () => { throw new Error('claude exited 1'); } });
  const base = await serve(server);
  const r = await post(`${base}/v1/messages`, req);
  assert.equal(r.status, 529); assert.equal(r.json.type, 'error');
  assert.equal((await post(`${base}/v1/messages`, { ...req, messages: [] })).status, 400);
  assert.equal((await fetch(`${base}/v1/messages`, { method: 'POST', body: '{nope' })).status, 400);
  server.close();
});
test('gateway: messageText flattens content blocks', () => {
  assert.equal(messageText([{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }]), 'a\nb');
});
test('mock: upsert appends then updates by key; failures can be injected and counted; reset clears', async () => {
  const { server } = createMock(); const base = await serve(server);
  assert.equal((await post(`${base}/sheets/upsert`, { key: 'k', row: { lead_id: 'k', v: 1 } })).json.action, 'appended');
  assert.equal((await post(`${base}/sheets/upsert`, { key: 'k', row: { lead_id: 'k', v: 2 } })).json.action, 'updated');
  let s = await (await fetch(`${base}/state`)).json(); assert.equal(s.rows.length, 1); assert.equal(s.rows[0].v, 2);
  await post(`${base}/fail`, { target: 'sheets', count: 2 });
  assert.equal((await post(`${base}/sheets/upsert`, { key: 'z', row: { lead_id: 'z' } })).status, 503);
  assert.equal((await post(`${base}/sheets/upsert`, { key: 'z', row: { lead_id: 'z' } })).status, 503);
  assert.equal((await post(`${base}/sheets/upsert`, { key: 'z', row: { lead_id: 'z' } })).status, 200);
  s = await (await fetch(`${base}/state`)).json(); assert.equal(s.failedCalls.sheets, 2);
  await post(`${base}/slack`, { channel: '#x', text: 't' }); await post(`${base}/reset`, {});
  s = await (await fetch(`${base}/state`)).json(); assert.equal(s.rows.length + s.slack.length, 0);
  server.close();
});
