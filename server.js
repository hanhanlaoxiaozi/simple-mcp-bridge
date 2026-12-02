import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const settingsSchema = z.object({
  defaultProfile: z.string().min(1).default('default'),
  timeoutMs: z.number().int().min(1).max(60_000).default(15_000),
  profiles: z.record(z.string(), z.object({
    apiKey: z.string().optional(),
    baseURL: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
  })).default({ default: {} }),
});

class BridgeError extends Error {}

async function loadSettings() {
  let raw;
  try {
    raw = await readFile(new URL('./config.json', import.meta.url), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw new BridgeError('Cannot read config.json.');
  }
  try {
    const settings = settingsSchema.parse(raw === undefined ? {} : JSON.parse(raw.replace(/^\uFEFF/, '')));
    if (Object.hasOwn(settings.profiles, settings.defaultProfile)) return settings;
  } catch {
    throw new BridgeError('Invalid config.json.');
  }
  throw new BridgeError('The configured default profile does not exist.');
}

function resolveProfile(settings, name) {
  if (!Object.hasOwn(settings.profiles, name)) throw new BridgeError('Unknown profile.');
  const profile = settings.profiles[name];
  const apiKey = process.env.OPENAI_API_KEY || profile.apiKey;
  const baseURL = process.env.OPENAI_BASE_URL || profile.baseURL;
  const model = process.env.OPENAI_MODEL || profile.model;
  if (!baseURL || !model) throw new BridgeError('The selected profile requires a base URL and model.');

  try {
    const url = new URL(baseURL);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error();
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
    return { apiKey, url, model };
  } catch {
    throw new BridgeError('Invalid base URL for the selected profile.');
  }
}

function redact(text, settings) {
  const keys = new Set([process.env.OPENAI_API_KEY, ...Object.values(settings.profiles).map(profile => profile.apiKey)]);
  for (const key of [...keys].filter(Boolean).sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(key, '[redacted]');
  }
  return text;
}

async function queryModel(settings, { prompt, profile = settings.defaultProfile }, signal) {
  const { apiKey, url, model } = resolveProfile(settings, profile);
  const started = performance.now();
  const deadline = AbortSignal.timeout(settings.timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false }),
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new BridgeError(`Upstream returned HTTP ${response.status}.`);
    }

    const data = await response.json();
    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply !== 'string') throw new BridgeError('The upstream response contains no text.');
    const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {
      text: redact(reply, settings),
      usage: {
        prompt_tokens: tokens(data.usage?.prompt_tokens),
        completion_tokens: tokens(data.usage?.completion_tokens),
        total_tokens: tokens(data.usage?.total_tokens),
      },
      elapsed_ms: Math.round(performance.now() - started),
    };
  } catch (error) {
    if (deadline.aborted) throw new BridgeError('Upstream request timed out.');
    if (signal?.aborted) throw new BridgeError('Request cancelled.');
    if (error instanceof BridgeError) throw error;
    if (error instanceof SyntaxError) throw new BridgeError('Upstream returned invalid JSON.');
    throw new BridgeError('Upstream request failed.');
  }
}

async function main() {
  const settings = await loadSettings();
  if (process.argv.slice(2).length === 1 && process.argv[2] === '--test') {
    const result = await queryModel(settings, { prompt: 'Reply with OK.' });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (process.argv.length > 2) throw new BridgeError('Usage: node server.js [--test]');

  const server = new McpServer({ name: 'simple-mcp-bridge', version: '0.1.0' });
  server.registerTool('query_model', {
    description: 'Send a prompt to a configured model profile and return text, token usage and elapsed time.',
    inputSchema: z.strictObject({
      prompt: z.string().min(1).describe('User prompt to send to the model'),
      profile: z.string().min(1).optional().describe('Configured profile name. Omit to use the default.'),
    }),
  }, async (args, { signal }) => {
    try {
      const result = await queryModel(settings, args, signal);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof BridgeError ? error.message : 'Query failed.' }],
      };
    }
  });
  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  process.stderr.write((error instanceof BridgeError ? error.message : 'Bridge startup failed.') + '\n');
  process.exitCode = 1;
});
