import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { HeartbeatFilter, createProxy } from './proxy.mjs';

async function filter(chunks, options) {
  const output = [];
  for await (const chunk of Readable.from(chunks).pipe(new HeartbeatFilter(options))) output.push(chunk);
  return Buffer.concat(output);
}

test('SSE framing survives every byte split, CRLF/CR/LF and Chinese/tool text', async () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const ping = `event: ping${newline}data: {"type":"ping"}${newline}${newline}`;
    const message = `event: content_block_delta${newline}data: {"text":"中文 ping : ping","tool":"ping"}${newline}${newline}`;
    const usage = `event: message_delta${newline}data: {"usage":{"output_tokens":7}}${newline}${newline}`;
    const done = `data: [DONE]${newline}${newline}`;
    const input = Buffer.from(ping + message + ': keepalive' + newline + newline + usage + ping + done);
    const expected = Buffer.from(message + usage + done);
    for (let split = 0; split <= input.length; split++) {
      assert.deepEqual(await filter([input.subarray(0, split), input.subarray(split)]), expected);
    }
    assert.deepEqual(await filter([...input].map(byte => Buffer.from([byte]))), expected);
  }
});

test('preserves error/id/retry, ping words, JSON with real fields and unfinished data', async () => {
  const keep = 'id: 42\nevent: ping\ndata: {}\n\nretry: 1000\n\n: diagnostic\n\nevent: error\ndata: {"error":"ping failed"}\n\ndata: {"type":"ping","usage":{"input_tokens":1}}\n\ndata: {"text":"last"}';
  assert.equal((await filter([Buffer.from(keep)])).toString(), keep);
  assert.equal((await filter([Buffer.from('data: {"type":"ping"}\n\ndata: [DONE]\n\n')])).toString(), 'data: [DONE]\n\n');
});

test('bounded parser passes oversized frames intact and resumes heartbeat filtering', async () => {
  const keep = 'data: ' + '中文\r\n'.repeat(100) + '\r\n';
  const input = Buffer.from(keep + 'event: ping\r\ndata: {}\r\n\r\ndata: [DONE]\r\n\r\n');
  const chunks = [];
  for (let i = 0; i < input.length; i += 7) chunks.push(input.subarray(i, i + 7));
  assert.deepEqual(await filter(chunks, { maxFrameBytes: 32 }), Buffer.from(keep + 'data: [DONE]\r\n\r\n'));
});

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test('HTTP forwards auth/path/query/body and preserves JSON errors; only SSE changes', async () => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    seen.push({ url: req.url, auth: req.headers.authorization, body: Buffer.concat(body).toString(), encoding: req.headers['accept-encoding'] });
    if (req.url.startsWith('/v1/messages')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' });
      res.end(gzipSync('event: ping\ndata: {"type":"ping"}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'));
    } else {
      res.writeHead(401, { 'content-type': 'application/json', 'x-upstream-test': 'preserved' });
      res.end('{"error":"ping is a word, not a heartbeat"}');
    }
  });
  const target = await listen(upstream);
  const proxy = createProxy({ upstream: target });
  const base = await listen(proxy);
  try {
    const response = await fetch(base + '/v1/messages?q=a%2Fb', { method: 'POST', headers: { authorization: 'Bearer synthetic-only' }, body: '{"stream":true}' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(await response.text(), 'event: message_stop\ndata: {"type":"message_stop"}\n\n');
    assert.deepEqual(seen[0], { url: '/v1/messages?q=a%2Fb', auth: 'Bearer synthetic-only', body: '{"stream":true}', encoding: 'identity' });
    const denied = await fetch(base + '/responses');
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('x-upstream-test'), 'preserved');
    assert.equal(await denied.text(), '{"error":"ping is a word, not a heartbeat"}');
    const blocked = await fetch(base + '/api/v1/admin/accounts');
    assert.equal(blocked.status, 404);
    assert.equal(seen.length, 2);
  } finally { await close(proxy); await close(upstream); }
});

test('Gemini and Antigravity native routes retain the model, action, query and body', async () => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    seen.push({ path: req.url, body: Buffer.concat(body).toString() });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(': ping\n\ndata: {"candidates":[{"text":"unchanged"}]}\n\n');
  });
  const proxy = createProxy({ upstream: await listen(upstream) });
  const base = await listen(proxy);
  try {
    for (const path of [
      '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse',
      '/antigravity/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse',
      '/antigravity/v1/messages', '/antigravity/v1/models', '/antigravity/models'
    ]) {
      const body = '{"contents":[{"parts":[{"text":"synthetic only"}]}]}';
      const response = await fetch(base + path, { method: 'POST', body });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'data: {"candidates":[{"text":"unchanged"}]}\n\n');
      assert.deepEqual(seen.at(-1), { path, body });
    }
    for (const path of ['/antigravity/api/v1/admin/accounts', '/antigravity/v1beta/models/x/admin']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 404);
    }
    assert.equal(seen.length, 5);
  } finally { await close(proxy); await close(upstream); }
});

test('stream emits real data before upstream ends, and cancellation reaches upstream', async () => {
  let cancelled;
  const cancellation = new Promise(resolve => { cancelled = resolve; });
  const upstream = http.createServer((req, res) => {
    res.on('close', cancelled);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': ping\n\nevent: content_block_delta\ndata: {"text":"now"}\n\n');
  });
  const proxy = createProxy({ upstream: await listen(upstream) });
  const base = await listen(proxy);
  try {
    const abort = new AbortController();
    const response = await fetch(base + '/v1/messages', { signal: abort.signal });
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.equal(new TextDecoder().decode(first.value), 'event: content_block_delta\ndata: {"text":"now"}\n\n');
    abort.abort();
    await Promise.race([cancellation, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('upstream was not cancelled')), 2000);
      timer.unref();
    })]);
  } finally { await close(proxy); await close(upstream); }
});
