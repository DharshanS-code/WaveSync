# WaveSync v1.6.0 Quality Report

- **Repository:** `DharshanS-code/WaveSync`
- **Base / release branch:** `origin/main` at `250c65d` → `release/v1.6.0`
- **Report date:** 2026-12-27
- **Runtime:** Node v26.13.0, npm 12.2.2, Playwright 1.58.2, Chromium 156.0.8078.79 (headless, Linux in Android PRoot), `ws ^8.18.0`
- **Scope:** Publication preparation for v1.6.0. The stale local branch `feat/preload-lan-burst` (`9f5379e`) was not published or reintroduced; upstream `main` already reverted that work. Applicable reliability/security fixes and targeted UI/QA fixes were ported onto a fresh branch from current `origin/main`.

## Executive Summary

Local release verification is green: unit/integration tests increased from 132 to 146 (14 added regressions) and pass, lint passes, all three build profiles succeed, dependency audit reports 0 vulnerabilities, and `git diff --check` is clean. Browser QA results and remaining external limitations are recorded below.

The repository is **ready for PR review and CI**, not production-qualified or deployed. Remote Cloudflare/Durable Object behavior, cross-origin production WSS, real-network/device behavior, production headers and physical-device/PWA checks remain outside the available environment.

## Functional and Reliability Findings

| ID | Severity | Area | Finding / fix | Regression coverage |
| --- | --- | --- | --- | --- |
| Q-01 | High | Dev signaling | Malformed `Host` crashed the HTTP/upgrade handlers; non-GET health requests were served. Added guarded URL parsing with `400`, `405 + Allow: GET`, and `no-store` responses. | `tests/backend.test.js` — malformed Host/non-GET health test |
| Q-02 | Medium | Production signaling | Worker/DO accepted invalid methods, upgrades, and room codes; errors lacked `no-store`. Added strict request validation and regenerated `backend/dashboard-worker.js`; cross-origin behavior preserved. | `tests/backend.test.js` — Worker and RoomDO validation tests |
| Q-03 | Medium | Room lifecycle | Registration accepted unbounded `id`/`token`; sweep did not emit roster updates and host expiry was not tracked once. Bounded credentials and added `changed`-aware roster effects. | `tests/room-state.test.js` — expired sweep and credential-bound tests |
| Q-04 | Medium | Transfer validation | Optional `sha256` transfer metadata was not validated. Added 64-char hex / 43-char base64-plus-padding validation for send and receive. | `tests/transfer.test.js` — digest metadata validation test |
| Q-05 | Medium | Transfer integrity | Active/prefetch/dc-open sends did not attach SHA-256, leaving receiver digest verification unused. Added cached SHA-256 computation and attach only to transfer metadata copies; signaling/control metadata shape unchanged. | `tests/app.test.js` — digest caching/attachment tests; `tests/transfer.test.js` — full-file digest verification test |
| Q-06 | Low | Peer teardown | Peer close retained channel handlers, timers, ICE queue and channel references; `_clearSocket` had a redundant close branch. Cleaned up teardown and simplified socket close. | `tests/network.test.js` — `_clearSocket` and peer teardown tests |
| Q-07 | Low | UI artwork | Dark theme empty-room artwork still referenced only the light mark. Restored light/dark mark selection using theme-aware display rules. | Redesign browser QA — themed artwork visibility case |
| Q-08 | Low | Accessibility contrast | Light and dark accent/gradient stops did not meet WCAG AA contrast for `--on-accent` labels; dark accent non-text contrast was below 3:1 on dark surfaces. Adjusted token palette and gradients. | `tests/ui.test.js` — accent/gradient contrast test |
| Q-09 | Low | QA harness | Browser QA hard-coded native Support route expectation despite `supportCreator:false`; profile tests waited for infinite CSS gradient animations to finish and used `location.hash` in a way that triggered the room Back confirmation; dialog/audio/track waits were timing-sensitive. Derived expectations from config and added deterministic waits/navigation without relaxing assertions. | Redesign/profile/legacy browser QA runs below |
| Q-10 | Info | Generic fork safety | `src/qr.js` header comment referenced "payment intents"; neutralized to "room invites and local payloads". No behavior change. | Repository string scan |

