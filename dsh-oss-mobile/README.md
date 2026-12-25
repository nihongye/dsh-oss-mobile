# dsh-oss-mobile — DSH OSS Mobile

A DSH Web Host bundle plus a phone PWA that connect a computer running DSH to a phone through an Aliyun OSS bucket. All application payloads are end-to-end encrypted with AES-256-GCM; OSS is only the transport.

## What it adds

- **DSH Settings → OSS 手机桥** (`设置 → OSS 手机桥`): an OSS configuration wizard (credential file, RoleArn, Bucket, Region, Endpoint, Prefix), a pairing QR code and link, live bridge status, and per-step connection tests (credentials → STS AssumeRole → List → Put/Get/Delete → CORS).
- **Phone PWA**: pair by QR photo/paste, switch between multiple computers, browse sessions grouped by DSH Workspaces (the same sections/order as the DSH Web sidebar, with an `未分组` section last; archived sessions are hidden), see each session's cumulative token usage and cache-hit rate (`累计 … tok · 缓存命中 …%`, matching DSH Web's per-session token total), collapse/expand groups, create a new session, follow the event-ordered timeline (user messages, Assistant replies and narration including text accompanying tool calls, collapsed aggregate process cards), answer approvals and questions, switch model and permission mode, upload files with messages, use `/` Slash command candidates, preview presented artifacts (images, plain text/Markdown/JSON/code, and sandboxed HTML) with zoom controls and two-finger zoom, and download them. Pending approvals/questions auto-scroll into view and stay reachable from a jump button above the composer.
- **Live status and queue**: the list keeps the DSH Mobile topbar; inside a session the topbar is hidden, the connection indicator moves into the title row, and the session list plus sticky session header show what the Agent is doing right now (`思考中…`, `生成回复中…`, `准备调用工具：…`, `正在执行工具：bash`), using only the phase and tool names — never raw reasoning text or tool arguments. Messages sent while a turn is running appear in a `排队中` panel on the phone with text/files and a `立即发送` button that moves the queued item into the current turn (DSH queue `steer`). Once steered, the item moves to a separate `已加入当前轮` group marked `待下一步` until the next step starts. This applies to queued messages sent from either the computer or the phone.
- **`dsh-oss-mobile` CLI**: serves the PWA over the LAN (`npx dsh-oss-mobile --port 4173`).

## Usage

1. Provision Aliyun. The easiest path is `scripts/aliyun-oneclick.sh` from the repository in Aliyun Cloud Shell; it creates the RAM user/role/policies, AccessKey, private Bucket and CORS, and prints a JSON credential block.
2. Install this directory as a DSH bundle (Plugins → Add plugin, or `plugin_manager` `install_bundle` with the package directory).
3. Open **Settings → OSS 手机桥**, paste the Cloud Shell JSON into **一键凭证 JSON**, and press **Save and apply**. The plugin writes it to `$DSH_HOME/dsh-oss-mobile/credential.json` (mode `0600`) and fills in RoleArn/Bucket/Region/Endpoint/Prefix. Manual entry is still possible: fill in the credential file path (text or JSON), RoleArn, Bucket, Region and Prefix; leave Endpoint empty to derive `oss-<region>.aliyuncs.com`.
4. Press **Test connection**. The CORS step requires a bucket CORS rule that allows the PWA origin (or `*`), `GET`/`PUT`/`DELETE`, request headers, and exposes `ETag`.
4. On the computer, serve the phone page:

   ```sh
   npx dsh-oss-mobile --port 4173
   # from a checkout: node pwa/bin.mjs --port 4173
   ```

   Add `--tls-cert cert.pem --tls-key key.pem` for HTTPS (needed for live camera QR scanning and installable PWA on phones; plain LAN HTTP uses photo-based QR scanning and still works because a pure-JS crypto fallback is bundled).
5. On the phone, open `http://<LAN-IP>:4173/` (or the HTTPS URL), then scan the QR code shown in the settings page with **扫码/选择二维码图片**, or paste the pairing link / open the QR link. Multiple computers stay in the device sheet and can be switched at any time.

## Protocol and security

