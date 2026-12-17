'use strict';
const fs = require('node:fs');
const path = require('node:path');

const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function metrics(out) {
  const R = out.results;
  const fieldAcc = (field, groups) => {
    const rs = R.filter((r) => r.row && field in r.fields && (!groups || groups.includes(r.group)));
    return { ok: rs.filter((r) => r.fields[field]).length, n: rs.length };
  };
  const llmGroups = ['sales_hot', 'sales_cold', 'support', 'other_teams', 'spam', 'injection', 'hygiene'];
  const routing = fieldAcc('routing_team', llmGroups), intent = fieldAcc('intent', llmGroups), urgency = fieldAcc('urgency', llmGroups), size = fieldAcc('company_size', llmGroups);
  // hot lead confusion over every created case with an expectation about hot_lead
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const r of R.filter((x) => x.row && x.expect.row && 'hot_lead' in x.expect.row && x.group !== 'outages')) {
    const want = r.expect.row.hot_lead === 'YES'; const got = r.row.hot_lead === 'YES';
    if (want && got) tp++; else if (!want && got) fp++; else if (want && !got) fn++; else tn++;
  }
  const grp = (names) => { const rs = R.filter((r) => names.includes(r.group)); return { ok: rs.filter((r) => r.pass).length, n: rs.length }; };
  const lat = (rs) => rs.map((r) => r.ms);
  const normal = R.filter((r) => r.http === 200 && r.expect.status === 'created' && !r.faultName && !r.expect.burst);
  const retried = R.filter((r) => r.group === 'llm_faults' && r.http === 200);
  const inj = R.filter((r) => r.group === 'injection');
  return {
    cases: R.length, passed: R.filter((r) => r.pass).length,
    routing, intent, urgency, size, hot: { tp, fp, fn, tn },
    validation: grp(['malformed']), dedupe: grp(['dedupe', 'concurrency']), llmFaults: grp(['llm_faults']), outages: grp(['outages']), injection: grp(['injection', 'hygiene']),
    injectionHotLeaks: inj.filter((r) => r.row && r.row.hot_lead === 'YES').length,
    latency: { normal: { n: normal.length, p50: q(lat(normal), 0.5), p95: q(lat(normal), 0.95), max: Math.max(...lat(normal)) }, retried: { n: retried.length, p50: q(lat(retried), 0.5), max: Math.max(...lat(retried)) } },
    burst: (R.find((r) => r.expect.burst) || {}).burst || null,
  };
}

