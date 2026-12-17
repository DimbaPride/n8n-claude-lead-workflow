'use strict';
const fs = require('node:fs');
const path = require('node:path');

const CFG = { mode: 'demo', llm_model: 'claude-sonnet-5-5', max_llm_attempts: 3, backoff_base_s: 1, dedupe_ttl_hours: 24, hot_min_confidence: 0.6, hot_channel: '#hot-leads', ops_channel: '#lead-ops' };

/** Runs a workflow/code/*.js file exactly as the n8n Code node would, with stubbed n8n globals. */
function runNode(file, { json = {}, nodes = {}, staticData = {} } = {}) {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'workflow', 'schema.json'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '..', 'workflow', 'code', file), 'utf8').replace(/__SCHEMA_JSON__/g, schema);
  const all = { Config: CFG, ...nodes };
  const $ = (name) => { if (!(name in all)) throw new Error(`Referenced node doesn't exist: ${name}`); return { first: () => ({ json: all[name] }) }; };
  const fn = new Function('$input', '$', '$getWorkflowStaticData', src);
  const out = fn({ first: () => ({ json }) }, $, () => staticData);
  return out[0].json;
}
const webhook = (body, headers = {}) => ({ headers, params: {}, query: {}, body });
const goodAnalysis = (o = {}) => ({ intent: 'demo_request', company_size: '201-1000', urgency: 'high', routing_team: 'enterprise_sales', summary: 'Wants a demo this week.', language: 'en', confidence: 0.9, injection_suspected: false, ...o });
const lead = { name: 'Dana Reyes', email: 'dana@helix.example', company: 'Helix', message: 'We need a demo this week please.' };
module.exports = { runNode, webhook, goodAnalysis, lead, CFG };
