# WaveSync Security Audit

- **Repository:** `DharshanS-code/WaveSync`
- **Base / release branch:** `origin/main` at `250c65d` → `release/v1.6.0`
- **Audit date:** 2026-12-27
- **Scope:** frontend (`src/`, `index.html`, `official/`, `config/`), service worker (`sw.js`), shared protocol (`shared/`), dev signaling server (`backend/dev-server.js`), production signaling Worker / Durable Object (`backend/worker.js`, `backend/room-state.js`, regenerated `backend/dashboard-worker.js`), build/lint scripts, tests, and dependency lockfile.
- **Out of scope / not performed:** production deployment or mutation, DNS/Cloudflare configuration changes, secret rotation, external penetration testing, and live production verification.

## Summary

| ID | Severity | Confidence | Finding | Status |
| --- | --- | --- | --- | --- |
| S-01 | High | High | Malformed `Host` header crashes dev signaling server; `/api/health` accepts any method | Fixed |
| S-02 | Medium | High | Production Worker / Durable Object accepts invalid methods, upgrades, and room codes; missing `cache-control: no-store` | Fixed |
| S-03 | Medium | High | Registration accepts unbounded `id` / `token` strings | Fixed |
| S-04 | Medium | High | Transfer metadata accepted malformed `sha256` digests | Fixed |
| S-05 | Medium | High | Full-file transfers did not attach a SHA-256 digest, leaving receiver verification unused | Fixed |
| S-06 | Low | High | Expired-room sweep did not emit roster updates on state changes | Fixed |
| S-07 | Low | High | Dev server lacked WebSocket `Origin` validation | Fixed (dev server only) |
| S-08 | Low | High | Peer teardown leaked channel handlers/timers and retained queued ICE state | Fixed |
| U-01 | Medium | High | Production Worker intentionally has no same-host `Origin` allowlist for cross-origin official frontend | Accepted / documented |
| U-02 | Medium | High | Security response headers / CSP / HSTS on the deployed static host and Worker are not verified | Environment-dependent |
| U-03 | Low | Medium | Edge-level HTTP rate limiting / abuse controls for `/api/health` and `/api/room` are not configured in-repo | Residual |
| U-04 | Medium | High | No live multi-device, NAT/TURN, Cloudflare Durable Object, or production browser verification | Environment-dependent |

No secrets were found in the proposed release diff (private-key, cloud-key, GitHub token, Slack token, and JWT-pattern scan). `npm audit` and `npm audit --omit=dev` reported 0 vulnerabilities.

## Fixed Findings

### S-01 — Malformed `Host` header crashes dev signaling server

- **Severity / confidence:** High / High
- **Location:** `backend/dev-server.js` (`json`, `originAllowed`, `createDevServer` HTTP handler and upgrade handler).
- **Scenario / impact:** A request with a malformed `Host` header (for example `Host: [`) makes `new URL(request.url, \`http://${host}\`)` throw synchronously inside the HTTP or upgrade listener. In Node this is an uncaught exception that terminates the dev signaling process, denying service to all rooms. The health endpoint also returned JSON for `POST` and other methods.
- **Minimal fix:** Wrap URL construction in `try/catch` and return `400` with `cache-control: no-store` in both HTTP and upgrade paths. Restrict `/api/health` to `GET` with `405` + `Allow: GET` otherwise. All JSON/error responses set `cache-control: no-store`.
- **Regression test:** `tests/backend.test.js` — `dev server rejects malformed Host headers and non-GET health requests without crashing`.

### S-02 — Production Worker / Durable Object request validation and cache headers

- **Severity / confidence:** Medium / High
- **Location:** `backend/worker.js` (`fetch`, `json`) and `RoomDO.fetch`; mirrored in regenerated `backend/dashboard-worker.js`.
- **Scenario / impact:** `/api/room` requests with non-`GET` methods, non-WebSocket upgrades, or invalid room codes were forwarded to the Durable Object; the DO error responses lacked method/upgrade validation and `no-store` caching directives on rejection paths. Invalid traffic could reach room state creation and error responses could be cached by intermediaries.
- **Minimal fix:** Enforce `GET` (`405` + `Allow`), `Upgrade: websocket` (`426`), room-code format (`400`), and explicit `503` when the `ROOMS` binding is absent. Validate the same conditions inside `RoomDO.fetch` before creating/accepting a socket. Set `cache-control: no-store` on all JSON and error responses. Regenerate `backend/dashboard-worker.js`; production cross-origin behavior is unchanged.
- **Regression tests:** `tests/backend.test.js` — `worker enforces methods, upgrades, and cache headers without cross-origin regression`; `room durable object rejects invalid code, method, and upgrade before accepting a socket`.

### S-03 — Unbounded registration credentials

