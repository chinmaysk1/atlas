// The runner's own MCP client: the scripts around each job (finding work, dedupe, submitting assets) talk
// to Atlas the same way the agents do, with the same token.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export class McpToolError extends Error {}

export interface Atlas {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  call<T = any>(tool: string, args?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

export async function connectAtlas(url: string, token: string, fetchImpl?: typeof fetch): Promise<Atlas> {
  if (!token) throw new Error('ATLAS_MCP_TOKEN is not set (see docs/P5-NOTES.md: mint a propose token)');
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  const client = new Client({ name: 'atlas-agent-runner', version: '0.1.0' });
  await client.connect(transport);
  return {
    async call(tool, args = {}) {
      const r = (await client.callTool({ name: tool, arguments: args })) as {
        isError?: boolean;
        content: { type: string; text?: string }[];
      };
      const text = r.content.find((c) => c.type === 'text')?.text ?? '';
      if (r.isError) throw new McpToolError(`${tool}: ${text}`);
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    },
    close: () => client.close(),
  };
}
