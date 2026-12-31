# dsh-oss-mobile — DSH OSS Mobile

English | [中文](README.zh.md)

Requires DSH `>=0.3.0-0` (all 0.3.0 prereleases and newer, including the tested 0.3.0-rc.4, 0.4.0-rc.1 and 0.4.0-rc.2). DSH 0.1/0.2 are not officially supported or end-to-end verified.

A DSH Web Host bundle plus the Android app UI it serves through an Aliyun OSS bucket. All application payloads are end-to-end encrypted with AES-256-GCM; OSS is only the transport. The phone distribution path is the **Android APK** in the repository root (`dist/DSH-Mobile.apk` / GitHub Releases); the UI assets in `pwa/public/` are bundled into that APK.

## What it adds

- **DSH Settings → OSS Mobile Bridge**: an OSS configuration wizard (one-click credential JSON import, credential file, RoleArn, Bucket, Region, Endpoint, Prefix), a pairing QR code and link, live bridge status, and per-step connection tests (credentials → STS AssumeRole → List → Put/Get/Delete → CORS).
- **Android app UI**: pair by pasted link or QR image, switch between multiple computers, browse sessions grouped by DSH Workspaces (the same sections/order as the DSH Web sidebar, with an `未分组` section last; archived sessions are hidden), see each session's cumulative token usage and cache-hit rate (`累计 … tok · 缓存命中 …%`, matching DSH Web's per-session token total), collapse/expand groups, create a new session, follow the event-ordered timeline (user messages, Assistant replies and narration including text accompanying tool calls, collapsed aggregate process cards with failed tool codes/reasons, model retry cards, terminal turn-error cards, resolved approval records), answer approvals and questions, switch model and permission mode from composer icon controls, upload files with messages, use `/` Slash command candidates, preview presented artifacts (images, plain text/Markdown/JSON/code, and sandboxed HTML) with zoom controls and two-finger zoom, and download them. Pending approvals/questions from every session are shown in the session list, session view and new-session view, auto-scroll into view, and stay reachable from a jump button above the composer.
- **Live status and queue**: the list keeps the DSH Mobile topbar; inside a session the topbar is hidden, the connection indicator moves into the title row, and the sticky session header shows what the Agent is doing right now (`思考中…`, `生成回复中…`, `准备调用工具：…`, `正在执行工具：bash`), using only the phase and tool names — never raw reasoning text or tool arguments. Messages sent while a turn is running appear in a `排队中` panel on the phone with text/files and a `立即发送` button that moves the queued item into the current turn (DSH queue `steer`). Once steered, the item moves to a separate `已加入当前轮` group marked `待下一步` until the next step starts.

## Plugin index (Discover)

DSH 0.4.0-rc.2 has no built-in central/official marketplace; its experimental **Custom plugin indexes** bundle adds a **Discover** tab where users add index source URLs. This repository publishes:

```text
https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json
```

Open **Plugins**, enable **Custom plugin indexes** under **Experimental plugins**, then **Discover → Add index source** and paste the URL. The index installs `dsh-oss-mobile` from a pinned Git commit in this repository (no npm publication is required). See the repository's `docs/MARKET.md` / `docs/MARKET.zh.md` for publishing and update details.

## Usage

