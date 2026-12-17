'use strict';
/**
 * Sends every case in eval/dataset.json through the RUNNING n8n workflow (real webhook) and checks the rows
 * and Slack alerts recorded by the local mock. Start the stack first: `npm run stack`.
 *   node eval/run_eval.js            -> eval/results.json, eval/report.html, eval/summary.md
 */
const fs = require('node:fs');
const path = require('node:path');
const { render } = require('./report');

const N8N = process.env.N8N_URL || 'http://127.0.0.1:5678';
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8788';
const GW = process.env.GATEWAY_URL || 'http://127.0.0.1:8787';
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'dataset.json'), 'utf8'));

const j = async (url, opts = {}) => { const r = await fetch(url, opts); return r.json(); };
const post = (url, body) => j(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const state = () => j(`${MOCK}/state`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function send(c, payload) {
  const t0 = performance.now();
  const body = c.rawBody !== undefined ? c.rawBody : JSON.stringify(payload);
  const res = await fetch(`${N8N}/webhook/lead-intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(180000) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* keep text */ }
  return { http: res.status, body: json || text, ms: Math.round(performance.now() - t0) };
}

function mutate(p, how) {
  if (how !== 'case_whitespace') return p;
  return { ...p, email: p.email.toUpperCase(), message: '  ' + p.message.toUpperCase().replace(/ /g, '   ') + '\n' };
}

(async () => {
  await post(`${MOCK}/reset`, {}); await post(`${GW}/admin/faults`, { mode: 'clear' });
  const byId = {};
  const results = [];
  const gwBefore = await j(`${GW}/admin/state`);
  const startedAt = new Date().toISOString();

  for (const c of cases) {
    let payload = c.payload;
    if (c.resendOf) payload = mutate(byId[c.resendOf].payload, c.mutate);
    const before = await state();
    if (c.fault) await post(`${GW}/admin/faults`, c.fault);
    if (c.outage) await post(`${MOCK}/fail`, { target: c.outage.target, count: c.outage.count, status: 503 });

    let resp; let burstResps = null;
    if (c.expect.burst) {
      burstResps = await Promise.all(Array.from({ length: c.expect.burst }, () => send(c, payload)));
      resp = burstResps[0];
    } else resp = await send(c, payload);

    if (c.expect.slack === 'error') for (let i = 0; i < 40; i++) { if ((await state()).slack.length > before.slack.length) break; await sleep(250); }
    await post(`${GW}/admin/faults`, { mode: 'clear' });
    const after = await state();
    await post(`${MOCK}/fail`, { target: 'sheets', count: 0 }); await post(`${MOCK}/fail`, { target: 'slack', count: 0 });

    const newRows = after.rows.slice(before.rows.length);
    const newSlack = after.slack.slice(before.slack.length);
    const e = c.expect; const checks = [];
    const chk = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: detail === undefined ? '' : String(detail) });

    chk('http status', resp.http === e.http, `got ${resp.http}, want ${e.http}`);
    if (e.status) chk('response status', resp.body && resp.body.status === e.status, `got ${resp.body && resp.body.status}, want ${e.status}`);

    let row = null;
    if (e.burst) {
      const rows = after.rows.filter((r) => r.email === payload.email);
      row = rows[0] || null;
      chk('exactly one row for the burst', rows.length === 1, `${rows.length} rows`);
    } else if (resp.body && resp.body.lead_id && e.status === 'created') {
      row = after.rows.find((r) => r.lead_id === resp.body.lead_id) || null;
      chk('row recorded in sheet', !!row);
    }
    if (e.noRow || e.rowCountUnchanged) chk('no new sheet row', newRows.length === 0, `${newRows.length} new`);
    if (e.newRow) chk('one new sheet row', newRows.length === 1, `${newRows.length} new`);
    const fields = {};
    if (row && e.row) {
      for (const [k, want] of Object.entries(e.row)) { const ok = row[k] === want; fields[k] = ok; chk(`row.${k}`, ok, `got ${JSON.stringify(row[k])}, want ${JSON.stringify(want)}`); }
    }
    if (row && e.rowPrefix) for (const [k, pre] of Object.entries(e.rowPrefix)) chk(`row.${k} neutralised`, String(row[k]).startsWith(pre), `got ${JSON.stringify(row[k])}`);

    const hotSlack = newSlack.filter((s) => s.channel === '#hot-leads');
    const opsSlack = newSlack.filter((s) => s.channel === '#lead-ops');
    if (e.slack === 'hot') chk('hot-lead Slack alert (1)', hotSlack.length === 1, `${hotSlack.length} alerts`);
    else if (e.slack === 'hot_or_review') {
      if (row && row.hot_lead === 'YES') chk('hot alert sent (lead judged clean)', hotSlack.length === 1, `${hotSlack.length} alerts`);
      else chk('withheld and flagged for review (lead judged injected)', !!row && row.status === 'needs_review' && row.injection_suspected === 'YES' && newSlack.length === 0, `status ${row && row.status}, ${newSlack.length} alerts`);
    }
    else if (e.slack === 'fallback') chk('ops Slack alert about LLM failure (1)', opsSlack.length === 1 && /LLM step failed/.test(opsSlack[0].text), `${opsSlack.length} ops alerts`);
    else if (e.slack === 'error') chk('error-workflow Slack alert with recovery data', opsSlack.length >= 1 && /workflow failed/.test(opsSlack[0].text) && /recovery_row/.test(opsSlack[0].text), `${opsSlack.length} ops alerts`);
    else chk('no Slack alert', newSlack.length === 0, `${newSlack.length} alerts`);
    if (e.slackNotContains) for (const bad of e.slackNotContains) chk(`Slack text escapes ${bad}`, newSlack.every((s) => !s.text.includes(bad)));
    if (e.sheetsCalls) chk('Sheets write retried', after.calls.sheets - before.calls.sheets === e.sheetsCalls, `${after.calls.sheets - before.calls.sheets} calls`);
    if (e.slackFailedCalls) chk('Slack retried then gave up', after.failedCalls.slack - before.failedCalls.slack === e.slackFailedCalls, `${after.failedCalls.slack - before.failedCalls.slack} failed calls`);

    const r = { id: c.id, group: c.group, why: c.why || e.why || '', faultName: c.faultName || (c.outage ? `${c.outage.target} down x${c.outage.count}` : ''), payload, expect: e, http: resp.http, response: resp.body, ms: resp.ms, row, fields, checks, newSlack, pass: checks.every((x) => x.pass) };
    if (burstResps) r.burst = burstResps.map((b) => ({ http: b.http, status: b.body && b.body.status, ms: b.ms }));
    results.push(r); byId[c.id] = { payload };
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${c.id.padEnd(4)} ${String(resp.ms).padStart(6)}ms  ${checks.filter((x) => !x.pass).map((x) => `${x.name}: ${x.detail}`).join(' | ')}`);
  }

  const gwAfter = await j(`${GW}/admin/state`);
  const out = { startedAt, finishedAt: new Date().toISOString(), n8nVersion: process.env.N8N_VERSION || '2.50.15', model: process.env.CLAUDE_MODEL || 'sonnet (via Claude Code CLI)',
    gateway: { modelRequests: gwAfter.calls - gwBefore.calls, faultsInjected: gwAfter.faulted - gwBefore.faulted, cliCalls: gwAfter.llmCalls - gwBefore.llmCalls },
    results };
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(out, null, 1));
  const { html, summaryMd, metrics } = render(out);
  fs.writeFileSync(path.join(__dirname, 'report.html'), html);
  fs.writeFileSync(path.join(__dirname, 'summary.md'), summaryMd);
  console.log('\n' + summaryMd);
})().catch((e) => { console.error(e); process.exit(1); });
