// Idempotency check against workflow static data. A key is "processing" (short lock) until the Sheets
// write succeeds, then "done" for dedupe_ttl_hours. Failed runs release the key so a retry is possible.
const cfg = $('Config').first().json;
const item = $input.first().json;
const sd = $getWorkflowStaticData('global');
sd.leads = sd.leads || {};
const now = Date.now();
const ttl = Number(cfg.dedupe_ttl_hours || 24) * 3600 * 1000;
const lock = 120 * 1000;

for (const k of Object.keys(sd.leads)) {
  const e = sd.leads[k];
  if (now - e.at > (e.state === 'done' ? ttl : lock)) delete sd.leads[k];
}

const existing = sd.leads[item.lead_id];
if (existing) {
  return [{ json: { ...item, is_duplicate: true, duplicate_of: { state: existing.state, first_seen_at: new Date(existing.at).toISOString() } } }];
}
sd.leads[item.lead_id] = { state: 'processing', at: now };
return [{ json: { ...item, is_duplicate: false } }];
