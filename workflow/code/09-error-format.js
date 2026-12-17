// Error workflow: build a short, safe Slack message from the Error Trigger payload.
const cfg = $('Config').first().json;
const e = $input.first().json;
const ex = e.execution || {};
const err = ex.error || {};
const sl = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const msg = String(err.message || 'unknown error');
const text = `:rotating_light: n8n workflow failed: *${sl((e.workflow || {}).name)}*\n` +
  `Execution ${sl(ex.id)} | last node: ${sl(ex.lastNodeExecuted)}\nError: ${sl(msg).slice(0, 1800)}\n` +
  'The submitter received an HTTP 500 and may resubmit; the dedupe key was released. The error message carries recovery_row: append it to the sheet by hand if the client does not resubmit.';
return [{ json: { channel: cfg.ops_channel, text, kind: 'error' } }];