- **Pairing key**: 32 random bytes, shown only inside the pairing QR/link. It is the AES-256-GCM key for every object; losing it is equivalent to losing the pairing.
- **Public object**: only `<prefix>/<deviceId>/bootstrap.json` is public-read. It is an AES-256-GCM envelope containing the current short-lived STS credentials, bucket/endpoint/prefix and device metadata. The bucket itself stays private.
- **STS**: the Host calls `AssumeRole` with the RAM credentials from the credential file, caches the credentials and refreshes them before expiry (and rewrites the bootstrap object). The phone refreshes from the public bootstrap object when its credentials are near expiry or a request returns 403.
- **State sync with ETags**: the Host writes `index.json` and per-session `sessions/<id>.json` only when their plaintext content changes; the phone sends `If-None-Match` and receives `304` when nothing changed. Session objects are fetched lazily and only when the ETag in the index changes.
- **Commands**: the phone writes encrypted write-once objects under `commands/<time-id>.json`; the Host lists, decrypts, executes, records a bounded result entry in the index, and deletes the command. Command AAD is bound to the command id; state/artifact AADs are bound to their object identity.
- **Approvals and questions**: the Host plugin prepends a listener to the `approval/request` and `user-questions/request` waterfalls. It publishes the pending request in the encrypted index and races the phone answer against the local DSH UI chain. Whichever answers first wins; when the phone wins, the Host pushes a short-lived resolution record that the DSH Client plugin polls to settle the local pending card so the computer-side UI disappears. Duplicate answers are rejected.
- **Never uploaded to the phone**: single tool arguments, tool result contents, raw reasoning/thinking text. Assistant narration text that accompanies tool calls is uploaded so queued/steered answers remain visible on the phone; tool metadata stays aggregate-only. Process cards only carry step count, tool-call count, thinking segment count/character count, duration, and per-tool call counts. User messages and final Assistant text are uploaded as required.
- **Artifacts**: files declared through the `present` tool (`deliverables/presented`) are read on the Host, AES-256-GCM encrypted, uploaded under `artifacts/<id>`, and listed in the session with preview and download actions. Images render in an `<img>`, text/Markdown/JSON/code render in the app (Markdown is sanitized by the existing safe renderer; JSON is pretty-printed), and HTML renders in a sandboxed iframe without `allow-same-origin` so artifact scripts cannot access app storage or pairing keys. HTML files up to 3 MiB render in the sandboxed preview; larger HTML files show an explicit “不支持预览” notice (never a truncated/half-broken page). Text/code previews are capped at 512 KiB with a truncation notice; download always gives the complete file.
- **Uploads**: files chosen on the phone are encrypted and uploaded under `uploads/<id>`; the Host decrypts them, stages them through DSH's `fileUploads` service, attaches them to the outgoing prompt, and deletes the intermediate object.

## Layout

- `index.js` — Host plugin entry, routes and event wiring.
- `lib/` — bridge runtime, timeline projection, STS/OSS client, crypto, credentials/state, QR.
- `client.js` — DSH Web Client plugin: settings page and local pending-UI settlement.
- `pwa/bin.mjs` — LAN static server (`dsh-oss-mobile` bin).
- `pwa/public/` — phone PWA (no build step).
- `../scripts/aliyun-oneclick.sh` — Cloud Shell one-shot provisioner (RAM role/policies + AccessKey + bucket + CORS).
- `vendor/`, `pwa/public/vendor/` — Apache-2.0 `qrcode-generator`, `jsQR`, and MIT `@noble/ciphers` / `@noble/hashes` fallback implementations; licenses are kept beside them.

## Limitations

- Phone pairing needs the PWA server reachable on the LAN; `npx` requires the package to be published or run from a packed tarball (`npm pack` then `npx ./dsh-oss-mobile-0.1.0.tgz`), or from this checkout (`node pwa/bin.mjs`).
- Live camera QR scanning and Service Worker installation require a secure context (HTTPS or localhost). On plain LAN HTTP, scan a QR photo or paste the link, and use “Add to Home screen”. HTTPS can be enabled with `--tls-cert/--tls-key`; a self-signed certificate must be accepted on the phone before the Service Worker can install.
- The bucket must already allow the required CORS rule; the connection test reports missing rules but does not modify bucket configuration.
- Only ordinary (non-subagent) sessions are listed, the newest 40 sessions are synchronized, archived sessions are hidden to match the default DSH Web view, and blank sessions are hidden until they run. Grouping follows the Host Workspace registry order (`dsh-oss-mobile` exposes workspaces plus the ungrouped remainder); the DSH Web workspace-tree mode is not replicated on the phone. The phone's “新会话” flow sends the first message in one step, so the new session appears once that message creates it.
- Old content-addressed artifact objects whose source file changed are not garbage-collected automatically.
- Continued/timed-out `ask_user_question` cards that outlive their request are not offered to the phone; active approval/question requests are.
- Goal display is read-only; creating or editing goals, arbitrary queue edits/removal, and forking are not exposed on the phone. New conversations can be started from the phone; normal sends are queued, while `立即发送` steers an existing queued item into the current running turn.
- Assistant replies render a safe Markdown subset (headings, lists, tables, fenced/inline code, emphasis, and http(s) links; non-web link targets are shown as text). Artifacts come from the `present` tool; inline image previews are not rendered.
- Bridge settings and the pairing key live in `$DSH_HOME/dsh-oss-mobile/state.json` (mode 0600), not in the profile patch.
