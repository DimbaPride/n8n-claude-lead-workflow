'use strict';
/**
 * Local stand-in for Google Sheets and Slack so the workflow can run end to end without accounts.
 *   POST /sheets/upsert   {key, row}      append, or update the row with the same key (like Sheets "append or update")
 *   POST /slack           {channel, text} records an alert
 *   GET  /state           everything recorded
 *   POST /reset           clear
 *   POST /fail            {target:"sheets|slack", count:N, status?:503} next N calls to that target fail
 */
const http = require('node:http');

function createMock() {
  const state = { rows: [], slack: [], calls: { sheets: 0, slack: 0 }, fail: { sheets: 0, slack: 0 }, failStatus: 503, failedCalls: { sheets: 0, slack: 0 } };
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((resolve) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => resolve(b)); });
  const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && url === '/state') return send(res, 200, state);
    if (req.method === 'GET' && url === '/health') return send(res, 200, { ok: true });
    let body = {};
    if (req.method === 'POST') { try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'bad json' }); } }
    if (req.method === 'POST' && url === '/reset') {
      state.rows = []; state.slack = []; state.calls = { sheets: 0, slack: 0 }; state.fail = { sheets: 0, slack: 0 }; state.failedCalls = { sheets: 0, slack: 0 };
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url === '/fail') {
      state.fail[body.target] = Number(body.count || 1); state.failStatus = Number(body.status || 503);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (url === '/sheets/upsert' || url === '/slack')) {
      const target = url === '/slack' ? 'slack' : 'sheets';
      state.calls[target] += 1;
      if (state.fail[target] > 0) {
        state.fail[target] -= 1; state.failedCalls[target] += 1;
        return send(res, state.failStatus, { error: { message: `injected ${target} outage` } });
      }
      if (target === 'sheets') {
        if (!body.key || !body.row) return send(res, 400, { error: 'key and row required' });
        const i = state.rows.findIndex((r) => r.lead_id === body.key);
        if (i >= 0) { state.rows[i] = { ...body.row, _updated: true }; return send(res, 200, { action: 'updated', row: i + 2 }); }
        state.rows.push(body.row);
        return send(res, 200, { action: 'appended', row: state.rows.length + 1 });
      }
      state.slack.push({ at: new Date().toISOString(), ...body });
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'not found' });
  });
  return { server, state };
}
module.exports = { createMock };
if (require.main === module) {
  const port = Number(process.env.MOCK_PORT || 8788);
  createMock().server.listen(port, '127.0.0.1', () => console.log(`[mock] Sheets+Slack mock on http://127.0.0.1:${port}`));
}