- **Severity / confidence:** Medium / High
- **Location:** `backend/room-state.js` (`validRegistration`).
- **Scenario / impact:** A client could send arbitrarily large `id` or `token` values in a registration frame, bounded only by the 64 KiB signal frame cap, increasing memory retained per connection and complicating identity comparisons.
- **Minimal fix:** Reject `id` values longer than 256 characters and `token` values longer than 2048 characters; retain exact-key validation and type checks.
- **Regression test:** `tests/room-state.test.js` — `resume credentials are length bounded before participant lookup`.

### S-04 — Malformed transfer digest metadata accepted

- **Severity / confidence:** Medium / High
- **Location:** `src/transfer.js` (`validDigest`, `validTransferMeta`).
- **Scenario / impact:** Transfer metadata accepted any `sha256` value without validation, allowing malformed or oversized digest fields to enter transfer/receiver state.
- **Minimal fix:** Validate optional `sha256` values as 64-character hex or 43-character base64 plus `=` padding; reject other shapes and non-string values on both send and receive.
- **Regression test:** `tests/transfer.test.js` — `file metadata validates SHA-256 digests on send and receive`.

### S-05 — Full-file integrity digest not attached to transfers

- **Severity / confidence:** Medium / High
- **Location:** `src/app.js` (`sha256Hex`, `sendCurrentFile`, `loadTrack`, `prefetchNext`, `dc-open` handler); receiver verification in `src/transfer.js` (`_verifyDigest`, EOF handling).
- **Scenario / impact:** The transfer layer could verify a `sha256` field, but the application never computed or sent one. Corruption of a reassembled file could therefore go undetected before decode/playback.
- **Minimal fix:** Compute SHA-256 via `crypto.subtle` (cached per file object with a `WeakMap`) for active and queued/prefetched transfers, attach `sha256` only to a transfer-metadata copy, keep signaling/control `fileMeta` at its existing key shape, and re-check session/buffer identity after async hashing. Return `null` when Web Crypto is unavailable so sending still works without a digest.
- **Regression tests:** `tests/app.test.js` — `sha256Hex computes SHA-256 and caches it per file object`; `sendCurrentFile attaches digest without mutating control metadata or sending for stale sessions`; `loadTrack attaches digest to outgoing transfer metadata without mutating control metadata`. `tests/transfer.test.js` — `full-file transfer verifies an attached SHA-256 digest`.

### S-06 — Expired-room sweep did not broadcast roster changes

- **Severity / confidence:** Low / High
- **Location:** `backend/room-state.js` (`sweep`).
- **Scenario / impact:** Removing expired guests (or expiring a host) could leave connected clients with stale roster state until another event occurred; the expiration path could also skip roster effects when no direct effects were produced.
- **Minimal fix:** Track a `changed` flag for host/guest expiry and append `rosterEffects()` whenever state changed or direct effects were emitted. Ensure a host is marked ended only once.
- **Regression test:** `tests/room-state.test.js` — `expired sweep emits roster updates and expires hosts once`.

### S-07 — Dev server WebSocket `Origin` validation

- **Severity / confidence:** Low / High
- **Location:** `backend/dev-server.js` (`originAllowed`, upgrade handler).
- **Scenario / impact:** The local dev signaling server accepted WebSocket upgrades from any browser origin, enabling cross-site WebSocket connections to a developer's loopback server from a malicious page. This is a local-development concern; the production Worker intentionally serves a cross-origin public frontend.
- **Minimal fix:** When an `Origin` header is present on upgrades, require an `http:`/`https:` origin whose hostname matches the request host or is loopback (`localhost`, `127.0.0.1`, `[::1]`). Missing `Origin` is allowed for non-browser clients/tests. Production Worker behavior is unchanged for cross-origin compatibility.
- **Regression test:** `tests/backend.test.js` — `dev server validates websocket Origin while allowing same-host and loopback origins`.

### S-08 — Peer teardown retained channel handlers and queued state

- **Severity / confidence:** Low / High
- **Location:** `src/network.js` (`SignalClient._clearSocket`, `Peer.close`).
- **Scenario / impact:** Closing a peer left data-channel event handlers attached, kept queued ICE candidates and timer references, and closed channels without clearing references; stale callbacks could run against a closing peer. `_clearSocket` also contained a redundant no-op branch.
- **Minimal fix:** Null timers and channels, clear `_iceQueue`, detach channel handlers before closing, and simplify socket close handling.
- **Regression tests:** `tests/network.test.js` — `_clearSocket increments generation, closes the socket, and clears timers and probes`; `closing a peer tears down channels, handlers, transfers, and ping timers`.

## Unresolved / Environment-Dependent / Accepted Risks

### U-01 — Production Worker intentionally does not enforce a same-host `Origin` allowlist