### Behavior and Interface Preservation

- No reverted preload/head/LAN-burst code was reintroduced; `src/preload.js`, head framing/control code, offsets and extra-burst behavior remain absent on `origin/main`.
- Existing wire/control metadata keys remain unchanged; `sha256` is added only to transfer-only metadata copies.
- Production Worker still supports cross-origin signaling from the official frontend; no same-host `Origin` restriction was added there.
- Existing storage/preferences formats, feature flags (`config/features.json` remains `{"supportCreator":false}`), deployment constraints (`official/deployment.json` unchanged), and build profiles were not changed.
- Protocol compatibility with older clients is not claimed beyond preserving the existing message shapes; deploy the matching Worker before the new frontend as documented in `DEPLOYMENT.md`.

## UI/UX and Accessibility

### Theme contrast (WCAG 2.2 AA)

- **Files:** `src/styles.css` (`--accent`, `--on-accent`, `--gradient-accent` tokens for light/dark and three accents), `tests/ui.test.js`.
- **Fix:** Dark accents are `#c5432e` (hover `#a83927`), `#c23c62`, and `#a56016` with `--on-accent: #fffaf6`; all accent tokens and gradient stops meet at least 4.5:1 with the button label, and the dark accents meet at least 3:1 against the `#1c1c18` surface.
- **Regression test:** `tests/ui.test.js` — `theme accents and button gradients meet WCAG AA contrast`.
- **Empty-room artwork:** `index.html` now includes both `mark-light` and `mark-dark` images; `src/styles.css` hides the inactive mark for light, dark, and `prefers-color-scheme: dark` states. Browser QA verifies exactly one visible, loaded mark per theme.

## Verification Evidence

| Check | Command | Result |
| --- | --- | --- |
| Unit/integration tests | `npm test` | **PASS** — 146 tests, 146 pass, 0 fail |
| Lint/static check | `npm run lint` | **PASS** — syntax, relative imports, manifest assets (54 JS files) |
| Default build | `npm run build` | **PASS** — self-hosted profile |
| Self-hosted build | `npm run build:self-hosted` | **PASS** |
| Official build | `npm run build:official` | **PASS** |
| Dependency audit | `npm audit` && `npm audit --omit=dev` | **PASS** — 0 vulnerabilities |
| Whitespace/diff check | `git diff --check` | **PASS** — clean |
| Secrets scan | grep for private keys/cloud/GitHub/Slack/JWT patterns | **PASS** — no real secrets found |
| Dashboard Worker bundle | `node scripts/bundle-worker.mjs` | **PASS** — regenerated `backend/dashboard-worker.js` matches sources |
| Redesign browser QA | `WAVESYNC_PROOT_BROWSER=1 WAVESYNC_QA_RUN=release-qa-final node scripts/redesign-browser.mjs` | **PASS** — 32/32 checks, 0 page errors/broken assets |
| Profile/motion browser QA | `WAVESYNC_PROOT_BROWSER=1 WAVESYNC_QA_RUN=release-profile-final node scripts/profile-browser.mjs` | **PASS** — 17/17 cases, 0 page errors/broken assets |
| Legacy browser QA | `WAVESYNC_PROOT_BROWSER=1 node scripts/browser-test.mjs` | **PASS** — 11/11 checks |
| Remote GitHub CI | `.github/workflows/pages.yml` on PR #17 (`pull_request`) | **PASS** — `build` job success; `deploy` job skipped on pull requests |

### Browser QA coverage highlights

