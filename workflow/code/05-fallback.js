// All LLM attempts failed. The lead is NOT dropped: it gets a transparent rule-based stub and a human-review flag.
const item = $input.first().json;
const msg = String((item.lead && item.lead.message) || '');
const lc = msg.toLowerCase();
const hint = /\b(demo|pricing|price|quote|buy|purchase|trial|licen[cs]es?)\b/.test(lc) ? 'sales_keywords'
  : /\b(error|bug|broken|cannot|can't|not working|refund|invoice)\b/.test(lc) ? 'support_keywords' : 'no_keywords';
const analysis = {
  intent: 'other', company_size: 'unknown',
  urgency: /\b(urgent|asap|today|tomorrow|this week)\b/.test(lc) ? 'high' : 'medium',
  routing_team: 'none_spam', summary: msg.replace(/\s+/g, ' ').slice(0, 200),
  language: 'unknown', confidence: 0, injection_suspected: false,
};
return [{ json: { ...item, llm_ok: false, analysis, fallback: true, fallback_hint: hint } }];
