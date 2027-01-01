# DSH OSS Mobile — Architecture and Implementation

English | [中文](ARCHITECTURE.zh.md)

This document describes how the DSH Host plugin, Aliyun OSS transport and Android app fit together. It is intentionally sanitized: no account IDs, bucket names, device IDs, pairing keys or host paths are included. The dedicated threat model, cryptographic design, credential lifecycle and deployment checklist are in [SECURITY.md](SECURITY.md).

## 1. Goals and non-goals

**Goals**

- Let a phone operate DSH sessions while the phone may be on a different network from the computer.
- Keep all application content end-to-end encrypted. Aliyun OSS is an untrusted transport.
- Give the Host the only long-lived OSS credentials; the phone receives short-lived STS credentials.
- Keep the Android app self-contained: UI assets are bundled in the APK, and the app talks directly to OSS.
- Avoid sending raw tool arguments, tool results or reasoning text to the phone.

**Non-goals**

- Real-time token streaming to the phone (the phone receives phase/status updates and settled content).
- A multi-tenant hosted service or web-based phone distribution. The supported phone client is the Android app.
- Exactly-once command execution across arbitrary crashes.
- Server-side search or session editing; the phone is a client of DSH sessions.

## 2. Components and data flow

```text
┌──────────────────────────┐        ┌────────────────────────────────┐
│ DSH Web Host             │        │ Android app (WebView)          │
│  - Host plugin           │        │  - bundled UI assets           │
│  - Settings page         │        │  - encrypted OSS requests      │
│  - Bridge runtime        │        │  - local pairing/key storage   │
│  - Bridge watcher / STS  │        │                                │
└────────────┬─────────────┘        └───────────────┬────────────────┘
             │ HTTPS                                │ HTTPS
             │                                      │
             ▼                                      ▼
      ┌─────────────────────────────────────────────────────┐
      │ Aliyun OSS bucket (private)                         │
      │  <prefix>/<deviceId>/bootstrap.json  (public-read,  │
      │                                       encrypted)    │
      │  <prefix>/<deviceId>/index.json       (private)     │
      │  <prefix>/<deviceId>/sessions/*.json  (private)     │
      │  <prefix>/<deviceId>/commands/*.json  (private)     │
      │  <prefix>/<deviceId>/uploads/*        (private)     │
      │  <prefix>/<deviceId>/artifacts/*      (private)     │
      └─────────────────────────────────────────────────────┘
             ▲                                      ▲
             │ STS AssumeRole (RAM user)            │ short-lived STS
             │                                      │ via bootstrap
      ┌──────┴──────────────────────────────────────┴───────┐
      │ Aliyun RAM/STS                                       │
      └──────────────────────────────────────────────────────┘
```

The phone never talks to the computer directly. It reads encrypted state from OSS, writes encrypted commands/uploads to OSS, and the Host polls/processes them. The DSH Host is the only writer of `index.json` and session objects.

## 3. Repository modules

### Host bundle (`dsh-oss-mobile/`)

- `index.js` — registers the DSH plugin, injects required services, mounts HTTP routes under `/dsh-oss-mobile/api`, and subscribes to session/agent/workspace events.
- `lib/bridge.js` — bridge runtime: OSS client and STS lifecycle, index/session publishing, command polling and execution, approvals/questions resolution, queue/live/token/workspace projections, artifact upload, bootstrap refresh.
- `lib/timeline.js` — pure projections: `buildTimeline`, `summarizeEvents`, `tokenUsageFromEvents`/`normalizeTokenUsage`, `subagentCatalogFromEvents`, `subagentIdentityFromEvents`; safe mobile-oriented timeline; process-card aggregation, model retry/terminal error cards, resolved approval records, parent subagent settled/relay notices and tool failure metadata.
- `lib/oss.js` — Aliyun STS `AssumeRole` and OSS REST operations with signing, list, get/put/delete, conditional ETag requests and CORS lookup.
- `lib/crypto.js` — AES-256-GCM JSON/binary envelopes with AAD binding.
- `lib/credential.js` — credential file/text parsing, private state/credential storage, settings resolution, pairing-key rotation.
- `lib/qr.js` / `lib/util.js` — QR SVG generation, MIME guessing, LAN helper utilities.
- `client.js` — DSH Web Client settings page (`OSS Mobile Bridge`), one-click JSON import, pairing QR/link, connection tests, and local pending-card settlement poller.
- `pwa/public/` — browser UI source bundled into the Android WebView assets (no separate build step); `pwa/public/vendor/katex/` contains the offline KaTeX 0.18.7 JS/CSS/fonts for math rendering.