- Redesign suite: feature-flag matrix, navigation/history/back-forward/refresh, theme/reduced-motion persistence, responsive screenshots/DOM audits, drawer and confirmation dialog accessibility/focus, real local host/guest WebSocket + WebRTC stereo WAV transfer, channel isolation (left/right/off), sync/manual resync, reset/clear data behavior, host/guest track transition, error screen, teardown, and no page errors/broken assets.
- Profile suite: generic fork safety (no owner/payment/signal hardcoding), configured generic artifact, official `supportCreator` true/false, entry motion and second visits, rapid navigation cancellation, drawer/dialog focus and inert behavior, reduced motion OS/stored, standalone launch-once behavior, teardown cleanup, delayed feature response, generic screenshots/overflow, and real local WS/WebRTC transfer with play/pause/navigation and source/channel continuity.
- Legacy suite: official artifact host/guest real transfer, AudioContext permission recovery, authoritative pause, playlist transition, signaling reconnect, host departure, error screen, theme switching and 320px reflow; Support route expectation now follows `config/features.json`.

### Known environment limitations

- Single headless Linux Chromium in Android PRoot; not physical Android/iOS, Bluetooth/Wi-Fi/RSSI, or acoustic alignment testing.
- Service workers are blocked in the paired browser QA harnesses; no physical PWA installation or offline service-worker lifecycle validation.
- Browser QA blocks external traffic and removes public STUN from test ICE configuration; direct local host candidates exercise real WebRTC but do not establish deployed Worker/cross-NAT behavior.
- No payment/UPI app was launched; QR fixtures validate generation, not camera/UPI-app scanning.
- Physical-device acceptance matrix in `TESTING.md` remains required for production qualification.

## Unresolved / Pre-existing Issues

1. **No live production verification:** Cloudflare Worker/Durable Object behavior, cross-origin production WSS from `https://wavesync.co.in/`, real TURN/STUN/NAT traversal, multi-device transfer/reconnect, and production HTTP security headers were not observable locally.
2. **No production performance data:** Local headless checks are not field/Core Web Vitals evidence.
3. **No physical-device/PWA/acoustic/QR validation:** Outside the available environment; see manual checklist and `TESTING.md`.
4. **Browser QA harness adaptations:** The legacy suite previously failed on the intentional `supportCreator:false` flag; its driver now derives the expected Support route from `config/features.json`. The redesign suite cancels the Back-guard confirmation only for programmatic `location.hash` navigation and derives the native Support expectation from config. The profile suite navigates through the UI router, ignores infinite background gradient animations when waiting for finite motion, and waits for guest sync readiness before asserting playback. Product behavior, feature flags and assertions were not weakened.

## Recommended Manual Pre-Deployment Checks

1. Deploy the regenerated Worker/Durable Object and static artifact to a staging environment; verify `GET /api/health` returns 200 with `cache-control: no-store`, and `POST /api/health`, non-WebSocket `/api/room`, and invalid room codes return 405/426/400 with `no-store`.
2. Verify cross-origin WSS handshake from the official production origin works and that unauthorized origins are handled per the chosen policy (see `SECURITY-AUDIT.md` U-01).
3. Inspect staging response headers for TLS/HSTS, CSP compatibility, `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`; apply host-level controls where supported.
4. Run a two-device host/guest session over real networks, including reconnect/resume, host grace expiry and a multi-guest room up to the configured cap.
5. Verify large-file transfer, digest verification, low-bandwidth timeouts and room reset/leave flows on real devices.
6. Test physical Android/iOS PWA install and service-worker update/offline behavior, plus Bluetooth/Wi-Fi/RSSI-driven quality transitions and stereo channel routing on real output devices.
7. If creator-support QR/UPI handoff remains in scope, validate the QR payload and target app flow manually.
8. Re-run `npm test`, `npm run lint`, `npm run build`, the browser QA suites and GitHub CI on the chosen deployment commit, then record the selected profile's artifact hash.

## Deployment Readiness

**Ready for PR review; not deployed.** Automated local unit/integration tests, lint, builds, dependency audit, secret scan and all three local browser QA suites passed as recorded above. Deployment and release publication remain pending maintainer review/authorization, remote CI and the environment-dependent staging/device checks.