- **Severity / confidence:** Medium / High
- **Location:** `backend/worker.js` (`fetch`, `RoomDO.fetch`); `official/deployment.json`; `README.md`.
- **Scenario / impact:** The official frontend is served from `https://wavesync.co.in/` while signaling is at `wss://wavesync-signal.dharshandcu.workers.dev/api/room`. Enforcing `Origin.hostname === request hostname` in the Worker would break official production. Without an allowlist, a page on another origin could open a WebSocket to the signaling service if it knows a valid room code. Room codes are short-lived bearer secrets shared out of band; cross-site scripts cannot read them from the app origin's storage, and room membership/rate/message validation still applies.
- **Mitigation / recommended follow-up:** If the threat model requires it, add an explicit configured origin allowlist (official site plus localhost for development) in Worker deployment config and enforce it before `server.accept()`. This must be paired with a deployment test; do not apply a same-host rule.
- **Regression coverage:** `tests/backend.test.js` — `worker enforces methods, upgrades, and cache headers without cross-origin regression`.

### U-02 — Deployed HTTP security headers not verified

- **Severity / confidence:** Medium / High
- **Location:** static host configuration (GitHub Pages / repository `_headers` if present) and `backend/worker.js` response headers.
- **Scenario / impact:** In-repo responses set `cache-control: no-store` on signaling APIs, but headers such as `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` for the deployed static app/API were not observable locally.
- **Recommended action:** Inspect deployed response headers in staging/production before release; confirm TLS/HSTS at the host/CDN; decide whether CSP can be added without breaking inline styles/scripts, fonts, WebRTC, QR rendering, or configured signaling origins.
- **Why unresolved:** Production access/mutation was expressly excluded from this audit.

### U-03 — Edge abuse/rate limiting

- **Severity / confidence:** Low / Medium
- **Location:** Cloudflare deployment configuration (outside repository), `backend/worker.js` HTTP routes.
- **Scenario / impact:** `RoomState` enforces per-connection message and registration limits, payload caps (`LIMITS.signalBytes = 65536`), participant caps, and handshake timeouts. HTTP-level `/api/health` and `/api/room` probing are lightweight but not rate-limited at the Worker edge in code. A public deployment could still experience connection churn or resource exhaustion.
- **Recommended action:** Add Cloudflare rate limiting/WAF rules for `/api/room` and WebSocket connection rate if the deployment tier supports it; monitor Worker errors and Durable Object alarms.
- **Why unresolved:** No production/Cloudflare account mutation was allowed.

### U-04 — External runtime and real-device validation unavailable

- **Severity / confidence:** Medium / High
- **Location:** Runtime environment.
- **Scenario / impact:** Local verification covered Node tests, lint/build, and headless Chromium on Linux in Android PRoot with loopback signaling and empty ICE servers. It did not validate real Cloudflare Durable Object deployment, WSS from the official production origin, STUN/TURN/NAT traversal, multiple physical devices, Bluetooth/Wi-Fi/RSSI quality transitions, offline service-worker installation, QR/UPI-app handoff, or acoustic alignment. Service workers were blocked in the paired browser QA harness.
- **Recommended action:** Before production deployment, perform the manual staging checklist in `QUALITY-REPORT.md` (health/method/upgrade/code checks, WSS cross-origin handshake, two-device and multi-guest transfer/reconnect, offline/PWA install, physical mobile audio/channel checks).

## Additional Controls Verified

- **Protocol validation:** `shared/protocol.js` rejects unknown keys, non-finite values, out-of-range fields, non-star signaling, invalid room codes, and oversized payloads; covered by the test suite.
- **Room state lifecycle:** Registration-once, participant caps, rate limits, resume token/id validation, host grace expiry, host authority, sequence monotonicity, and stale-cleanup generation protection are covered by room-state/backend tests.
- **Payload limits:** 64 KiB signaling frames, 32 MiB transfer cap, bounded queue sizes, and handshake timeouts remain enforced.
- **Dependencies:** `npm audit` and `npm audit --omit=dev` reported 0 vulnerabilities. No dependency upgrades were made.
- **Secrets:** repository grep for private keys, cloud provider keys, Stripe live keys, GitHub tokens, Slack tokens, and JWT-like strings found no real credentials.
- **Generic fork safety:** `src/qr.js` header comment was neutralized from "payment intents" to "local payloads". No behavior change.
- **DOM/XSS surface:** No `eval`, `new Function`, or untrusted `innerHTML` usage; QR rendering writes generated SVG from the local QR encoder only. External links use `rel="noopener noreferrer"`.

## Verification Commands (Security-Relevant)

```text
npm test                 # 146/146 pass (includes new regression tests)
npm run lint             # syntax/import/asset check pass
npm run build            # self-hosted profile built
npm run build:official   # official profile built
npm audit                # 0 vulnerabilities
npm audit --omit=dev     # 0 vulnerabilities
git diff --check         # clean
```

Local browser QA evidence is saved under ignored `test-results/`; see `QUALITY-REPORT.md` for exact pass counts and environment limitations. These are local headless results, not production qualification.
