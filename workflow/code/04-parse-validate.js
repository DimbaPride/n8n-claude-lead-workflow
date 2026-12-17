// Turn the raw model response into a validated analysis, or a precise failure reason.
// The classic "empty output" bug (HTTP 200 but no usable content) is its own explicit branch.
const cfg = $('Config').first().json;
const prev = $('Prepare LLM call').first().json;
const r = $input.first().json || {};
const SCHEMA = __SCHEMA_JSON__;

function validate(d) {
  const errs = [];
  const P = SCHEMA.properties;
  for (const key of SCHEMA.required) if (!(key in d)) errs.push(`missing ${key}`);
  for (const key of Object.keys(d)) if (!(key in P)) errs.push(`unexpected field ${key}`);
  for (const [key, def] of Object.entries(P)) {
    if (!(key in d)) continue;
    const v = d[key];
    if (def.type === 'string' && typeof v !== 'string') errs.push(`${key} must be a string`);
    else if (def.enum && !def.enum.includes(v)) errs.push(`${key} has invalid value ${JSON.stringify(v).slice(0, 40)}`);
    if (def.type === 'number' && (typeof v !== 'number' || !isFinite(v) || v < def.minimum || v > def.maximum)) errs.push(`${key} must be a number in [0,1]`);
    if (def.type === 'boolean' && typeof v !== 'boolean') errs.push(`${key} must be a boolean`);
  }
  if (typeof d.summary === 'string' && !d.summary.trim()) errs.push('summary is empty');
  return errs;
}

function result(ok, reason, detail, analysis) {
  const trace = [...(prev.llm_trace || []), ok ? 'ok' : reason];
  const base = Number(cfg.backoff_base_s || 1);
  const { request: _req, ...carry } = prev;
  return [{ json: {
    ...carry, llm_ok: ok, llm_reason: ok ? null : reason, llm_detail: detail || null, llm_trace: trace,
    last_error: ok ? null : `${reason}${detail ? ': ' + detail : ''}`.slice(0, 200),
    backoff_seconds: Math.round(base * Math.pow(2, prev.attempt - 1)),
    max_attempts: Number(cfg.max_llm_attempts || 3),
    llm_latency_ms: Date.now() - prev.attempt_started_at,
    ...(analysis ? { analysis } : {}),
  } }];
}

if (r.error || r.type === 'error') {
  const msg = typeof r.error === 'string' ? r.error : (r.error && r.error.message) || JSON.stringify(r.error || r).slice(0, 120);
  return result(false, 'http_error', String(msg).slice(0, 120));
}
const content = r.content;
if (!Array.isArray(content) || content.length === 0) return result(false, 'empty_output', 'response had no content blocks');

let data;
const tool = content.find((b) => b && b.type === 'tool_use');
if (tool) {
  data = tool.input;
} else {
  const text = content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n').trim();
  if (!text) return result(false, 'empty_output', 'text block was empty');
  try { data = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch (e) { return result(false, 'not_json', 'model returned prose instead of the tool call'); }
}
if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length === 0) {
  return result(false, 'empty_output', 'tool call carried no fields');
}
const errs = validate(data);
if (errs.length) return result(false, 'schema_violation', errs.slice(0, 4).join('; '));
data.summary = data.summary.trim().slice(0, 240);
return result(true, null, null, data);