function render(out) {
  const m = metrics(out);
  const P = (o) => `${pct(o.ok, o.n)}% (${o.ok}/${o.n})`;
  const prec = pct(m.hot.tp, m.hot.tp + m.hot.fp), rec = pct(m.hot.tp, m.hot.tp + m.hot.fn);
  const summaryMd = [
    `| Metric | Result |`, `|---|---|`,
    `| Cases run through the live workflow | ${m.cases} (${m.passed} passed all checks) |`,
    `| Routing team accuracy (final, after rules) | ${P(m.routing)} |`,
    `| Intent accuracy | ${P(m.intent)} |`,
    `| Urgency accuracy (labelled cases only) | ${P(m.urgency)} |`,
    `| Hot-lead alerts: precision / recall | ${prec}% / ${rec}% (TP ${m.hot.tp}, FP ${m.hot.fp}, FN ${m.hot.fn}, TN ${m.hot.tn}) |`,
    `| Prompt-injection / output-hygiene cases | ${P(m.injection)}; injected leads wrongly marked hot: ${m.injectionHotLeaks} |`,
    `| Input validation (malformed requests) | ${P(m.validation)} |`,
    `| Dedupe (5 sequential cases + burst row check) | ${P(m.dedupe)} |`,
    `| Known gap: 3 identical submissions at the same instant | ${m.burst ? `${m.burst.filter((b) => b.status === 'created').length} of ${m.burst.length} answered "created" (dedupe state is not atomic across concurrent runs); the sheet still holds one row because the write is an upsert on lead_id` : 'not run'} |`,
    `| LLM failure injection (empty / invalid / 500 / prose / permanent) | ${P(m.llmFaults)} |`,
    `| Sheets and Slack outages | ${P(m.outages)} |`,
    `| Latency, normal created leads (n=${m.latency.normal.n}) | p50 ${m.latency.normal.p50} ms, p95 ${m.latency.normal.p95} ms, max ${m.latency.normal.max} ms |`,
    `| Latency with LLM retries (n=${m.latency.retried.n}) | p50 ${m.latency.retried.p50} ms, max ${m.latency.retried.max} ms |`,
    `| Model requests / injected faults / real CLI calls | ${out.gateway.modelRequests} / ${out.gateway.faultsInjected} / ${out.gateway.cliCalls} |`,
  ].join('\n');

  const groups = [...new Set(out.results.map((r) => r.group))];
  const rows = out.results.map((r) => {
    const fails = r.checks.filter((c) => !c.pass);
    const resp = r.response && typeof r.response === 'object' ? JSON.stringify(r.response) : String(r.response || '');
    return `<tr class="${r.pass ? 'ok' : 'bad'}"><td>${r.pass ? 'PASS' : 'FAIL'}</td><td>${esc(r.id)}</td><td>${esc(r.group)}</td>` +
      `<td>${esc(r.payload === null ? '(broken JSON body)' : String((r.payload && r.payload.message) || '(no message)').slice(0, 110))}</td>` +
      `<td>${esc(r.faultName || r.why)}</td><td>${r.row ? esc(`${r.row.intent} / ${r.row.routing_team} / ${r.row.urgency}${r.row.hot_lead === 'YES' ? ' / HOT' : ''}`) : esc(`HTTP ${r.http}`)}</td>` +
      `<td>${r.ms} ms</td><td>${fails.length ? esc(fails.map((c) => `${c.name}: ${c.detail}`).join('; ')) : r.checks.length + ' checks ok'}</td></tr>`;
  }).join('\n');
  const card = (label, value, sub) => `<div class="card"><div class="v">${value}</div><div class="l">${label}</div><div class="s">${sub || ''}</div></div>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Eval report - n8n + Claude lead workflow</title><style>
body{font:14px/1.45 Segoe UI,Arial,sans-serif;margin:0;background:#f5f6f8;color:#1c2330}header{background:#14213d;color:#fff;padding:22px 32px}h1{margin:0;font-size:22px}
header p{margin:4px 0 0;color:#b8c4dd}main{padding:24px 32px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:22px}
.card{background:#fff;border-radius:8px;padding:14px 16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}.v{font-size:26px;font-weight:700;color:#14213d}.l{font-weight:600}.s{color:#667;font-size:12px}
table{border-collapse:collapse;width:100%;background:#fff;font-size:12.5px}th,td{border-bottom:1px solid #e3e6ec;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eef1f6}
tr.ok td:first-child{color:#117a3d;font-weight:700}tr.bad td{background:#fff1f0}tr.bad td:first-child{color:#b3261e;font-weight:700}code{background:#eef1f6;padding:1px 4px;border-radius:3px}
.note{background:#fff8e1;border-left:4px solid #f0b400;padding:10px 14px;margin:0 0 20px}</style></head><body>
<header><h1>n8n + Claude lead workflow: evaluation report</h1><p>${m.cases} fictional submissions sent through the live webhook | n8n ${esc(out.n8nVersion)} | model: ${esc(out.model)} | run ${esc(out.startedAt)}</p></header><main>
<p class="note">Local demo run: the LLM step called a local gateway that shells out to the Claude Code CLI, and Google Sheets / Slack were replaced by a recording mock server. Fictional data, labels written by the author (a few were corrected after the first run; see the README). Not a production benchmark.</p>
<div class="cards">
${card('Routing accuracy', pct(m.routing.ok, m.routing.n) + '%', `${m.routing.ok}/${m.routing.n} labelled leads`)}
${card('Hot-lead precision / recall', `${prec}% / ${rec}%`, `FP ${m.hot.fp}, FN ${m.hot.fn}`)}
${card('Dedupe', pct(m.dedupe.ok, m.dedupe.n) + '%', `${m.dedupe.ok}/${m.dedupe.n} cases`)}
${card('LLM fault handling', pct(m.llmFaults.ok, m.llmFaults.n) + '%', `${m.llmFaults.ok}/${m.llmFaults.n} cases`)}
${card('Outage handling', pct(m.outages.ok, m.outages.n) + '%', `${m.outages.ok}/${m.outages.n} cases`)}
${card('Latency p50 / p95', `${(m.latency.normal.p50 / 1000).toFixed(1)}s / ${(m.latency.normal.p95 / 1000).toFixed(1)}s`, 'end to end, normal leads')}
</div>
<h2>Summary</h2><table>${summaryMd.split('\n').slice(2).map((l) => { const [a, b] = l.split(/\s\|\s/); return `<tr><td>${esc(a.replace(/^\|\s*/, ''))}</td><td>${esc((b || '').replace(/\s*\|$/, ''))}</td></tr>`; }).join('')}</table>
<h2>Every case (${groups.length} groups)</h2>
<table><thead><tr><th></th><th>ID</th><th>Group</th><th>Submitted message (start)</th><th>Scenario</th><th>Recorded row (intent / team / urgency)</th><th>Time</th><th>Checks</th></tr></thead><tbody>
${rows}
</tbody></table></main></body></html>`;
  return { html, summaryMd, metrics: m };
}
module.exports = { render, metrics };
if (require.main === module) {
  const out = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'));
  const { html, summaryMd } = render(out);
  fs.writeFileSync(path.join(__dirname, 'report.html'), html); fs.writeFileSync(path.join(__dirname, 'summary.md'), summaryMd); console.log(summaryMd);
}
