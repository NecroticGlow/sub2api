import http from 'node:http';
import { Transform, pipeline } from 'node:stream';
import * as zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const HEARTBEATS = new Set(['ping', 'heartbeat', 'keepalive', 'keep-alive']);
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate',
  'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

export function isHeartbeat(frame) {
  let event = '';
  const data = [];
  const comments = [];
  let other = false;
  for (const line of frame.replace(/^\xef\xbb\xbf/, '').split(/\r\n|\r|\n/)) {
    if (!line) continue;
    if (line.startsWith(':')) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else other = true; // Preserve id/retry and unknown protocol fields.
  }
  if (other) return false;
  if (HEARTBEATS.has(event.toLowerCase())) return true;
  if (!event && data.length) {
    try {
      const value = JSON.parse(data.join('\n'));
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === 1 && HEARTBEATS.has(value.type);
    } catch { return false; }
  }
  return !event && !data.length && comments.every(value =>
    /^(ping|heartbeat|keep-?alive)(?:\b|$)/i.test(value));
}

// Parse SSE boundaries, never HTTP chunk boundaries. latin1 keeps bytes exact,
// including UTF-8 characters split across chunks. Oversized frames pass through
// after the cap instead of retaining an unbounded model/tool delta in memory.
export class HeartbeatFilter extends Transform {
  constructor({ maxFrameBytes = 256 * 1024 } = {}) {
    super();
    this.buffer = '';
    this.cursor = 0;
    this.lineStart = 0;
    this.continuingLine = false;
    this.passthrough = false;
    this.maxFrameBytes = maxFrameBytes;
  }
  _transform(chunk, encoding, done) {
    this.buffer += chunk.toString('latin1');
    while (this.cursor < this.buffer.length) {
      const char = this.buffer.charCodeAt(this.cursor);
      if (char !== 10 && char !== 13) { this.cursor++; continue; }
      if (char === 13 && this.cursor + 1 === this.buffer.length) break;
      const end = this.cursor + (char === 13 && this.buffer.charCodeAt(this.cursor + 1) === 10 ? 2 : 1);
      const empty = this.cursor === this.lineStart && !this.continuingLine;
      this.continuingLine = false;
      this.cursor = end;
      this.lineStart = end;
      if (empty) {
        const frame = this.buffer.slice(0, end);
        if (this.passthrough || !isHeartbeat(frame)) this.push(Buffer.from(frame, 'latin1'));
        this.buffer = this.buffer.slice(end);
        this.cursor = this.lineStart = 0;
        this.passthrough = false;
      }
    }
    if (this.buffer.length > this.maxFrameBytes) {
      // Retain an undecided trailing CR so split CRLF is not counted twice.
      const keep = this.buffer.endsWith('\r') ? 1 : 0;
      const end = this.buffer.length - keep;
      this.push(Buffer.from(this.buffer.slice(0, end), 'latin1'));
      this.continuingLine = this.continuingLine || end > this.lineStart;
      this.buffer = this.buffer.slice(end);
      this.cursor = this.lineStart = 0;
      this.passthrough = true;
    }
    done();
  }
  _flush(done) {
    if (this.buffer && (this.passthrough || !isHeartbeat(this.buffer))) {
      this.push(Buffer.from(this.buffer, 'latin1'));
    }
    done();
  }
}

function cleanHeaders(headers) {
  const blocked = new Set(HOP_HEADERS);
  for (const name of String(headers.connection || '').split(',')) blocked.add(name.trim().toLowerCase());
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !blocked.has(name.toLowerCase())));
}

function errorResponse(res, status, code) {
  if (res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: { type: code, message: code } }));
}

function gatewayPath(path) {
  return /^\/(?:v1\/(?:messages(?:\/count_tokens)?|chat\/completions|responses(?:\/compact)?|models(?:\/[^/?]+)?)|responses(?:\/compact)?|models(?:\/[^/?]+)?)(?:\?|$)/.test(path)
    || /^\/v1beta(?:1)?\/models(?:\/[^/?]+)?(?:\?|$)/.test(path)
    || /^\/antigravity\/(?:v1\/(?:messages(?:\/count_tokens)?|models)|models|v1beta\/models(?:\/[^/?]+)?)(?:\?|$)/.test(path);
}

export function createProxy({ upstream = 'http://127.0.0.1:8080' } = {}) {
  const target = new URL(upstream);
  if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) {
    throw new Error('upstream must be a loopback HTTP origin');
  }
  const server = http.createServer((req, res) => {
    if (req.url === '/healthz' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok","service":"agy-sse-proxy"}');
      return;
    }
    if (!gatewayPath(req.url) || !['GET', 'POST', 'OPTIONS', 'HEAD'].includes(req.method)) {
      errorResponse(res, 404, 'gateway_route_not_found');
      return;
    }
    const headers = cleanHeaders(req.headers);
    headers['accept-encoding'] = 'identity';
    const upstreamReq = http.request({
      hostname: target.hostname, port: target.port || 80,
      method: req.method, path: req.url, headers,
    }, upstreamRes => {
      const responseHeaders = cleanHeaders(upstreamRes.headers);
      const sse = String(responseHeaders['content-type'] || '').split(';')[0].trim().toLowerCase() === 'text/event-stream';
      const streams = [upstreamRes];
      if (sse) {
        const coding = String(responseHeaders['content-encoding'] || 'identity').toLowerCase().trim();
        const decoders = {
          gzip: zlib.createGunzip, deflate: zlib.createInflate,
          br: zlib.createBrotliDecompress, zstd: zlib.createZstdDecompress,
        };
        if (coding !== 'identity') {
          if (!decoders[coding]) { upstreamRes.destroy(); errorResponse(res, 502, 'unsupported_sse_encoding'); return; }
          streams.push(decoders[coding]());
        }
        streams.push(new HeartbeatFilter());
        for (const name of ['content-length', 'content-encoding', 'etag', 'content-md5', 'digest']) delete responseHeaders[name];
        responseHeaders['cache-control'] = 'no-cache, no-transform';
        responseHeaders['x-accel-buffering'] = 'no';
      }
      res.writeHead(upstreamRes.statusCode, responseHeaders);
      res.flushHeaders();
      pipeline(...streams, res, () => {});
    });
    // No retries: a failed or cancelled generation must never be replayed.
    upstreamReq.setTimeout(30 * 60 * 1000, () => upstreamReq.destroy(new Error('upstream_idle_timeout')));
    upstreamReq.on('error', () => errorResponse(res, 502, 'upstream_connection_failed'));
    req.on('aborted', () => upstreamReq.destroy());
    res.on('close', () => { if (!res.writableEnded) upstreamReq.destroy(); });
    req.pipe(upstreamReq);
  });
  server.on('upgrade', (req, socket) => {
    socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.requestTimeout = 10 * 60 * 1000;
  server.headersTimeout = 60 * 1000;
  server.keepAliveTimeout = 65 * 1000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createProxy().listen(Number(process.env.PORT || 18089), '127.0.0.1', () => {
    console.log('agy-sse-proxy listening on loopback');
  });
}
