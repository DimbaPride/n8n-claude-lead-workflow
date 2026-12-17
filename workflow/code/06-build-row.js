// Deterministic business rules + the exact row/alert payloads. Plain code, so it is unit-tested and the LLM cannot override it.
const cfg = $('Config').first().json;
const item = $input.first().json;
const a = { ...item.analysis };
const fallback = !!item.fallback;

const SALES = ['purchase', 'demo_request', 'pricing_inquiry'];
const ENTERPRISE = ['201-1000', '1000+'];
const expectedTeam = (() => {
  if (a.intent === 'spam_or_irrelevant') return 'none_spam';
  if (a.intent === 'support_request') return 'support';
  if (a.intent === 'job_seeker') return 'hr';
  if (a.intent === 'partnership') return 'partnerships';
  if (SALES.includes(a.intent)) return ENTERPRISE.includes(a.company_size) ? 'enterprise_sales' : 'smb_sales';
  return a.routing_team; // "other": trust the model
})();

let routing_source = 'llm';
let team = a.routing_team;
if (fallback) { team = 'unassigned'; routing_source = 'fallback'; }
else if (team !== expectedTeam) { team = expectedTeam; routing_source = 'rule_override'; }

const hot = !fallback && !a.injection_suspected
  && ['purchase', 'demo_request'].includes(a.intent) && a.urgency === 'high'
  && a.confidence >= Number(cfg.hot_min_confidence || 0.6)
  && (team === 'enterprise_sales' || team === 'smb_sales');

const needs_review = fallback || a.confidence < Number(cfg.hot_min_confidence || 0.6) || a.injection_suspected || routing_source === 'rule_override';

// Spreadsheet formula injection guard: a cell starting with = + - @ would be evaluated by Sheets/Excel.
const cell = (v) => { const s = String(v == null ? '' : v); return /^[=+\-@\t\r]/.test(s) ? "'" + s : s; };
const l = item.lead;
const row = {
  lead_id: item.lead_id,
  received_at: item.received_at,
  name: cell(l.name), email: cell(l.email), company: cell(l.company),
  message_excerpt: cell(l.message.replace(/\s+/g, ' ').slice(0, 300)),
  intent: fallback ? 'unclassified' : a.intent,
  company_size: a.company_size, urgency: a.urgency, routing_team: team,
  summary: cell(a.summary), language: a.language,
  confidence: a.confidence, hot_lead: hot ? 'YES' : 'no',
  status: needs_review ? 'needs_review' : 'classified',
  llm_status: fallback ? 'fallback' : 'ok', llm_attempts: item.attempt || 0,
  routing_source, injection_suspected: a.injection_suspected ? 'YES' : 'no',
};

// Slack mrkdwn: escape control characters so form text cannot ping @channel or inject links.
const sl = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 220);
let alert = null;
if (hot) {
  alert = { kind: 'hot', channel: cfg.hot_channel, text:
    `:fire: Hot lead -> ${team}\n*${sl(l.name)}*${l.company ? ' at ' + sl(l.company) : ''} (${sl(l.email)})\n` +
    `Intent: ${a.intent} | Size: ${a.company_size} | Urgency: ${a.urgency}\n> ${sl(a.summary)}\nSheet key: ${item.lead_id}` };
} else if (fallback) {
  alert = { kind: 'fallback', channel: cfg.ops_channel, text:
    `:warning: LLM step failed after ${item.attempt} attempts (${(item.llm_trace || []).join(' > ')}). Lead saved with status needs_review.\n` +
    `*${sl(l.name)}* (${sl(l.email)}) - keyword hint: ${item.fallback_hint}. Please triage manually. Sheet key: ${item.lead_id}` };
}

return [{ json: {
  lead_id: item.lead_id, row, alert, hot, needs_review, fallback,
  response: { status: 'created', lead_id: item.lead_id, routing_team: team, hot_lead: hot, needs_review, llm_status: row.llm_status },
} }];
