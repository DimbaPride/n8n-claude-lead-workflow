// The Sheets write succeeded: mark the key done, so later duplicates are rejected for dedupe_ttl_hours.
const built = $('Build row and alert').first().json;
const sd = $getWorkflowStaticData('global');
sd.leads = sd.leads || {};
sd.leads[built.lead_id] = { state: 'done', at: Date.now() };
return [{ json: { lead_id: built.lead_id, hot: built.hot, alert: built.alert, response: built.response } }];
