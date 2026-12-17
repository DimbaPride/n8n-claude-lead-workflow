'use strict';
// Renders assets/cover.html from the real eval results; then run Edge headless (see README) to make cover.png.
const fs = require('node:fs');
const path = require('node:path');
const { metrics } = require('../eval/report');
const root = path.join(__dirname, '..');
const out = JSON.parse(fs.readFileSync(path.join(root, 'eval/results.json'), 'utf8'));
const m = metrics(out);
const pct = (a, b) => `${Math.round((1000 * a) / b) / 10}%`;
const prec = pct(m.hot.tp, m.hot.tp + m.hot.fp), rec = pct(m.hot.tp, m.hot.tp + m.hot.fn);
const stats = [
  [pct(m.routing.ok, m.routing.n), 'routing accuracy', `${m.routing.ok}/${m.routing.n} labelled leads`],
  [`${prec.replace('%','')} / ${rec}`, 'hot-lead precision / recall', `${m.hot.tp + m.hot.fn} hot leads in the set`],
  [`${m.passed}/${m.cases}`, 'cases fully correct', 'incl. malformed, dupes, injection'],
  [pct(m.llmFaults.ok, m.llmFaults.n), 'LLM failure paths handled', `${m.llmFaults.n} injected failures, 0 leads lost`],
];
const steps = ['Webhook', 'Validate', 'Dedupe key', 'Claude + JSON schema', 'Retry / fallback', 'Google Sheets', 'Slack alert'];
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:1400px;height:880px;background:linear-gradient(135deg,#0f1b33 0%,#16294d 60%,#1c3a6b 100%);font-family:Segoe UI,Arial,sans-serif;color:#fff;position:relative;overflow:hidden}
.pad{padding:64px 72px}.tag{display:inline-block;background:#ff6d5a;color:#fff;font-weight:700;letter-spacing:.08em;font-size:20px;padding:6px 16px;border-radius:6px}
h1{font-size:58px;line-height:1.1;margin:24px 0 16px;font-weight:800}h1 span{color:#ff8f7f}p.sub{font-size:24px;color:#c4d0ea;margin:0;max-width:1000px;line-height:1.35}
.flow{position:absolute;left:72px;right:72px;top:370px;display:flex;align-items:center;gap:0}
.n{flex:1;background:rgba(255,255,255,.08);border:2px solid rgba(255,255,255,.22);border-radius:14px;padding:18px 8px;text-align:center;font-size:21px;font-weight:600;min-height:86px;display:flex;align-items:center;justify-content:center}
.n.hl{background:#ff6d5a;border-color:#ff6d5a}.a{width:26px;text-align:center;color:#8fa3cc;font-size:26px}
.stats{position:absolute;left:72px;right:72px;top:540px;display:flex;gap:20px}
.s{flex:1;min-height:210px;background:#fff;color:#14213d;border-radius:16px;padding:22px 24px}.s .v{font-size:44px;white-space:nowrap;font-weight:800;color:#e0452f}.s .l{font-size:22px;font-weight:700;margin-top:4px}.s .d{font-size:17px;color:#5a6785;margin-top:4px}
.foot{position:absolute;left:72px;right:72px;bottom:26px;font-size:18px;color:#9fb0d4;display:flex;justify-content:space-between}
</style></head><body><div class="pad"><span class="tag">n8n WORKFLOW</span>
<h1>Lead intake in n8n with a <span>Claude step</span><br>that survives empty and invalid output</h1>
<p class="sub">Form in, validated and deduplicated, classified into a strict schema with retry and fallback, written to Sheets, hot leads to Slack.</p></div>
<div class="flow">${steps.map((s, i) => `<div class="n${i === 3 || i === 4 ? ' hl' : ''}">${s}</div>${i < steps.length - 1 ? '<div class="a">&rarr;</div>' : ''}`).join('')}</div>
<div class="stats">${stats.map(([v, l, d]) => `<div class="s"><div class="v">${v}</div><div class="l">${l}</div><div class="d">${d}</div></div>`).join('')}</div>
<div class="foot"><span>Showcase project, fictional data. Measured on a live local n8n ${out.n8nVersion} run (${m.cases} cases).</span><span>Error workflow + backoff + dedupe + eval report included</span></div>
</body></html>`;
fs.writeFileSync(path.join(root, 'assets/cover.html'), html);
console.log('assets/cover.html written');
