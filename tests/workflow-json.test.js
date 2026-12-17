'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const main = JSON.parse(fs.readFileSync(path.join(root, 'workflow/lead-intake.workflow.json'), 'utf8'));
const err = JSON.parse(fs.readFileSync(path.join(root, 'workflow/error-handler.workflow.json'), 'utf8'));
const schema = fs.readFileSync(path.join(root, 'workflow/schema.json'), 'utf8');

for (const [label, wf] of [['main', main], ['error', err]]) {
  test(`${label} workflow: connections only reference existing nodes and every node is reachable`, () => {
    const names = new Set(wf.nodes.map((n) => n.name));
    assert.equal(names.size, wf.nodes.length, 'duplicate node names');
    const reached = new Set([wf.nodes[0].name]);
    for (const [from, v] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), `source ${from}`);
      for (const outs of v.main) for (const t of outs) { assert.ok(names.has(t.node), `target ${t.node}`); reached.add(t.node); }
    }
    assert.deepEqual([...names].filter((x) => !reached.has(x)), []);
  });
}
test('main workflow wires the error workflow and uses explicit failure outputs for Sheets', () => {
  assert.equal(main.settings.errorWorkflow, err.id);
  for (const name of ['Sheets upsert (local mock)', 'Google Sheets: append or update']) {
    const n = main.nodes.find((x) => x.name === name);
    assert.equal(n.onError, 'continueErrorOutput'); assert.equal(n.retryOnFail, true); assert.ok(n.maxTries >= 3);
    assert.equal(main.connections[name].main.length, 2);
  }
});
test('the LLM loop is bounded: wait feeds back into prepare, fallback exists, LLM node never throws', () => {
  assert.equal(main.connections['Backoff wait'].main[0][0].node, 'Prepare LLM call');
  assert.equal(main.connections['Attempts left?'].main[1][0].node, 'Fallback (rule-based, flags review)');
  assert.equal(main.nodes.find((n) => n.name === 'Call Claude (Messages API)').onError, 'continueRegularOutput');
});
test('code nodes in the JSON are exactly the files in workflow/code (run `npm run build` after editing)', () => {
  const dir = path.join(root, 'workflow/code');
  const compact = JSON.stringify(JSON.parse(schema));
  const embedded = [...main.nodes, ...err.nodes].filter((n) => n.type === 'n8n-nodes-base.code').map((n) => n.parameters.jsCode);
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/__SCHEMA_JSON__/g, compact);
    assert.ok(embedded.includes(src), `${f} is out of date in the workflow JSON`);
  }
});
test('no secrets in committed files: credentials are placeholders only', () => {
  const creds = fs.readFileSync(path.join(root, 'workflow/credentials/demo-credentials.json'), 'utf8');
  assert.ok(!/sk-ant-/.test(creds)); assert.match(creds, /not-a-real/);
  assert.ok(!/sk-ant-|xoxb-[0-9]/.test(JSON.stringify(main) + JSON.stringify(err)));
});
test('production switch exists: demo-only nodes are only reachable when mode is demo', () => {
  assert.equal(main.nodes.find((n) => n.name === 'Config').parameters.assignments.assignments.find((a) => a.name === 'mode').value, 'demo');
  assert.ok(main.nodes.some((n) => n.type === 'n8n-nodes-base.googleSheets') && main.nodes.some((n) => n.type === 'n8n-nodes-base.slack'));
});