1. Provision Aliyun. The easiest path is `scripts/aliyun-oneclick.sh --pc-name <pc-name>` from the repository in Aliyun Cloud Shell, run once per computer with a distinct PC name. It creates an independent RAM user/role/policies and AccessKey for that computer, defaults the prefix to `dsh-oss-mobile/<pc-name>`, and prints a JSON credential block. Without `--pc-name` it keeps the legacy shared names for a single deployment. Optional `--allowed-ip <ip/cidr>` restricts `sts:AssumeRole` for that profile and prints the console-only AccessKey network restriction steps; use the computer's stable public egress IP/CIDR because network changes can cause AssumeRole to be denied. Re-running skips existing RAM users, roles, policies and attachments unless `--update-existing` is passed; if the user already has an AccessKey, it skips AccessKey/Bucket setup and exits successfully unless `--new-access-key` is passed or an old key is deleted.
2. Install this directory as a DSH bundle (Plugins → Add plugin, or `plugin_manager` `install_bundle` with the package directory).
3. Open **Settings → OSS Mobile Bridge**, paste that computer's Cloud Shell JSON into **One-click credential JSON**, and press **Save and apply**. Each computer must use its own JSON. The plugin writes it to `$DSH_HOME/dsh-oss-mobile/credential.json` (mode `0600`), fills in RoleArn/Bucket/Region/Endpoint/Prefix, and records `pcName`. Manual entry is still possible: fill in the credential file path (text or JSON), RoleArn, Bucket, Region and Prefix; leave Endpoint empty to derive `oss-<region>.aliyuncs.com`.
4. Press **Test connection**. The CORS step accepts a rule allowing `*` or the Android app's virtual origin `https://appassets.local` (the one-click script configures `*`).
5. Build/download the Android APK (repository `dist/DSH-Mobile.apk` or GitHub Releases) and install it on the phone. In the app, paste the pairing link from Settings or choose a QR image. The app talks directly to OSS; no phone web/LAN server is needed.

## Protocol and security

