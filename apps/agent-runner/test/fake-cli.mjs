#!/usr/bin/env node
// A fake Claude Code / Codex for the tests. It is started exactly like the real CLIs (same arguments,
// prompt on stdin, MCP config the runner wrote) and replays a canned script of tool calls against the
// atlas MCP server it was given.
//
// FAKE_CLI_SCRIPT = a JSON file: { "runs": [ { "steps": [...] }, ... ] } (the n-th invocation uses runs[n],
// the last one repeats) or { "steps": [...] }, or { "claude": {...}, "codex": {...} } per CLI.
// FAKE_CLI_LOG = a JSONL file; one line per invocation (argv, cwd, flavour, prompt length).
// Steps:
//   { "print": "text" }                        print to stdout
//   { "exit": 1 }                              stop with that code
//   { "copy": "/abs/file", "to": "model.ts" }  copy a file into the working folder
//   { "write": "selfcheck.json", "json": {} }  write JSON into the working folder
//   { "tool": "create_node", "args": {...}, "forEach": "canvas-new.json:items" }
//      call an MCP tool; strings may use ${item.x} (forEach element) and ${file.a.0.b} (the JSON file).
// AI mode (Claude `--output-format stream-json`, Codex `exec --json`): the same steps come out as the CLI's
// JSON events (tool calls as tool_use / mcp_tool_call items), plus:
//   { "say": "text", "chunks": 3, "delay": 50, "resumed": "text" }  answer text (Claude: that many deltas, `resumed` instead on --resume; Codex: one agent_message)
//   { "sleep": 200 }                 wait (to see streaming)
//   { "limit": "Claude AI usage limit reached|1735689600" }  fail the way a usage limit does, exit 1
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const argv = process.argv.slice(2);
const flavour = argv.includes('-p') ? 'claude' : argv[0] === 'exec' ? 'codex' : 'unknown';
const cwd = process.cwd();

let promptText = '';
for await (const chunk of process.stdin) promptText += chunk;

const logFile = process.env.FAKE_CLI_LOG;
let runIndex = 0;
if (logFile) {
  runIndex = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0;
  appendFileSync(logFile, JSON.stringify({ flavour, argv, cwd, promptLength: promptText.length, prompt: promptText.slice(0, 12000) }) + '\n');
}

function mcpTarget() {
  const token = process.env.ATLAS_MCP_TOKEN ?? '';
  if (flavour === 'claude') {
    const cfg = JSON.parse(readFileSync(argv[argv.indexOf('--mcp-config') + 1], 'utf8'));
    const names = Object.keys(cfg.mcpServers);
    if (names.length !== 1 || names[0] !== 'atlas') throw new Error(`expected only the atlas server, got ${names}`);
    if (!argv.includes('--strict-mcp-config')) throw new Error('missing --strict-mcp-config');
    const s = cfg.mcpServers.atlas;
    return { url: s.url, auth: s.headers.Authorization.replace('${ATLAS_MCP_TOKEN}', token) };
  }
  // AI mode passes the atlas server with -c overrides instead of config.toml
  const over = argv.map((a, i) => (argv[i - 1] === '-c' ? a : null)).filter(Boolean);
  const urlOver = over.find((a) => a.startsWith('mcp_servers.atlas.url='));
  if (urlOver) {
    if (!over.includes('mcp_servers.atlas.bearer_token_env_var="ATLAS_MCP_TOKEN"')) throw new Error('codex -c does not use ATLAS_MCP_TOKEN');
    if (over.some((a) => /^mcp_servers\.(?!atlas\.)/.test(a))) throw new Error('codex got another MCP server');
    return { url: JSON.parse(urlOver.slice('mcp_servers.atlas.url='.length)), auth: `Bearer ${token}` };
  }
  const toml = readFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'utf8');
  const servers = [...toml.matchAll(/^\[mcp_servers\.([^\]]+)\]/gm)].map((m) => m[1]);
  if (servers.length !== 1 || servers[0] !== 'atlas') throw new Error(`expected only the atlas server, got ${servers}`);
  if (!/bearer_token_env_var = "ATLAS_MCP_TOKEN"/.test(toml)) throw new Error('codex config does not use ATLAS_MCP_TOKEN');
  return { url: JSON.parse(/^url = (.+)$/m.exec(toml)[1]), auth: `Bearer ${token}` };
}

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function fill(v, ctx) {
  if (typeof v === 'string') {
    const whole = /^\$\{([^}]+)\}$/.exec(v);
    if (whole) return get(ctx, whole[1]);
    return v.replace(/\$\{([^}]+)\}/g, (_, p) => String(get(ctx, p) ?? ''));
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, ctx));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, ctx)]));
  return v;
}

const script = JSON.parse(readFileSync(process.env.FAKE_CLI_SCRIPT, 'utf8'));
const mine = script[flavour] ?? script;
const run = mine.runs ? mine.runs[Math.min(runIndex, mine.runs.length - 1)] : mine;

