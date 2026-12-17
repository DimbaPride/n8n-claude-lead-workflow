// Validate and normalise the raw webhook payload. Never throws: bad input becomes {valid:false, errors:[...]}.
const cfg = $('Config').first().json;
const raw = $input.first().json;
const body = raw.body && typeof raw.body === 'object' && !Array.isArray(raw.body) ? raw.body : {};
const headers = raw.headers || {};

const errors = [];
const clean = (v, max) => String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
function field(names, max, label, required) {
  for (const n of names) {
    const v = body[n];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') { errors.push(`${label} must be a string`); return ''; }
    return clean(v, max);
  }
  if (required) errors.push(`${label} is required`);
  return '';
}

const name = field(['name', 'full_name'], 120, 'name', true);
const email = field(['email', 'work_email'], 254, 'email', true).toLowerCase();
const company = field(['company', 'organization'], 160, 'company', false);
const message = field(['message', 'comments', 'details'], 4000, 'message', true);

if (email && !/^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}$/.test(email)) errors.push('email is not a valid address');
if (message && message.length < 10) errors.push('message must be at least 10 characters');

// Idempotency key: explicit header/field wins, otherwise a stable hash of email + normalised message.
// (Non-cryptographic cyrb53 twice; it only has to be stable and collision-resistant enough for dedupe.)
function cyrb53(str, seed) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
const explicit = clean(String(headers['idempotency-key'] || body.idempotency_key || ''), 100);
const normalized = message.toLowerCase().replace(/\s+/g, ' ');
const lead_id = explicit
  ? 'ik_' + explicit.replace(/[^A-Za-z0-9_.-]/g, '')
  : 'ld_' + cyrb53(email + '|' + normalized, 1) + cyrb53(email + '|' + normalized, 7);

return [{ json: {
  valid: errors.length === 0,
  errors,
  lead_id,
  key_source: explicit ? 'client' : 'content_hash',
  received_at: new Date().toISOString(),
  lead: { name, email, company, message },
} }];
