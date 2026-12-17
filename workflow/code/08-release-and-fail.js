// The Sheets write failed after its retries. Release the dedupe key so the client can resubmit,
// then put everything needed to recover the lead by hand into the error message (picked up by the error workflow).
const built = $('Build row and alert').first().json;
const sd = $getWorkflowStaticData('global');
sd.leads = sd.leads || {};
delete sd.leads[built.lead_id];
const err = ($input.first().json && $input.first().json.error) || {};
return [{ json: {
  failure: 'sheets_write_failed',
  detail: String(err.message || err.description || 'unknown').slice(0, 200),
  lead_id: built.lead_id,
  recovery_row: JSON.stringify(built.row),
} }];