### Android shell (`android/`)

- `MainActivity.java` — single WebView activity. Intercepts `https://appassets.local/*` and serves bundled assets with correct MIME types and no-store headers; disables WebView caching; handles Android back, external links, file chooser, and artifact downloads.
- `AndroidManifest.xml` — target SDK 37, min SDK 24, launcher activity, INTERNET permission.
- `build.sh` — copies `dsh-oss-mobile/pwa/public` into `assets/www` (excluding any downloadable APK), compiles resources with `aapt2`, Java with `javac`, dexes with `d8`, aligns with `zipalign`, signs with a local debug key and emits `DSH-Mobile.apk`.
- `dist/DSH-Mobile.apk` (repository root) — distributable build; also attached to GitHub Releases.

### Provisioner (`scripts/aliyun-oneclick.sh`)

With `--pc-name <name>`, creates a computer-specific RAM user/role/policies/AccessKey (names suffixed with `-<name>`), a user `sts:AssumeRole` policy, a role runtime OSS policy, a private Bucket and CORS rule. The default prefix in this mode is `dsh-oss-mobile/<name>`. Without `--pc-name` it keeps the legacy fixed names (`dshossmobile`, `dshossrole`, `dsh-oss-mobile-assume-role`, `dsh-oss-mobile-role`) for a single shared deployment. Optional `--allowed-ip` adds an `acs:SourceIp` condition to the user's `sts:AssumeRole` policy; the separate console-only permanent-AccessKey network restriction steps are printed after the credentials. On re-run, existing RAM users, roles, policies and attachments are skipped unchanged by default; `--update-existing` updates an existing role's trust/MaxSessionDuration and policy versions. If the RAM user already has an AccessKey and `--new-access-key` is not given, the script skips AccessKey creation and Bucket/CORS setup and exits successfully so a repeated run is idempotent (delete an old key or pass `--new-access-key` to issue a fresh credential). During OSS setup it temporarily attaches `AliyunOSSFullAccess` to the user, then detaches it before printing credentials; pip and OSS setup have bounded timeouts and the temporary permission is attached only after the `oss2` helper is ready. It never removes unrelated assets or policies. The script outputs a JSON credential block that the settings page accepts via **One-click credential JSON**; per-PC mode also emits `pcName`.

## 4. Authorization and pairing

### RAM/STS topology

