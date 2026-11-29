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

for (const step of run.steps ?? []) {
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
process.stdout.write('fake cli done\n');
