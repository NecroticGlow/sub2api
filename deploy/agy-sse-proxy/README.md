# Antigravity SSE compatibility entry

API base: `https://wanwuplus.com/agy` (or `/agy/v1` when the client expects a v1 base).
Existing keys and billing continue through the same Sub2API instance. The original
root entry is unchanged. This is an HTTP/SSE adapter, not a WebSocket adapter.

Antigravity client CC Switch imports use this public entry for every model.
Routing depends on the selected client, not on Gemini model names. Antigravity groups
keep their platform prefix (`/agy/antigravity`); the proxy forwards its native
`/antigravity/v1beta/models/...` and Messages routes without stripping that prefix.
Deploy the matching proxy code along with the import change; older proxy versions
reject those prefixed routes. Admin and application API routes remain blocked.

The dependency-free Node 24 proxy listens only on `127.0.0.1:18089`, forwarding
gateway routes to `127.0.0.1:8080`. It removes complete ping/heartbeat/keepalive SSE
events and heartbeat comments. Other frames retain their original bytes, including
tool deltas, errors, usage, IDs, retry directives and terminal markers. It does not
retry model requests, collect credentials/bodies or write a usage ledger. Upstream
cancellation and backpressure are propagated. Non-SSE responses retain status/body.

Oversized individual frames pass through unchanged after a 256 KiB buffer limit;
large business/tool data does not accumulate without bound. Upstream SSE compression
is decoded if needed; request bodies are streamed without buffering or rewriting.

Run `node --test proxy.test.mjs` against synthetic local HTTP servers only. No model
keys, production database or paid requests are needed. Production runs with the
cached `node:24-alpine` image, host networking, user 1000, read-only code/root,
128 MiB memory, 0.5 CPU, 64 PIDs and all Linux capabilities dropped. `nginx.conf`
belongs in the site's existing `extension/wanwuplus.com/` include directory.

Before enabling the route, save the existing nginx configuration, runtime image ID
and addon deployment files. Validate nginx syntax before a graceful reload. To
roll back, move only this addon include out of the include directory, validate and
reload nginx, then stop the addon container. Main Sub2API and its database do not
need restarting or restoring.

Removing heartbeats cannot bypass Cloudflare upload limits or idle timeouts. A
DNS-only HTTPS hostname may still be needed for long intervals without real data.