1. In per-PC mode each computer has its own RAM user with a long-lived AccessKey (legacy mode shares one RAM user and AccessKey across computers).
2. The user has `sts:AssumeRole` on its own role in the same account (optionally restricted by an `acs:SourceIp` condition when `--allowed-ip` is used).
3. The role trust policy permits only that RAM user to assume it.
4. The role has a scoped OSS policy for the bucket/prefix (List/Get/Put/Delete, object ACL, bucket CORS read). In per-PC mode the prefix is normally `dsh-oss-mobile/<pc-name>`, so object read/write/delete permissions are scoped to that computer's prefix; bucket-level ListObjects/GetBucketCors permission remains shared.
5. The Host calls `AssumeRole` with the configured STS duration (setting `stsDurationHours`, default 12h, allowed 0.25–12h, matching Aliyun's 43200s limit) and a `RoleSessionName` that includes the optional `pcName` profile plus the device ID. Aliyun caps the actual session at the RAM role's `MaxSessionDuration` (valid 3600–43200s; the provisioning script requests 43200s).
6. The bootstrap object is encrypted with the pairing key and uploaded with object ACL `public-read`; the bucket itself stays private.

The Host refreshes STS when remaining validity is under 15 minutes and rewrites `bootstrap.json` immediately after refresh. The configured duration is a request; actual expiry is read back from the STS response, so a role cap shorter than the configured value is honored automatically. The Android app refreshes its cached STS when remaining validity is under 2 minutes or an OSS request returns 403.

### Pairing

- The pairing link/QR uses the Android app's virtual origin (`https://appassets.local/#pair=<token>`). The token is a Base64URL JSON payload containing the bootstrap URL, a 32-byte AES-256-GCM pairing key, device ID/name and related bootstrap metadata.
- The app stores pairings in its own local storage. Multiple phones can use the same pairing link; rotating the key invalidates all old links.
- The app can pair by pasted link or by picking a QR image through the Android file chooser. There is no in-app live camera scanner.

### Cloud Shell provisioning parameters

The script intentionally exposes only low-risk parameters:

- region (default `cn-shanghai`);
- bucket (optional; empty auto-generates `dsh-oss-<random>`);
- prefix (default `dsh-oss-mobile`, or `dsh-oss-mobile/<pc-name>` in per-PC mode);
- CORS origins (default `*`);
- PC profile name (`--pc-name <name>`, optional; enables per-PC RAM user/role/policies/AccessKey and per-PC default prefix);
- optional `--update-existing` to update an existing role trust/MaxSessionDuration and policy versions (default: skip existing user/role/policies and attachments);
- optional `--allowed-ip <ip/cidr>` restriction on `sts:AssumeRole` (also prints the RAM-console AccessKey network restriction steps);
- advanced RAM user/role base names (suffixed with `-<pc-name>` in per-PC mode).

No admin AK is needed in Cloud Shell. `--new-access-key` is required if the RAM user already has an AccessKey.

## 5. OSS layout and encryption

| Object | Public? | Written by | Purpose |
|---|---|---|---|
| `<prefix>/<deviceId>/bootstrap.json` | yes (object ACL) | Host | Encrypted STS credentials + routing metadata |
| `<prefix>/<deviceId>/index.json` | no | Host | Encrypted session list/meta, subagent catalog metadata, catalogs, workspaces, command results, generatedAt |
| `<prefix>/<deviceId>/sessions/<sessionId>.json` | no | Host | Encrypted timeline and artifacts metadata for one root or requested subagent session |
| `<prefix>/<deviceId>/commands/<id>.json` | no | Phone | Encrypted write-once commands |
| `<prefix>/<deviceId>/uploads/<id>` | no | Phone | Encrypted file uploads; Host deletes after staging |
| `<prefix>/<deviceId>/artifacts/<id>` | no | Host | Encrypted presented artifacts; content-addressed single object (small files and legacy large artifacts) |
| `<prefix>/<deviceId>/artifacts/<id>/chunk-NNNNNN` | no | Host | Encrypted 4 MiB chunks for new artifacts over 8 MiB; each chunk has its own IV and AAD |

All object payloads use AES-256-GCM. AAD binds the object to its logical identity (e.g. `index`, `session:<id>`, `command:<id>`, `artifact:<id>`, `artifact:<id>:<index>`, `upload:<id>`), so ciphertext cannot be substituted between objects. Commands and uploads are deleted by the Host after handling; old content-addressed artifacts are not automatically garbage-collected.

`index.json` is written only when its plaintext content hash changes. Session objects are written only when their encrypted payload changes. The Host uses SHA-256 content hashing and OSS ETags to avoid needless writes.

## 6. Synchronization and commands

### Host side

- Event listeners trigger `markDirty` with a 450ms debounce; live assistant-stream phase changes use an 800ms timer.
- A 20s housekeeping tick refreshes STS when needed and schedules a publish if more than 12s passed without one.
- A command poll runs every 1.2s (LIST of the commands prefix).
- `publish` keeps the newest 40 ordinary root sessions (archived and blank-unless-running sessions hidden) and also publishes a top-level `subagents` array for reachable descendants, with up to 60 children per root and 200 total metadata rows. Each subagent entry carries its parent/root, mode/label/name, running/status, timing, token and model hints, and whether it is openable/promptable/external.
- Root session payloads are built as before. A child conversation `sessions/<id>.json` is built and uploaded only after the phone's `requestSession` command marks that child requested; catalog metadata alone does not upload child transcripts.
- Session payloads include only timeline items plus metadata: title, model, permission, goal, context pressure, cumulative token usage, queue, active live phase, artifacts, session ETag and last sequence. Parent timelines include subagent settled notices and relay messages with their stop reason/sender identity.
- Artifact metadata includes the file name, byte size, MIME type and the host file's update time (`updatedAt`, read from the local file mtime when available); chunked artifacts also carry `chunked: true`, `chunkSize` and `chunks`, while the encrypted artifact bytes stay content-addressed.
- The top-level index also carries a top-level `pending` list of every active approval/question, including requests from sessions hidden from the phone (archived or subagent sessions); each entry names its session so the phone can answer it.
- Live phase is derived from `agent/assistant-stream` and active tool calls: `thinking`, generating/preparing/tool phases and tool names only.
- Commands are decrypted, executed, recorded in a bounded `commandResults` list, and deleted. Command result AADs/ids are bound to the command identity.

### Phone side

- Polls `index.json` every 2 seconds while the page is visible (foreground), with `If-None-Match`; a 304 is still an OSS GET request for billing purposes.
- When index changes, updates state and fetches only the active session object when its ETag differs. When a subagent child is opened and its index entry has no session ETag yet, the app sends `requestSession`; once the next index publishes the ETag, it fetches the child object.
- Opening a session / creating a session schedules an immediate poll; after sending a command another poll fires after about 350ms and a follow-up at about 1.2s.
- Commands are encrypted and written to a unique command object; uploads are encrypted objects under `uploads/`.
- The app UI lives in `https://appassets.local`; OSS CORS should allow `*` (default) or that origin.

### Command types

- `send` — prompt a session (existing or newly created), optional uploads; normal messages use DSH queue mode. A new session accepts `workspaceId` and `modelProvider`/`modelId`/`reasoningEffort`; a subagent child is text-only and routes through DSH `subagents.prompt` after the Host restores the child's live root.
- `answer` — approval outcome or structured question answer.
- `steerQueued` — move a `next-turn` queued item into the current turn (root sessions only; subagent children are guarded).
- `requestSession` — mark a known local subagent child for on-demand timeline upload on the next publish.
- `selectModel`, `setPermission`, `cancel`, `refresh`. `cancel` uses `subagents.interruptByUser` for a child; child model/permission changes are guarded because children inherit policy.

## 7. Semantic projections

- **Timeline**: chronological user messages, Assistant text (including narration attached to tool-call messages), aggregate process cards, resolved approval records, model retry cards, terminal turn-error cards, and parent-session `subagent-settled`/`agent-message` notices (stop reason, sender id, safe summary/closing text). Tool arguments, tool results and raw reasoning text are not included. Process cards contain step count, tool call count, thinking segments/characters, duration, per-tool counts, and tool failure codes/user-facing reasons (never tool result contents). Retry cards show the latest retry state, attempt/maximum count, failure message and code; terminal errors cover `turn/end` error and crash-interrupted turns, with provider AUTH diagnostics redacted.
- **Token usage**: cumulative buckets `uncachedInputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `outputTokens`, plus derived total and cache-hit percentage. The projection uses DSH's `tokenUsage` projection when live, with an event-log fallback using the same retry/replacement rules.
- **Sessions/workspaces**: the phone defaults to a flat list ordered by latest conversation activity (`lastActivityAt`, the newest event time, falling back to the summary update time) with pinned sessions first. A toggle switches to non-recent sorting grouped by the DSH workspace registry order (ungrouped last); the app still hides archived sessions and blank sessions until they run. New-session creation can select an existing Workspace and model; the Host passes `workspaceId` and applies the selected model before the first prompt.
- **Subagents**: the Host reads parent `subagent/catalog` facts and child `subagent/descriptor` identity, publishes direct-child metadata and timing, and lets the phone open read-only one-shot children, metadata-only external task leaves, and continuable children with text follow-up prompts and Stop. Parent settled/relay notices are rendered as trigger-like cards that can open the child.
- **Queue**: `next-turn` entries are steerable via `立即发送`; `next-step` entries are already steering and shown in a separate group (`已加入当前轮` / `待下一步`).
- **Artifacts**: presented files are content-addressed. New files over 8 MiB are hashed and uploaded as 4 MiB encrypted chunks under `artifacts/<id>/chunk-NNNNNN` (both passes use `fs.readByteRange`, so the Host never holds the whole file in memory). An existing legacy single-object artifact is reused without re-upload; the phone decrypts legacy files and streams them to the Android download bridge in at most 1 MiB bridge chunks, and chunked artifacts are decrypted and streamed one chunk at a time the same way. The phone previews images, text/Markdown/JSON/code, and sandboxed HTML; HTML over 3 MiB is rejected from preview (not truncated). Downloads are always the full decrypted file.
- **Pending approvals/questions**: the Host listens across all agent scopes, publishes pending requests both per session and in the top-level `pending` list, and races phone answers against the local DSH UI. A local chain with no desktop answerer (`unavailable` for approvals, `NO_PROVIDER` for questions) no longer settles immediately; the phone can still answer. The first answer wins, and a resolution record is exposed for the DSH Client to settle the local pending UI. Resolved approvals are also projected as timeline records.

## 8. Android shell implementation

- WebView loads `https://appassets.local/index.html`; `shouldInterceptRequest` serves files from APK assets. The virtual HTTPS origin gives a secure context and avoids file:// restrictions.
- `WebSettings.LOAD_NO_CACHE`, `clearCache(true)` and `Cache-Control: no-store` response headers prevent stale UI after an APK update.
- File inputs use `WebChromeClient.onShowFileChooser` with `ACTION_GET_CONTENT` (single/multiple) so attachment/QR image selection works.
- `DshAndroid.beginDownload(name, mime)`, `writeDownloadChunk(handle, base64)` and `finishDownload(handle)` stream artifacts into Android's public `Download/` through MediaStore on API 29+ (or app-specific storage on older releases), with at most 1 MiB per bridge chunk; `abortDownload(handle)` removes a partial file. `saveDownload(name, mime, base64)` is only a fallback for an older bridge without the streaming methods.
- Android 15+ forced edge-to-edge is handled by padding the root container by system bars/cutout/IME insets.
- External links open in the system browser. The hardware/system back action calls `window.__dshHandleBack()` first (closing the artifact preview, sheets and composer pickers, then navigating from a session to its parent or the list), and otherwise navigates WebView history or exits. The manifest enables `OnBackInvokedCallback` on API 33+ while `onBackPressed` covers older releases.

## 9. UI rendering architecture

- The composer is a persistent DOM subtree outside the main content render root. Background polling never replaces the textarea, file input or selection state.
- The app shell is split into topbar/banner/content/sheet roots. Topbar is hidden in session/new-session views; the green online indicator moves into the session title row. The title row is one line; the badges row is a single horizontally scrollable line.
- Session view background updates use a content signature: changes to live phase or relative timestamps do not rebuild the timeline; content is rebuilt only when relevant metadata/session data changes.
- Background renders are deferred while a text input inside the content root is focused (for example a question's custom answer field); the composer itself never blocks content updates.
- Model, permission and attach actions are compact icon buttons in one row with stop/send. Tapping model/permission opens a sheet whose header and selected checkmark reflect the live current model/effort/permission; the sheet reads current state from the latest index.
- The list toolbar switches between `最近更新` and `按分组`; the new-session view exposes workspace/model option buttons that open selection sheets. The session view renders a collapsible subagent section with status/mode/timing badges; child views show their parent link, hide model/permission/attach controls, and show a text-only follow-up composer only for continuable children.
- Parent subagent notices are collapsible cards with localized titles by stop reason; expanded content uses the same safe Markdown renderer and offers an `打开子会话` action when the sender is openable.
- A single compact floating `导航` button above the persistent composer opens one navigation sheet with `顶部`/`产物` shortcuts and the round/user-message list. Rounds are derived from user timeline items and show a text excerpt, time, assistant count and process count; selecting one scrolls the user message below the sticky header and briefly highlights it. Artifacts are sorted by file update time descending, show the latest 3 rows by default, and expand to all with a compact toggle. Artifact rows remain single-line and display size plus file update time inline (`更新 HH:mm`/date), with the full timestamp in the title attribute.
- User and Assistant messages have a compact `复制` button that copies the raw message text through the clipboard API (with a `textarea`/`execCommand` fallback). The list remembers the opened session id and scroll offset; returning from a session, a new-session view or an artifact preview restores that position and briefly highlights the session card. The artifact preview keeps its return scroll offset while it is open.
- Markdown rendering uses bundled KaTeX 0.18.7 for inline `\(...\)`/`$...$`, display `\[...\]`/`$$...$$`, fenced `math`/`latex` blocks, and `equation`/`align`/`gather` environments. The parser avoids delimiters inside code spans/fences and currency dollars, adds `\Sha`/`\Br` macros, escapes bare `#` in math, and falls back to literal TeX if KaTeX still rejects a formula. KaTeX runs with untrusted-input defaults (`trust: false`) and HTML-only output to keep the phone DOM small; formulas are rendered lazily via `IntersectionObserver` with an 800px margin as they approach the viewport, so very long math sessions do not typeset thousands of formulas on open. KaTeX assets and all WOFF2 fonts ship in the APK; no CDN is contacted.
- Artifact previews are a modal sheet with zoom controls (−/+/reset, 25% steps, up to 400%) and two-finger pinch for images/text/HTML. Preview DOM is not rebuilt by background polling.
- Timeline error, retry and approval-record cards are rendered from timeline items. Pending approvals/questions from the top-level index are shown in the session list, session view and new-session view; requests belonging to another session are labelled with that session.
- The offline/local render stack uses vanilla DOM helpers (`h`) without a framework; Markdown is rendered through a safe subset renderer using text nodes.

## 10. Security model

- Pairing key is the root of trust; OSS objects are encrypted before upload, and the Host does not rely on bucket privacy for confidentiality.
- Tool arguments, tool result contents and raw reasoning text are not uploaded. Process cards may carry tool names, failure codes and user-facing failure reasons; approval history carries the user-facing tool name and reason. Subagent catalog metadata, parent settled/relay notices and requested child timelines follow the same rule. These are user-facing diagnostics, not raw tool result payloads.
- Math rendering is fully local and offline: KaTeX JS/CSS/fonts are bundled in the APK, formulas are inserted through KaTeX with `trust: false`, and no formula content is sent to a rendering service or CDN.
- Only `bootstrap.json` is public-read; its contents are ciphertext. An attacker with the ciphertext but no pairing key cannot recover STS credentials.
- STS limits credential lifetime; the role/permission is scoped to the bucket/prefix. The generated setup script uses a temporary `AliyunOSSFullAccess` attachment only during provisioning and detaches it.
- Per-PC provisioning isolates RAM users, roles, policies, AccessKeys and prefixes so one stolen AccessKey can be revoked independently; legacy mode shares one AccessKey. The Host records `pcName` and includes it in the AssumeRole session name for ActionTrail correlation.
- The Android app's HTML artifact preview is sandboxed without `allow-same-origin`, preventing artifact scripts from reading app storage/pairing keys. It can still run its own scripts and network requests.
- Credential JSON is stored in a mode-0600 file under `$DSH_HOME/dsh-oss-mobile`; the pairing key/state is also mode 0600.
- Pairing keys are shared by all phones for a device; there is no per-phone revocation list. Rotating the key invalidates all existing phones.

## 11. Failure modes and limits

- DSH/computer offline: Host stops refreshing STS/index; the phone becomes offline until the Host resumes and rewrites bootstrap. Pairing data survives.
- STS expiry: Host refreshes before expiry; app refreshes bootstrap near expiry or on 403.
- OSS request failures/network changes: UI keeps last known state, retries on the next poll, and shows error/toast states.
- Command delivery is not exactly-once across Host crashes: a command is deleted after execution; if the Host crashes before deletion, a retry may repeat a non-idempotent action. Command results are bounded to 30 in `index.json`.
- Only the newest 40 ordinary root sessions are synchronized; archived sessions are hidden. Subagent metadata is capped at 60 per root and 200 total rows, and child conversation payloads are loaded on demand. External task entries have no local child session; one-shot children are read-only; continuable children accept text-only follow-ups and Stop but not model/permission changes, attachments or queue steering.
- Artifact ingestion is capped at 1000 artifacts per session (`MAX_ARTIFACTS_PER_SESSION`) and each file at the configured `maxArtifactBytes` (1024 MiB by default); new files over 8 MiB use 4 MiB chunks while legacy single-object artifacts remain readable, and the phone displays all received artifacts with the latest 3 visible initially and an expand-all control.
- KaTeX supports common LaTeX math but not every package/environment (for example `multline` or `eqnarray`); rejected formulas fall back to literal TeX rather than being dropped. Very long math messages are rendered lazily, so off-screen formulas remain raw TeX until they approach the viewport.
- No in-app live camera QR scanner; no arbitrary queue edit/removal/fork; no goal editing; no inline timeline image preview.
- Multiple phones share the same pairing key and no per-device identity/revocation list exists.

## 12. Build, tests and release

- `cd dsh-oss-mobile && npm test` runs the Node test suite (crypto, timeline/privacy, subagent notices/catalog and lazy publication, continuation/stop and requestSession routing, new-session workspace/model selection, credential parsing/import, approval/question races including no-answerer fallback, error/retry/approval projections, queue, live, token usage, workspaces, commands, client settlement).
- `cd android && ./build.sh` requires JDK 11+ (JDK 17+ recommended), Android SDK Platform 37 and Build-Tools 37+; it writes `DSH-Mobile.apk`.
- The APK and a source archive are distributed through the repository; releases are created from tagged commits with the APK attached (`dist/DSH-Mobile.apk`).
- Plugin index publishing is documented in [MARKET.md](MARKET.md). DSH currently has no built-in central official marketplace; a custom plugin index is hosted and shared as a URL.