- **Pairing key**: 32 random bytes, shown only inside the pairing QR/link. It is the AES-256-GCM key for every object; losing it is equivalent to losing the pairing.
- **Per-computer credentials**: `--pc-name` creates an independent RAM user, role, policies, AccessKey and prefix (default `dsh-oss-mobile/<pc-name>`) for one computer, so a leaked AccessKey can be revoked without affecting the other computers. The Host stores the profile name, shows it in Settings, and includes it in the AssumeRole session name for audit logs. Without `--pc-name` the legacy mode shares one AccessKey across computers. Alibaba Cloud currently exposes permanent-AccessKey network restriction only in the RAM console; `--allowed-ip` adds an `acs:SourceIp` condition to `sts:AssumeRole` and prints the console steps.
- **Public object**: only `<prefix>/<deviceId>/bootstrap.json` is public-read. It is an AES-256-GCM envelope containing the current short-lived STS credentials, bucket/endpoint/prefix and device metadata. The bucket itself stays private.
- **STS**: the Host calls `AssumeRole` with the RAM credentials from the credential file using `stsDurationHours` (default 12h; range 0.25–12h, matching Aliyun's 43200s limit), caches the credentials and refreshes them when less than 15 minutes remain (and rewrites the bootstrap object). Aliyun caps actual validity at the RAM role `MaxSessionDuration` (3600–43200s); set the role max to 43200s for the longest supported session. The app refreshes from the public bootstrap object when its credentials are near expiry or a request returns 403.
- **State sync with ETags**: the Host writes `index.json` and per-session `sessions/<id>.json` only when their plaintext content changes; the app sends `If-None-Match` and receives `304` when nothing changed. Session objects are fetched lazily and only when the ETag in the index changes.
- **Commands**: the app writes encrypted write-once objects under `commands/<time-id>.json`; the Host lists, decrypts, executes, records a bounded result entry in the index, and deletes the command. Command AAD is bound to the command id; state/artifact AADs are bound to their object identity.
- **Approvals and questions**: the Host plugin listens for `approval/request` and `user-questions/request` across all agent scopes and prepends its answerer to both waterfalls. It publishes each pending request both with its session and in a top-level index list, so requests from hidden, archived or subagent sessions remain visible on the phone. It races the phone answer against the local DSH UI chain. A local chain with no desktop answerer (`unavailable` for approvals, `NO_PROVIDER` for questions) no longer settles the request immediately; the phone can still answer. Whichever side answers first wins; when the phone wins, the Host pushes a short-lived resolution record that the DSH Client plugin polls to settle the local pending card so the computer-side UI disappears. Duplicate answers are rejected.
- **Never uploaded to the phone**: single tool arguments, tool result contents, raw reasoning/thinking text. Assistant narration text that accompanies tool calls is uploaded so queued/steered answers remain visible on the phone. Process cards carry step count, tool-call count, thinking segment count/character count, duration, per-tool call counts, plus tool failure codes and user-facing reasons (never tool result contents). Approval history carries the user-facing tool name and reason. User messages and final Assistant text are uploaded as required.
- **Artifacts**: files declared through the `present` tool (`deliverables/presented`) are read on the Host, AES-256-GCM encrypted, uploaded under `artifacts/<id>`, and listed in the session with preview and download actions. Images render in an `<img>`, text/Markdown/JSON/code render in the app, and HTML renders in a sandboxed iframe without `allow-same-origin` so artifact scripts cannot access app storage or pairing keys. HTML files up to 3 MiB render in the sandboxed preview; larger HTML files show an explicit “不支持预览” notice (never a truncated/half-broken page). Text/code previews are capped at 512 KiB with a truncation notice; download always gives the complete file. Image/text/HTML previews support 25%-step zoom controls, reset, and two-finger pinch.
- **Uploads**: files chosen on the phone are encrypted and uploaded under `uploads/<id>`; the Host decrypts them, stages them through DSH's `fileUploads` service, attaches them to the outgoing prompt, and deletes the intermediate object.

## Layout

- `index.js` — Host plugin entry, routes and event wiring.
- `lib/` — bridge runtime, timeline projection, STS/OSS client, crypto, credentials/state, QR.
- `client.js` — DSH Web Client plugin: settings page and local pending-UI settlement.
- `pwa/public/` — UI source bundled into the Android APK at build time.
- `pwa/bin.mjs` — optional developer preview server only; not needed by the Android app and not a phone distribution path.
- `docs/DETAIL.md`, `docs/DETAIL.zh.md` and `docs/preview.svg` — localized plugin detail documents and the single shared feature illustration shown in the DSH plugin details page.
- `../android/` — Android WebView wrapper and build script producing `DSH-Mobile.apk`.
- `../scripts/aliyun-oneclick.sh` — Cloud Shell one-shot provisioner (RAM role/policies + AccessKey + bucket + CORS).
- `vendor/`, `pwa/public/vendor/` — Apache-2.0 `qrcode-generator`, `jsQR`, and MIT `@noble/ciphers` / `@noble/hashes` fallback implementations; licenses are kept beside them.

## Limitations

- The phone app is the Android APK; the UI is not a supported phone-web deployment path (the developer preview server in `pwa/bin.mjs` exists only for local UI debugging).
- QR pairing accepts a pasted link or a QR image picked through the Android file chooser; there is no in-app live camera scanner.
- The bucket must allow the required CORS rule (the one-click script configures `*`); the connection test reports missing rules but does not modify bucket configuration.
- Only ordinary (non-subagent) sessions are listed, the newest 40 sessions are synchronized, archived sessions are hidden to match the default DSH Web view, and blank sessions are hidden until they run. Grouping follows the Host Workspace registry order; the DSH Web workspace-tree mode is not replicated on the phone. The phone's “新会话” flow sends the first message in one step, so the new session appears once that message creates it.
- Old content-addressed artifact objects whose source file changed are not garbage-collected automatically.
- Continued/timed-out `ask_user_question` cards that outlive their request are not offered to the phone; active approval/question requests are.
- Goal display is read-only; creating or editing goals, arbitrary queue edits/removal, and forking are not exposed on the phone. New conversations can be started from the phone; normal sends are queued, while `立即发送` steers an existing queued item into the current running turn.
- Assistant replies render a safe Markdown subset (headings, lists, tables, fenced/inline code, emphasis, and http(s) links; non-web link targets are shown as text). Artifacts come from the `present` tool; inline image previews are not rendered in the timeline.
- Bridge settings and the pairing key live in `$DSH_HOME/dsh-oss-mobile/state.json` (mode 0600), not in the profile patch.
