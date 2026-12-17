'use strict';
/**
 * LOCAL DEMO ONLY. A tiny HTTP server that speaks a subset of the Anthropic Messages API
 * (POST /v1/messages with a forced tool call) and answers by shelling out to the Claude Code CLI:
 *
 *   claude -p --output-format json --json-schema <tool input_schema> --tools "" ...
 *
 * It exists because this machine has a Claude Code subscription but no Anthropic API key.
 * In production the n8n workflow calls https://api.anthropic.com directly (same request shape),
 * and this file is not used at all.
 *
 * Fault injection (used by the eval to exercise the empty/invalid-output paths):
 *   POST /admin/faults {"mode":"empty|empty_tool|invalid|http500|garbage","count":N}
 *   The next N model calls misbehave; /admin/state shows what is armed and call counters.
 */
const http = require('node:http');
const { spawn } = require('node:child_process');
const os = require('node:os');
const crypto = require('node:crypto');

const FAULT_MODES = ['empty', 'empty_tool', 'invalid', 'http500', 'garbage'];

function buildClaudeArgs({ system, schema, model }) {
  const args = [
    '-p', '--output-format', 'json',
    '--model', model || process.env.CLAUDE_MODEL || 'sonnet',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--no-session-persistence',
  ];
  if (system) args.push('--system-prompt', system);
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  return args;
}

function runClaude({ system, user, schema, model, timeoutMs = 120000, bin }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin || process.env.CLAUDE_BIN || 'claude', buildClaudeArgs({ system, schema, model }), {
      cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let out = ''; let err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`claude timed out after ${timeoutMs}ms`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err.slice(0, 300)}`));
      let env;
      try { env = JSON.parse(out); } catch { return reject(new Error(`claude returned non-JSON: ${out.slice(0, 200)}`)); }
      if (env.is_error) return reject(new Error(`claude error: ${String(env.result).slice(0, 300)}`));
      const data = env.structured_output !== undefined && env.structured_output !== null ? env.structured_output : env.result;
      resolve({ data, usage: env.usage || {} });
    });
    child.stdin.end(user);
  });
}

function messageText(messages) {
  return (messages || []).map((m) => (typeof m.content === 'string'
    ? m.content
    : (m.content || []).map((b) => b.text || '').join('\n'))).join('\n\n');
}

function toAnthropicResponse({ data, toolName, model, usage }) {
  const base = {
    id: 'msg_gw_' + crypto.randomBytes(6).toString('hex'), type: 'message', role: 'assistant',
    model: model || 'claude-via-cli', stop_sequence: null,
    usage: { input_tokens: usage.input_tokens || 0, output_tokens: usage.output_tokens || 0 },
  };
  if (toolName && data && typeof data === 'object') {
    return { ...base, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_gw_' + crypto.randomBytes(4).toString('hex'), name: toolName, input: data }] };
  }
  return { ...base, stop_reason: 'end_turn', content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }] };
}

function applyFault(mode, toolName) {
  const id = 'toolu_fault';
  const base = { id: 'msg_fault', type: 'message', role: 'assistant', model: 'fault', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } };
  switch (mode) {
    case 'empty': return { status: 200, body: { ...base, stop_reason: 'end_turn', content: [] } };
    case 'empty_tool': return { status: 200, body: { ...base, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: toolName, input: {} }] } };
    case 'invalid': return { status: 200, body: { ...base, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: toolName, input: { intent: 'banana', company_size: 'huge', urgency: 'asap', routing_team: 'everyone', summary: 12, confidence: 7 } }] } };
    case 'garbage': return { status: 200, body: { ...base, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sure! Here is the analysis you asked for: the lead looks great.' }] } };
    case 'http500': return { status: 500, body: { type: 'error', error: { type: 'api_error', message: 'Injected upstream failure' } } };
    default: return null;
  }
}

function createGateway({ run = runClaude, log = () => {} } = {}) {
  const state = { faults: [], calls: 0, faulted: 0, llmCalls: 0, errors: 0 };
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let b = ''; req.on('data', (d) => { b += d; if (b.length > 2e6) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => resolve(b)); req.on('error', reject);
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, role: 'local-demo-llm-gateway' });
      if (req.url === '/admin/state') return send(res, 200, { faults: state.faults, calls: state.calls, faulted: state.faulted, llmCalls: state.llmCalls, errors: state.errors });
      if (req.method === 'POST' && req.url === '/admin/faults') {
        const { mode, count = 1 } = JSON.parse((await readBody(req)) || '{}');
        if (mode === 'clear') { state.faults = []; return send(res, 200, { ok: true }); }
        if (!FAULT_MODES.includes(mode)) return send(res, 400, { error: `mode must be one of ${FAULT_MODES.join(', ')} or clear` });
        state.faults = Array(Number(count)).fill(mode);
        return send(res, 200, { ok: true, armed: state.faults.length, mode });
      }
      if (req.method === 'POST' && req.url === '/v1/messages') {
        state.calls += 1;
        let payload;
        try { payload = JSON.parse(await readBody(req)); } catch { return send(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'invalid JSON body' } }); }
        const tool = Array.isArray(payload.tools) ? payload.tools[0] : null;
        const toolName = tool && tool.name;
        if (state.faults.length) {
          const mode = state.faults.shift();
          state.faulted += 1;
          const f = applyFault(mode, toolName);
          log(`fault injected: ${mode}`);
          return send(res, f.status, f.body);
        }
        if (!Array.isArray(payload.messages) || !payload.messages.length) {
          return send(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'messages is required' } });
        }
        const system = Array.isArray(payload.system) ? payload.system.map((b) => b.text).join('\n') : payload.system;
        try {
          state.llmCalls += 1;
          const out = await run({ system, user: messageText(payload.messages), schema: tool && tool.input_schema, model: process.env.CLAUDE_MODEL });
          return send(res, 200, toAnthropicResponse({ data: out.data, toolName, model: payload.model, usage: out.usage }));
        } catch (e) {
          state.errors += 1;
          return send(res, 529, { type: 'error', error: { type: 'overloaded_error', message: String(e.message) } });
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: String(e.message) });
    }
  });
  return { server, state };
}

module.exports = { createGateway, buildClaudeArgs, messageText, toAnthropicResponse, applyFault, FAULT_MODES };

if (require.main === module) {
  const port = Number(process.env.GATEWAY_PORT || 8787);
  const { server } = createGateway({ log: (m) => console.log('[gateway]', m) });
  server.listen(port, '127.0.0.1', () => console.log(`[gateway] local demo LLM gateway on http://127.0.0.1:${port} (NOT for production)`));
}