let client = null;
async function mcp() {
  if (client) return client;
  const t = mcpTarget();
  client = new Client({ name: 'fake-cli', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(t.url), { requestInit: { headers: { authorization: t.auth } } }));
  return client;
}

// AI mode output formats
const streamJson = flavour === 'claude' && argv[argv.indexOf('--output-format') + 1] === 'stream-json';
const codexJson = flavour === 'codex' && argv.includes('--json');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const argAfter = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
const sessionId = argAfter('--resume') ?? argAfter('--session-id') ?? randomUUID();
let said = '';
let n = 0;
if (streamJson) out({ type: 'system', subtype: 'init', session_id: sessionId, model: argAfter('--model'), tools: [], mcp_servers: [{ name: 'atlas', status: 'connected' }] });
if (codexJson) out({ type: 'thread.started', thread_id: randomUUID() });

for (const step of run.steps ?? []) {
  if ((streamJson || codexJson) && ('say' in step || 'sleep' in step || 'limit' in step || 'tool' in step)) {
    if ('sleep' in step) await sleep(step.sleep);
    else if ('say' in step) {
      // a follow-up (--resume) says `resumed` when the step has one
      const sayText = argv.includes('--resume') && step.resumed ? step.resumed : step.say;
      if (codexJson) out({ type: 'item.completed', item: { id: `item_${n++}`, type: 'agent_message', text: sayText } });
      else {
        out({ type: 'stream_event', event: { type: 'message_start', message: { id: `msg_${n++}` } } });
        out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
        const k = Math.max(1, step.chunks ?? 1);
        const size = Math.ceil(sayText.length / k);
        for (let i = 0; i < sayText.length; i += size) {
          out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: sayText.slice(i, i + size) } } });
          if (step.delay) await sleep(step.delay);
        }
        out({ type: 'assistant', message: { content: [{ type: 'text', text: sayText }] }, session_id: sessionId });
      }
      said += (said ? '\n\n' : '') + sayText;
    } else if ('limit' in step) {
      if (codexJson) out({ type: 'turn.failed', error: { message: step.limit } });
      else out({ type: 'result', subtype: 'success', is_error: true, result: step.limit, session_id: sessionId });
      if (client) await client.close();
      process.exit(1);
    } else {
      const id = `toolu_${n++}`;
      const args = fill(step.args ?? {}, {});
      if (codexJson) out({ type: 'item.started', item: { id, type: 'mcp_tool_call', server: 'atlas', tool: step.tool, arguments: args, status: 'in_progress' } });
      else {
        out({ type: 'stream_event', event: { type: 'message_start', message: { id: `msg_${n}` } } });
        out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: `mcp__atlas__${step.tool}`, input: {} } } });
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__atlas__${step.tool}`, input: args }] }, session_id: sessionId });
      }
      const r = await (await mcp()).callTool({ name: step.tool, arguments: args });
      const text = r.content?.[0]?.text ?? '';
      if (codexJson) out({ type: 'item.completed', item: { id, type: 'mcp_tool_call', server: 'atlas', tool: step.tool, arguments: args, status: r.isError ? 'failed' : 'completed' } });
      else out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: !!r.isError } ] } });
      if (step.expectError !== undefined && !!r.isError !== step.expectError) {
        process.stderr.write(`tool ${step.tool} isError=${!!r.isError}: ${text}\n`);
        process.exit(3);
      }
    }
    continue;
  }
  if (step.isolated) {
    const emptyConfig = flavour === 'claude'
      ? Object.keys(JSON.parse(readFileSync(argv[argv.indexOf('--mcp-config') + 1], 'utf8')).mcpServers).length === 0
      : !readFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'utf8').includes('[mcp_servers.');
    if (process.env.ATLAS_MCP_TOKEN || !emptyConfig) throw new Error('Expected a CLI without Atlas credentials or MCP tools');
  } else if ('print' in step) process.stdout.write(step.print + '\n');
  else if ('exit' in step) {
    if (client) await client.close();
    process.exit(step.exit);
  } else if ('copy' in step) copyFileSync(step.copy, join(cwd, step.to));
  else if ('write' in step) writeFileSync(join(cwd, step.write), JSON.stringify(step.json, null, 2));
  else if ('tool' in step) {
    let list = [undefined];
    let file;
    if (step.forEach || step.file) {
      const [f, path] = (step.forEach ?? step.file).split(':');
      file = JSON.parse(readFileSync(join(cwd, f), 'utf8'));
      if (step.forEach) list = get(file, path) ?? [];
    }
    for (const item of list) {
      const r = await (await mcp()).callTool({ name: step.tool, arguments: fill(step.args ?? {}, { item, file }) });
      process.stdout.write(`[tool ${step.tool}] ${r.isError ? 'ERROR ' : ''}${r.content?.[0]?.text?.slice(0, 200) ?? ''}\n`);
    }
  }
}
if (client) await client.close();
if (streamJson) out({ type: 'result', subtype: 'success', is_error: false, result: said, session_id: sessionId });
else if (codexJson) out({ type: 'turn.completed', usage: {} });
else process.stdout.write('fake cli done\n');
