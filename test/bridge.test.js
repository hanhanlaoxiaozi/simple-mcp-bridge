import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const exec = promisify(execFile);
const root = new URL('../', import.meta.url);
const baseEnv = { ...process.env };
for (const name of Object.keys(baseEnv)) {
  if (/^OPENAI_(API_KEY|BASE_URL|MODEL)$/i.test(name)) delete baseEnv[name];
}

test('bridge against a local chat/completions mock', { timeout: 25_000 }, async t => {
  const requests = [];
  const mock = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const prompt = payload.messages[0].content;
    requests.push({ path: req.url, method: req.method, key: req.headers.authorization, payload });

    if (prompt === 'slow') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{');
      return;
    }
    if (prompt === 'fail') {
      res.writeHead(401);
      res.end('private-error-body');
      return;
    }
    if (prompt === 'redirect') {
      res.writeHead(307, { Location: '/redirect-target' });
      res.end();
      return;
    }
    if (prompt === 'bad JSON') {
      res.end('{');
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { content: prompt === 'echo key' ? req.headers.authorization : 'mock reply' } }],
      usage: prompt === 'no usage' ? undefined : { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    }));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    mock.close(resolve);
    mock.closeAllConnections();
  }));
  const origin = `http://127.0.0.1:${mock.address().port}`;
  const fixture = await mkdtemp(fileURLToPath(new URL('node_modules/bridge-test-', root)));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const entry = `${fixture}/server.js`;
  const configPath = `${fixture}/config.json`;
  await copyFile(new URL('server.js', root), entry);
  await writeFile(configPath, JSON.stringify({
    defaultProfile: 'primary',
    timeoutMs: 700,
    profiles: {
      primary: { baseURL: `${origin}/primary/v1/`, apiKey: 'primary-secret', model: 'primary-model' },
      alternate: { baseURL: `${origin}/alternate`, model: 'alternate-model' },
    },
  }));

  async function connect(testContext, env = {}) {
    const transport = new StdioClientTransport({
      command: process.execPath, args: [entry], env: { ...baseEnv, ...env }, stderr: 'pipe',
    });
    const client = new Client({ name: 'bridge-test', version: '1.0.0' });
    const stderr = [];
    transport.stderr.on('data', chunk => stderr.push(chunk.toString()));
    const protocolErrors = [];
    client.onerror = error => protocolErrors.push(error.message);
    testContext.after(async () => {
      await client.close();
      assert.deepEqual(protocolErrors, []);
      assert.deepEqual(stderr, []);
    });
    await client.connect(transport);
    return (prompt, args = {}) => client.callTool({ name: 'query_model', arguments: { prompt, ...args } });
  }

  await t.test('lists the one tool and queries default and explicit profiles', async st => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry], env: baseEnv });
    const client = new Client({ name: 'bridge-list-test', version: '1.0.0' });
    st.after(() => client.close());
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['query_model']);
    assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['prompt', 'profile']);
    assert.equal(tools[0].inputSchema.additionalProperties, false);

    const call = await connect(st);
    const result = await call('hello');
    const output = result.structuredContent;
    assert.equal(output.text, 'mock reply');
    assert.deepEqual(output.usage, { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 });
    assert.ok(Number.isInteger(output.elapsed_ms) && output.elapsed_ms >= 0);
    assert.deepEqual(JSON.parse(result.content[0].text), output);
    assert.deepEqual(requests.at(-1), {
      path: '/primary/v1/chat/completions',
      method: 'POST',
      key: 'Bearer primary-secret',
      payload: { model: 'primary-model', messages: [{ role: 'user', content: 'hello' }], stream: false },
    });

    const alternate = await call('no usage', { profile: 'alternate' });
    assert.deepEqual(alternate.structuredContent.usage, { prompt_tokens: null, completion_tokens: null, total_tokens: null });
    assert.equal(requests.at(-1).path, '/alternate/chat/completions');
    assert.equal(requests.at(-1).payload.model, 'alternate-model');
    assert.equal(requests.at(-1).key, undefined);
  });

  await t.test('applies environment overrides and redacts credentials echoed by the upstream', async st => {
    const call = await connect(st, {
      OPENAI_BASE_URL: `${origin}/override/v1`, OPENAI_API_KEY: 'env-secret', OPENAI_MODEL: 'env-model',
    });
    const result = await call('echo key', { profile: 'primary' });
    assert.equal(requests.at(-1).path, '/override/v1/chat/completions');
    assert.equal(requests.at(-1).payload.model, 'env-model');
    assert.equal(requests.at(-1).key, 'Bearer env-secret');
    assert.equal(result.structuredContent.text, 'Bearer [redacted]');
    assert.doesNotMatch(JSON.stringify(result), /env-secret|primary-secret/);
  });

  await t.test('rejects tool overrides and sanitizes upstream errors, redirects and deadlines', async st => {
    const call = await connect(st);
    const count = requests.length;
    for (const args of [{ profile: 'missing' }, { baseURL: origin }, { apiKey: 'invalid' }]) {
      assert.equal((await call('hello', args)).isError, true);
    }
    assert.equal(requests.length, count);

    for (const [prompt, message] of [
      ['fail', 'Upstream returned HTTP 401.'],
      ['redirect', 'Upstream returned HTTP 307.'],
      ['bad JSON', 'Upstream returned invalid JSON.'],
      ['slow', 'Upstream request timed out.'],
    ]) {
      const previousCount = requests.length;
      const result = await call(prompt);
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, message);
      assert.equal(requests.length, previousCount + 1);
    }
  });

  await t.test('runs the self-check with readable output and a failure exit code', async () => {
    const run = env => exec(process.execPath, [entry, '--test'], { env: { ...baseEnv, ...env }, timeout: 5_000 });
    const { stdout, stderr } = await run();
    assert.equal(stderr, '');
    assert.equal(JSON.parse(stdout).text, 'mock reply');
    assert.equal(requests.at(-1).payload.messages[0].content, 'Reply with OK.');
    await assert.rejects(run({ OPENAI_BASE_URL: 'file:///private-secret' }), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.equal(error.stderr.trim(), 'Invalid base URL for the selected profile.');
      return true;
    });
    await rm(configPath);
    const envOnly = await run({ OPENAI_BASE_URL: origin, OPENAI_MODEL: 'env-only' });
    assert.equal(JSON.parse(envOnly.stdout).text, 'mock reply');
    assert.equal(requests.at(-1).payload.model, 'env-only');
  });
});
