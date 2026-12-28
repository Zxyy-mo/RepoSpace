# Optional: Worker Relay (Stable Multi-Project Gateway)

## Problem this solves

Every other tunnel mode in this repo (`cloudflare` Quick Tunnel, `external`)
points ChatGPT at a URL that is tied to one running process. If that process
restarts on a new host, behind a new Quick Tunnel, or on a different port,
the URL changes and the ChatGPT connector configuration goes stale.

The Worker relay adds one more tunnel mode, `worker-relay`, that gives you a
**stable public URL per project** (`https://<your-worker>.workers.dev/mcp/<connectorId>`)
that never changes, even though the actual RepoSpace process behind it
can move, restart, or run on a different machine entirely. It also lets one
Cloudflare Worker deployment front **multiple independent projects** at once,
each with its own connector ID, workspace and MCP credentials.

## Public MCP

Select **Public** in Studio to connect [Gemini](https://developers.google.com/connected-apps/mcp/oauth),
[ChatGPT](https://developers.openai.com/plugins/build/auth), [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp),
[Devin](https://docs.devin.ai/work-with-devin/mcp) and desktop clients to the same project.
Each connection uses Streamable HTTP and OAuth authorization code flow with S256
PKCE. Each account needs access to its platform's custom MCP feature.
Local remains the default. Public keeps the runtime on loopback and publishes
only the authenticated project endpoint through your own Worker.

1. [Deploy the Worker](#deploying-the-worker) once. For an existing deployment,
   update the Worker code as well as Studio. Use the deployment command shown
   in Studio with the original account, Worker name, origin, bindings and
   deployment flags. The script preserves existing secrets unless you request
   rotation. Keep the local project state.
2. Confirm the Worker origin and pair the project in Studio. Alternatively, from
   a built checkout, supply `RELAY_ADMIN_TOKEN` through the environment for first
   pairing and run the following command.

   ```bash
   npm run --silent bridge -- start --project-root /absolute/path/to/project \
     --client-preset public --relay-base-url https://repospace-relay.example.workers.dev
   ```

3. Copy the same `publicMcpUrl` into each client's remote MCP settings.
   Leave credentials out of the URL. Choose OAuth and automatic registration
   where available. On **your Worker origin** check the connector, permissions
   and callback before entering `RELAY_ADMIN_PASSWORD`. A dynamically registered
   client's display name is self-reported. Never give the client either Worker
   admin secret.
4. Begin with a read-only sample. Ask each client to read `note.txt`, change
   it locally, then read it again. Revoke one grant in Studio and confirm
   the other client can still read the file. Stopping Bridge disconnects the
   project for everyone. Revoke grants separately to withdraw authorization.

**Working on one checkout.** Leave all clients connected and ask the one
you choose to make a change. The other clients can read the updated file
immediately. They do not share chat history. Direct writes require explicitly
enabling workspace direct edit on Windows (local NTFS), macOS or Linux. Each client
should call `read_file` before editing and use its returned SHA-256 revision.
A stale revision returns `EDIT_CONFLICT`. Read the file again before retrying.

The clients share the project's tool permissions. Use separate connectors
for different permission boundaries. Expanding access can require fresh
authorization. Public rejects tunnel and Bearer overrides.

**Client registration.** Dynamic registration accepts the supported Gemini,
ChatGPT, Claude and Devin cloud callbacks. The Worker fetches metadata only
from the pinned [ChatGPT](https://chatgpt.com/oauth/client.json),
[Claude](https://claude.ai/oauth/mcp-oauth-client-metadata) and
[Devin](https://api.devin.ai/mcp/oauth/client-metadata.json) URLs with redirects
disabled. Each metadata document must match its own ID, name, exact callback
and public-client token exchange (`none`) with PKCE. Devin uses separate
callbacks for metadata and dynamic registration.
It does not implement `private_key_jwt` or fetch arbitrary client URLs.
If metadata verification fails, use dynamic registration where supported.
For a client requiring manual registration, use its exact HTTPS redirect URI.
There is one static client per connector. Replacing it revokes its existing grants.

**Windsurf.** The Studio guide uses the third-party
[mcp-remote](https://github.com/punkpeye/mcp-remote) stdio proxy. To enable
desktop callbacks, deploy with `npx repospace relay deploy --desktop-oauth`
and retain any existing deployment flags on subsequent updates.
This opts the entire Worker into literal loopback IP OAuth redirects. Leave
it off when using only web clients. Copy the Windsurf entry from Studio into
`mcpServers` in the editor's MCP settings. It uses the same HTTPS URL, runs
`mcp-remote@0.19.0` through npx, and sends the authorization response to
`http://127.0.0.1:<port>/oauth/callback`. Review the callback before approving.

**Local regression test.** From a built checkout, run `npm ci --prefix relay`,
`npm ci --prefix relay/console`, `npm --prefix relay run build:console`,
`npm --prefix relay test` and `node scripts/smoke_public.mjs`. The smoke test
uses a disposable loopback Worker and six simulated clients. It checks
read-only defaults, shared edits, stale revisions and revocation. It requires no
cloud account and never follows the provider redirects.

## Other connection modes

Clients using a static MCP Bearer token can select Relay's Bearer mode.
The other tunnel modes (`none`, `external`, `cloudflare`) keep their existing
authentication behavior.

## Architecture

```text
Gemini / ChatGPT / other MCP client
        |
        | HTTPS to a stable https://<worker>.workers.dev/mcp/<connectorId>
        v
Cloudflare Worker (relay/src/worker.ts)
        |
        | routes by connectorId to one Durable Object instance
        v
Durable Object "RelayConnector" (relay/src/connector.ts)
        |
        | holds one authenticated WebSocket from the local runner
        | translates each HTTP request <-> framed WebSocket messages
        v
wss:// (outbound from the runner's side; the Worker never dials in)
        |
        v
Local runner (dist/cli/relayRunner.js, src/relay/runnerClient.ts)
        |
        | plain HTTP, forwards Authorization/Origin/etc. unchanged
        v
RepoSpace runtime (dist/index.js, http://127.0.0.1:<port>/mcp)
        |
        v
Docker sandbox
```

Key property: the Worker cannot dial into your machine (it has no inbound
network path to a computer behind NAT). The local runner always dials *out*
to the Worker over `wss://`, the same direction a browser tab would. The
Worker/Durable Object just holds that connection open and, when ChatGPT calls
`/mcp/<connectorId>`, forwards the request down it and streams the response
back. This is the same fundamental shape as `cloudflared`'s own tunnel, just
implemented directly for this project's specific transport instead of
running a general-purpose tunnel daemon.

## Four separate secrets (Worker-wide vs per-project)

This mode separates **Worker-wide operator credentials** (shared across all projects hosted on the same Cloudflare Worker) from **per-project / per-connector credentials** (generated and isolated per connector). Keep them mentally separate: each has a different scope, blast radius, and rotation path.

| Secret | Scope | Purpose | Where it lives | Blast radius if leaked |
|---|---|---|---|---|
| `RELAY_ADMIN_TOKEN` | **Worker-wide** (shared by all projects on this Worker) | Authorizes admin API calls from Studio or the CLI during first pairing, secret rotation, or authorization changes | Studio reads it from the form, matching saved Worker credentials or environment and keeps it out of runtime and runner state. Ordinary restarts with unchanged or narrower permissions can reuse the pairing. Adding a capability, such as direct edits after Agent handoff, requires the admin token and fresh consent from each client | Full control of every connector on this Worker, including pairing secret rotation |
| `RELAY_ADMIN_PASSWORD` | **Worker-wide** (shared by all projects on this Worker) | Authenticates **human browser prompts**: the OAuth consent screen triggered from Gemini and the Relay admin console sign-in page | Set a distinct value via `wrangler secret put`. Once set, browser flows accept **only** `RELAY_ADMIN_PASSWORD` (not `RELAY_ADMIN_TOKEN`); only legacy deployments without it fall back to `RELAY_ADMIN_TOKEN` | Ability to approve OAuth client grants or log in to the console (unless `RELAY_DISABLE_CONSOLE="true"`) |
| pairing secret | **Per-project (per connector)** | Authorizes one project's local runner to attach its outbound WebSocket to its connector | Generated automatically by the Worker on first pair and stored in that project's private `relay-state.json` | Attacker can attach as "the runner" for that one connector: they receive its MCP requests, **including the `Authorization` header**, and can answer them. Nothing else (see "What a runner is trusted with") |
| OAuth JWT / MCP bearer token | **Per-project (per connector)** | Authorizes MCP calls against one connector's `/mcp/<connectorId>` endpoint | In OAuth mode: short-lived ES256 JWT + refresh grant bound strictly to that `connectorId` and its `authGeneration` inside its Durable Object. In Bearer mode: per-project static token in `bridge-state.json` | Scoped strictly to that single project's connector; approving project A's OAuth screen never grants access to project B |

The pairing secret authenticates the runner's WebSocket connection. Each MCP
request carries its own `Authorization: Bearer <token>` header with either an
OAuth access token or the project's static MCP token.

### What a runner is trusted with

The runner is the far end of the transport, so it necessarily sees every
request for its connector, including the MCP bearer token ChatGPT sends, and
it decides every response. Anyone holding a connector's pairing secret can
therefore read and forge that connector's MCP traffic. Treat the pairing
secret like the MCP token itself.

What it must **not** be able to do is reach beyond its own connector, and in
particular reach the admin console, which is served from the same origin as
`/mcp/<id>`. Three rules enforce that in `relay/src/connector.ts` and
`relay/src/worker.ts`:

- The browser's `Cookie` header is never forwarded to a runner. (The MCP
  `Authorization` header is; the runtime needs it.)
- The console session cookie is scoped to `Path=/admin`, so a browser does not
  send it on `/mcp/*` requests at all.
- Whatever a runner sends back is isolated from the origin: `Set-Cookie`,
  `Clear-Site-Data`, `Content-Security-Policy`, `Strict-Transport-Security`,
  `Service-Worker-Allowed`, `Refresh` and `Content-Disposition` are dropped;
  a content type other than `application/json` or `text/event-stream` (the
  only two the MCP transport produces) is replaced with
  `application/octet-stream` plus `Content-Disposition: attachment`; and every
  proxied response carries `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: sandbox` and `Cache-Control: no-store`. A page
  that somehow rendered would get an opaque origin, with no cookies and no
  same-origin access to `/admin/*`.

Before this was in place, a runner could answer `text/html` from `/mcp/<id>`
and, when the admin's browser opened that URL, run script with the admin
session. If you host the console on a custom domain you can also route
`/mcp/*` and `/admin/*` to different hostnames for a hard origin split; that
is optional and not required by the rules above.

The connector ID is public. Attaching a runner requires the pairing secret.
In Public mode, the Worker checks the access token and active grant, and
the local runtime verifies the project-bound JWT. Legacy Bearer mode uses
the local static token check.

## Deploying the Worker

Open the Cloudflare deployment guide in Studio. On Windows, choose **打开部署终端**
and confirm in the new terminal. You can also copy the command into a terminal
in a trusted directory. The npm package includes the Worker, configuration and
prebuilt console. Wrangler runs in a temporary private directory.

The commands below require a release with `relay deploy`. Published 0.5.1
predates this feature. For a local build use the command shown by Studio
or run `npm run relay:deploy` from the checkout.

```bash
npx repospace relay deploy
npx repospace relay deploy --dry-run                    # validate locally without login or upload
npx repospace relay deploy --proxy http://127.0.0.1:7890
npx repospace relay deploy --custom-domain workspace.dev.example.com
npx repospace relay deploy --disable-console            # keep Studio pairing and OAuth
npx repospace relay deploy --no-secrets                 # update code and console only
npx repospace relay deploy --rotate-secrets             # replace both administrator credentials
```

The default Worker name is `repospace-relay`. The summary masks credentials
unless you pass `--show-secrets` or explicitly confirm the interactive prompt.
For unattended setup, use `--yes --secrets-out <private-path>` with a new file
outside Git. On Windows, source checkouts need `npm run build` first.
The file contains only credentials generated or supplied in this run, written
before upload. Check deployment success before using them. Keep the file
private and never commit it. Use `--rotate-secrets` if you lost the originals.
`--save-studio-env` saves the URL and any newly set admin token for Studio.
It excludes the browser password.

After uploading new credentials, the interactive terminal can also save them
for the confirmed Worker in Studio. Under Quick Connect → Public MCP, select
and confirm the Worker address to view, copy, update or forget its local
credentials. Windows uses current-user DPAPI. On macOS and Linux this is a
private plaintext file (mode 0600). Keep the Studio sign-in link private.
Studio reuses the token for that origin when adding projects. Clients still
need to approve the expanded scope. Only newly supplied credentials are saved.
An older Worker needs a one-time entry from your own backup.

Alternatively, run these manual commands from the repository root:

```bash
cd relay
npm ci
npm ci --prefix console
npx wrangler login
npm run deploy                                # first deploy creates the Worker and prints its URL
npx wrangler secret put RELAY_ADMIN_TOKEN     # Worker-wide Bearer token for Studio / CLI pairing
npx wrangler secret put RELAY_ADMIN_PASSWORD  # distinct Worker-wide password for browser OAuth consent & console
```

On a brand-new Worker, run `npm run deploy` once before `wrangler secret put` so
the Worker exists before secrets are attached (`npm run relay:deploy` handles
this order automatically). `npm run deploy` prints your Worker's stable URL,
normally `https://repospace-relay.<your-subdomain>.workers.dev`. That
`*.workers.dev` URL stays fixed forever (until you delete the Worker); a custom
domain is optional.

For a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
choose **2** in the deployment terminal or pass `--custom-domain workspace.dev.example.com`.
Use an unused hostname in an active Cloudflare zone. For a source checkout,
run `npm run build` first. Press Enter at the address menu to keep the default
`workers.dev` address and skip custom domain checks.

The custom domain option uses Wrangler credentials in memory. It looks up
the supplied name and its parent zones by exact name, then checks only
that hostname for Worker bindings and DNS records. The account needs access
to read the zone and manage Workers. If DNS read access is unavailable, the
terminal warns you and leaves conflict checks to Cloudflare. Review the account
suffix, zone, hostname and Worker before confirming. Cloudflare provisions DNS
and a certificate, which may expose the hostname in public certificate logs.
The script requests a single binding without DNS or Worker override flags.
It reuses an active binding to the same Worker. It keeps `workers.dev` enabled.

The script checks the HTTPS deployment marker for up to 90 seconds before
offering to save the origin and newly configured credentials. You can retry,
enter another hostname, use the verified fallback when available, or cancel.
Retries after publication reuse the same deployment. Cancelling or switching
addresses leaves any deployed Worker and pending domain bindings in place.
With `--yes`, a binding or verification error stops setup before updating secrets.

Confirm the HTTPS origin in Studio, pair it, and authorize the new endpoint in
your clients. Studio keeps saved credentials separate for each origin. If you
already bound a domain manually, use its HTTPS URL directly in Studio.
`--public-origin` pins an existing origin without changing DNS and cannot
be combined with `--custom-domain`.

Optional hardening in `relay/wrangler.toml` under `[vars]` (or via `--public-origin` / `--disable-console` on `npm run relay:deploy`):
- `RELAY_PUBLIC_ORIGIN = "https://repospace-relay.<your-subdomain>.workers.dev"` — pins the canonical public origin for OAuth metadata and admin checks.
- `RELAY_DISABLE_CONSOLE = "true"` — disables the browser admin console UI and cookie login while keeping the Bearer `/admin/*` API (used by Studio/CLI) and OAuth consent flow working.

Run the relay's own test suite (executes against a real local `workerd`
instance via `@cloudflare/vitest-plugin`, not a mock):

```bash
npm test    # inside relay/
```

See `relay/README.md` for the Worker package's own quick reference.

## Using it from `secure_bridge.mjs`

```bash
# Supply RELAY_ADMIN_TOKEN through your shell or secret manager before first pairing.

npm run --silent bridge -- start \
  --project-root /absolute/path/to/project \
  --tunnel worker-relay \
  --relay-base-url https://repospace-relay.example.workers.dev \
  --relay-auth-mode oauth
```

The default project state directory is `~/.local/state/repospace/projects/<workspace-hash>/`.
Set `REPOSPACE_STATE_DIR` to override the base directory before `projects/`.

This single command:

1. Provisions a connector on first run (`POST /admin/connectors/:id`), or
   reuses the one already recorded in `~/.local/state/repospace/projects/<workspace-hash>/relay-state.json`
   on subsequent runs. This is the "bind an id to this project directory"
   behavior: re-running `start` in the same project keeps the same public
   URL without you doing anything.
2. Writes `relay.*` fields (connector id, relay base URL, pairing secret env
   var name) into the same `runtime.config.json` the MCP runtime itself
   reads.
3. Starts the MCP runtime, exactly like every other tunnel mode.
4. Spawns `dist/cli/relayRunner.js` (like it spawns `cloudflared` for
   `--tunnel cloudflare`), which connects out to the Worker and starts
   forwarding.
5. Prints `publicMcpUrl` as `https://.../mcp/<connectorId>`. In OAuth mode,
   enter the URL in the client and approve access on the Worker consent page
   with `RELAY_ADMIN_PASSWORD`. In Bearer mode, use the URL and the project's
   `token`. Output masks tokens by default. Use `--show-token` only for a
   static Bearer client in a private terminal.

Useful flags:

```text
--relay-auth-mode oauth|bearer    Gemini DevMode defaults to OAuth, a fresh generic CLI project to Bearer
--relay-connector-id <id>          choose a specific id instead of a random one
--relay-admin-token-env <NAME>     default RELAY_ADMIN_TOKEN
--relay-pairing-secret-env <NAME>  default SECURE_MCP_RELAY_PAIRING_SECRET
--relay-local-mcp-url <url>        only if the runner runs on a different host than the runtime
--relay-label <text>               human label stored with the connector, shown by status
```

`status`, `stop`, and `rotate` all work the same way they do for other tunnel
modes:

```bash
npm run --silent bridge -- status --project-root /absolute/path/to/project
npm run --silent bridge -- stop   --project-root /absolute/path/to/project
npm run --silent bridge -- rotate --project-root /absolute/path/to/project
```

`rotate` for `worker-relay` rotates **both** the MCP bearer token and the
pairing secret, calling the Worker's rotate endpoint so the old pairing
secret stops working immediately. The public URL (connector id) does not
change on rotate.

Running the runner on a different machine than the runtime is possible but
not the default: point `--relay-local-mcp-url` at a network address that can
reach the runtime (for example a LAN/VPN address), and run
`node dist/cli/relayRunner.js --config <runtime.config.json>` there by hand
instead of relying on `secure_bridge.mjs start` to spawn it locally.

## Wire protocol (for maintainers)

`src/relay/protocol.ts` and `relay/src/protocol.ts` are byte-for-byte
identical (enforced by `test/relayProtocolSync.test.ts`) because the Worker
package and the Node package do not share a build. They define the JSON
frames sent over the single WebSocket between the Durable Object and the
runner:

```text
runner -> relay:  hello, response-head, response-chunk, response-end, response-error
relay -> runner:  hello-ack, request-start, cancel
plain text:       "repospace:ping" from the runner, answered
                  "repospace:pong" by the runtime itself (see Keepalive)
```

Design choices, and why:

- **JSON text frames with base64 bodies**, not a custom binary framing.
  MCP payloads are JSON-RPC/SSE text already; the base64 overhead buys a
  format you can log and debug by eye. Large bodies are split into
  `MAX_CHUNK_BYTES` (256 KiB) pieces so one big frame cannot head-of-line
  block another in-flight request sharing the same WebSocket (for example a
  long-lived `GET` listen stream next to a `POST` tool call).
- **The runner always targets its own configured `localMcpUrl`**, ignoring
  the `path` field of the request frame beyond forwarding the query string.
  RepoSpace only ever serves one fixed path (`/mcp`); there is nothing
  for the runner to route between.
- **Hop-by-hop headers are stripped** on both hops (`Host`, `Connection`,
  `Content-Length`, `Transfer-Encoding`, `Upgrade`, `TE`, `Trailer`,
  `Proxy-Authenticate`, `Proxy-Authorization`); everything else, notably
  `Authorization` and `Origin`, passes through unchanged so the runtime's
  existing bearer-token and Origin checks keep working exactly as they do
  for every other tunnel mode.
- **Keepalive is a plain text frame answered by the runtime.** The relay
  object hibernates, so it never pings the runner. The runner sends
  `repospace:ping` every `relay.heartbeatIntervalMs` (default 25s) and
  the runtime replies `repospace:pong` through
  `setWebSocketAutoResponse`, without waking the object. The runner counts
  *any* inbound frame as life and reconnects if none arrives within
  `relay.heartbeatTimeoutMs` (default 75s), which catches a connection that
  died silently behind a NAT or firewall. The interval must be smaller than
  the timeout; the config is rejected otherwise. A pong only proves the
  connection to the edge is alive, not that the relay object is healthy.

## Design decisions and trade-offs

**Hibernation WebSocket API.** The runner socket is accepted with
`ctx.acceptWebSocket()`, and message/close/error arrive as class methods. When
nothing is in flight the object holds no timer, so the runtime may evict it
(about 10s idle) while the socket stays open at the edge; the next frame or
request rebuilds it. That is why state is split three ways: storage holds the
secret hash, timestamps and `activeAttachId`; each socket's attachment holds
`{ attachId, runner }`; only requests being proxied right now live in memory
(`pending`). The active socket is found with
`ctx.getWebSockets(activeAttachId)`, so `runnerAttached` and the runner
identity shown in the console are derived from the live socket rather than
cached in a field.

Two things stop an in-flight request from being cut off or leaked:

- While any request is in flight the object runs an interval (a scheduled
  timer is a documented hibernation blocker), so it is never evicted
  mid-stream.
- On each tick it writes an SSE comment (`: keepalive`) into every open
  `text/event-stream` response. An idle event stream is otherwise never
  written to, so a client that disconnected would be invisible. A failed
  write, or `request.signal` (compatibility flag `enable_request_signal`),
  ends the request: it is dropped, its response stream is **closed** (to the
  runtime a body that never ends is still a request in flight, which would
  keep the object resident forever) and `cancel` is sent to the runner so the
  local request is aborted too. Detection takes roughly two to three
  heartbeat intervals (15s by default): on local `workerd` the abort surfaced
  after a failed write, not at the instant of disconnect, and did not fire
  at all for a client that left before the response headers (the 30s head
  timeout covers that case). The comment is only written between events, so
  it can never land inside a half-sent one.

**Cost.** Duration is billed per second the object is awake, at 128 MB
(0.128 GB) whatever it really uses. The free plan allows 13,000 GB-s per day,
about 101,000 awake-seconds across every Durable Object on the account (the
registry included). What keeps a connector awake is a request in flight, not a
runner being attached: an attached but idle connector is evicted and costs
nothing (Cloudflare states that an object idle and eligible for hibernation is
not billed, even before it is actually evicted). Rough numbers: 500 MCP calls a day at about 3s each is ~1,500
awake-seconds, ~190 GB-s (under 2% of the allowance); an MCP client that holds
a standalone SSE stream open for an hour costs ~460 GB-s. The earlier design
kept the object awake around the clock while a runner was attached, ~11,000
GB-s a day per connector, so the free plan covered one connector at most.
Requests are billed too (100,000 a day free): each proxied call is one request
plus the runner's response frames at Cloudflare's 20:1 message ratio, and the
keepalive is answered by the runtime. These are estimates from Cloudflare's
published pricing, not measurements of a deployed Worker.

Two optional Worker variables tune timing: `RELAY_HEAD_TIMEOUT_MS` (how long a
request waits for the runner's response headers, default 30000) and
`RELAY_STREAM_HEARTBEAT_MS` (the in-flight tick above, default 15000). The
test suite sets short values.

What the tests cover: `relay/test/hibernation.test.ts` uses
`evictDurableObject()` to tear the object down the way hibernation does, then
checks that the runner is still attached and identified, that proxying and
rotate still work, and that a replaced connection's late close leaves the
replacement alone. The production edge's actual eviction timing and billing
are Cloudflare's; only a local `workerd` was exercised.

**One active runner per connector.** Attaching replaces any previous runner
connection for that connector (closed with code `4000`). This favors
resilience (a reconnecting runner after a network blip does not get stuck
behind a half-dead old socket) over strict exclusivity.

**The connector index is a cache, not a source of truth.** Listing connectors
needs something that knows every id, which the per-connector objects cannot
be (ids are one-way `idFromName` hashes). The registry object described under
"Admin console" holds that index; the pairing-secret hash in each connector's
own storage stays the only thing that authorizes a runner.

**Admin token checked in the Worker, pairing secret checked in the Durable
Object.** The admin token gates who may call `/admin/connectors/*` at all
(checked before a Durable Object is even reached); the pairing secret gates
who may attach as a specific connector's runner (checked inside that
connector's own Durable Object, since only it knows its own secret's hash).

## Known limitations

- CORS preflight (`OPTIONS`) on `/mcp/:id` is proxied through the runner like
  any other method, so it also returns `503` while no runner is attached.
  This matches "the whole endpoint is down until a runner connects," which
  is the intended behavior, but means preflight cannot be answered by the
  Worker alone.
- Revoking or rotating a connector while a runner is attached force-closes
  that WebSocket; the runner will log the disconnect and keep retrying with
  its old (now-invalid) pairing secret until you restart it with the new one
  (`secure_bridge.mjs rotate` already does this for you).
- The relay does not re-implement Origin allow-listing or rate limiting; it
  deliberately defers all MCP-level policy to the existing local runtime so
  there is exactly one place that enforces it.
- `runnerAttached` means the socket is open from the edge's point of view. A
  runner that vanished without closing (a laptop that went to sleep) can look
  attached until its watchdog reconnects, or until a request times out (30s,
  then `502` and a `cancel`).
- An MCP client that keeps a standalone `GET` stream open keeps the object
  awake for as long as it does; that time is what you pay for.
- There is no backpressure from the client to the runner and no cap on
  concurrent requests: a fast runner, or a flood of unauthenticated requests
  (the `/mcp/*` route has no credential check of its own; the local runtime
  performs it), is buffered in the object's memory.

## Troubleshooting

`curl https://<worker>/healthz` should return `ok` with no auth.

`GET /admin/connectors/<id>` (with the admin token) reports `provisioned`,
`runnerAttached`, and the last attach time; use it to check whether the
Worker thinks a runner is currently connected.

A `503` from `/mcp/<id>` means the Worker/Durable Object is fine but no
runner is attached; check `~/.local/state/repospace/projects/<workspace-hash>/relay-runner.err.log`
under the configured state root (`REPOSPACE_STATE_DIR` if set).

A `502` from `/mcp/<id>` means a runner was attached but reported an error
for that specific request (for example, the local MCP runtime was not
reachable at `relay.localMcpUrl`); the error message is included in the
JSON body.

## Admin console

The deployed Worker also serves a small React admin console at its root URL
(`https://<worker>/`) covering every admin operation described above:
listing all connectors with live attach status, creating a connector
(revealing its pairing secret once), rotating a secret, revoking a
connector, and copying a connector's full `/mcp/<id>` URL for pasting into
ChatGPT. It is an additive UI over the same `/admin/*` JSON API; nothing
about `scripts/secure_bridge.mjs` or the API itself changes because the
console exists.

### Single-user login

The console has one account for the project owner. Console sign-in and OAuth
consent use `RELAY_ADMIN_PASSWORD`, or `RELAY_ADMIN_TOKEN` on deployments
where the password is unset. Signing in exchanges the password for a session.

```text
POST /admin/session   { "password": "<RELAY_ADMIN_PASSWORD>" }
  -> 200 + Set-Cookie: relay_session=<opaque token>; Path=/admin; HttpOnly; SameSite=Strict[; Secure]
DELETE /admin/session
  -> 200 + a cookie that immediately clears the session, both client- and server-side
```

`/admin/*` now accepts *either* credential, checked in this order:

1. `Authorization: Bearer <RELAY_ADMIN_TOKEN>` - unchanged, what
   `scripts/secure_bridge.mjs` and any other script use.
2. `Cookie: relay_session=<token>` - set by the login endpoint above, used by
   the browser console.

Sessions are server-side and revocable (stored, as a SHA-256 hash rather
than the raw token, in the same registry Durable Object described below),
last 12 hours, and are invalidated immediately on logout. They are a
separate credential from the pairing secret and from the MCP bearer token;
compromising one does not compromise the others.

Five wrong passwords lock the global console login for five minutes. The
failure count resets when the lock expires or when login succeeds.

OAuth consent keeps a per-client lock and also counts incorrect approval
passwords across the entire relay. Ten failures within five minutes pause
approval until that window ends. Further attempts leave the expiry unchanged.
A successful console sign-in clears the shared approval budget. Denying an
OAuth request and signing in to the console remain available during the OAuth
approval lockout.

The registry also enforces per-minute request limits. Limited endpoints respond
with `429` and a `Retry-After` header. The counters survive Worker restarts.

| Action | Per IP | Per connector | Global |
| --- | ---: | ---: | ---: |
| Scripted admin Bearer authentication | 120 | | 600 |
| Console login | 12 | | 60 |
| Console session authentication and logout | 120 | | 600 |
| OAuth consent submission | 20 | 60 | 300 |
| OAuth dynamic client registration | 20 | 60 | 300 |
| OAuth authorization initiation | 30 | 100 | 600 |

Each connector can retain 100 dynamically registered clients and 100 pending
authorization requests, with at most 10 pending requests per client. Pending
requests expire after 10 minutes. At capacity, registration evicts the oldest
eligible client. Active grants, pending consent, and unexpired authorization
codes protect a client from eviction.

### Why a cookie is safe here without a separate CSRF token

The console is only ever fetched same-origin (it is served by the same
Worker whose API it calls), and `/admin/*` sends no CORS headers - so even
if a third-party page could somehow induce a request, it could not read the
response, and `SameSite=Strict` means the browser will not even attach the
session cookie to a request that originated from another site in the first
place. This is why the console's `fetch()` calls are all explicit about
`credentials: "same-origin"` rather than relying on a default, and why no
additional CSRF token scheme was added.

Two caveats. `SameSite` is a *site* boundary, not an origin one: because
`workers.dev` is on the public suffix list, two Workers under the same
account subdomain (`a.<you>.workers.dev`, `b.<you>.workers.dev`) are the same
site, so only deploy Workers you trust next to this one, or use a custom
domain. And the cookie's `Path=/admin` scope is what keeps it away from the
runner-served `/mcp/*` routes.

### The connector index (registry Durable Object)

Listing "every connector that exists" is something no single per-connector
`RelayConnector` instance can answer about itself. `src/registry.ts` adds
one more Durable Object class, `ConnectorRegistry`, always addressed as a
single global singleton (`idFromName("registry")`). It holds two unrelated
things that are both inherently global rather than per-connector:

- A small index table (connector id, label, createdAt, rotatedAt) used only
  to answer `GET /admin/connectors`.
- The console's login sessions, login lockout, and shared OAuth approval budget.

This index is a **best-effort cache, not a source of truth**: the pairing
secret hash that actually authorizes a runner attach lives only in each
connector's own Durable Object storage, exactly as before this console
existed. `RelayConnector`'s provision/rotate/revoke handlers write to this
index after their own state change succeeds, wrapped so a registry write
failure never fails the primary operation. `GET /admin/connectors` fans out
to each indexed connector's own `GET /admin/connectors/:id` (the same
status endpoint described above) to get live `runnerAttached`/`lastAttachAt`
data, and self-heals by dropping (and asking the registry to forget) any
indexed id whose own Durable Object reports itself unprovisioned - so a
missed registry write can only ever produce a temporarily stale list entry,
never a wrong permission decision.

### Building and deploying the console

The console is a separate Vite/React project at `relay/console/`, built to
static files and served by this same Worker via Cloudflare's Static Assets
feature (`[assets]` in `wrangler.toml`, bound as `env.ASSETS`). `npm run
deploy` and `npm run dev` in `relay/` both build the console first
automatically; see `relay/README.md` for the by-hand commands and local
frontend development with hot reload against a running `wrangler dev`.

### Direct editing and deferred OAuth authorization

For a project in `workspace-direct-edit`, the local runtime requests
`HEAD /mcp/<connectorId>` with the initiating access token just before
publishing selected command outputs. The OAuth Connector checks the token,
active grant and scope in its own storage, then replies with a 204 and
`X-RepoSpace-Grant-Active: 1`. This check has no dependence on the runner
being attached and uses no administrator credential. If the check fails,
the local task reports that the outputs could not be saved.

Use a Worker version with this grant check when enabling Docker output
writeback for OAuth clients. File edits and read-only Docker validation use
their existing MCP request authentication.
