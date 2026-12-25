# DSH OSS Mobile — Verification Summary

Last updated: 2026-12-25

This is a sanitized technical verification summary. It intentionally omits local paths, account identifiers, bucket names, device IDs, pairing keys and private session content.

## Components

- **Host bundle**: `dsh-oss-mobile` — DSH Web Host plugin with settings page (`OSS 手机桥`), QR/pairing, bridge runtime, STS/OSS transport, timeline projection, approvals/questions, queue and live-phase publication.
- **Phone PWA**: no build step; served by `pwa/bin.mjs` (also exposed as the `dsh-oss-mobile` bin).
- **Android wrapper**: `android/` — a minimal WebView activity that bundles the PWA assets and targets Android API 37 (minSdk 24).

## Verified behavior

1. **Unit tests**: 22 tests pass via `npm test`, covering:
   - AES-256-GCM JSON/binary envelopes and AAD binding;
   - event-ordered timeline and aggregate process cards without leaking raw reasoning, tool arguments or tool results;
   - text/JSON credential file parsing with dummy fixture data;
   - approval/question races (phone answer wins and settles local UI);
   - queue extraction, queued-send paths and `steerQueued`;
   - assistant-stream phase tracking;
   - command dispatch and settings-client pending-UI settlement;
   - Assistant narration accompanying tool calls is preserved without leaking reasoning/tool arguments;
   - Workspace registry order, membership, archived and pinned identities are projected for phone grouping;
   - cumulative token usage buckets and cache-hit percentage match DSH Web (including assistant attempts and retry replacement);
   - pasted one-click credential JSON is accepted, normalized, stored as a mode-0600 file, and backfills RoleArn/Bucket/Region/Endpoint/Prefix.

   The Cloud Shell provisioner `scripts/aliyun-oneclick.sh` was syntax-checked, dry-run tested, and its full flow exercised with mocked `aliyun`/`oss2` commands (RAM user/role/policy/role-key creation, temporary OSS policy attach/detach, Bucket/CORS path, JSON output). Live RAM provisioning was not run against the test account because the existing runtime RAM user intentionally lacks RAM administrator permissions.

2. **Aliyun STS + OSS protocol**:
   - STS AssumeRole with a private bucket; bootstrap object public-read and all other objects private;
   - encrypted bootstrap refresh and conditional index/session GETs (200/304);
   - artifact encryption/upload/download;
   - CORS preflight and missing-rule reporting in the connection wizard.

3. **Phone PWA end-to-end** (desktop Chromium, mobile viewport, including the pure-JS crypto fallback):
   - pairing by pasted link and QR image; multiple device switching; reload retains pairing;
   - session list, event timeline, process card collapse/expand, safe Markdown rendering;
   - slash-command candidates and command execution; file attachments and uploads;
   - new-session creation from the phone;
   - approval and question cards answered from the phone, with local pending UI settlement;
   - session list grouped by Workspace in the desktop registry order, with ungrouped sessions last, archived sessions hidden, and collapsible group headers;
   - the list view keeps the topbar; entering a session/new-session view hides it and moves the green online/offline indicator into the title row, with the compact two-row header pinned at top 0 while scrolling (title/time row + one-line horizontally scrollable badges row);
   - model, permission and attach controls are compact icon buttons sharing one row with send/stop (matching the desktop composer tool row); tapping the model/permission icon opens an option sheet that shows the real current model/effort/permission (checkmark + “当前：…” line) from live session metadata, with no stale controls left in the session panel;
   - cumulative token usage and cache-hit rate displayed in session cards and the session header, matching the desktop UsagePill aggregate;
   - queued message display with `立即发送`; steering moves the item into the already-steering group;
   - live phase display (`thinking`, generating, preparing tool, executing tool) with tool names only;
   - Assistant narration that accompanies tool calls is visible in the phone timeline (verified against a real steered answer), while tool arguments and reasoning remain absent;
   - artifact download and Service Worker/offline shell under HTTPS;
   - artifact preview: Markdown, CSV/text, SVG and PNG images, and a 752 KiB HTML artifact rendered in a sandboxed (no same-origin) iframe; preview DOM survived background polling and all previews could be closed and reopened. HTML previews over 3 MiB show an explicit unsupported message instead of a truncated page.
   - preview zoom controls (25% steps, reset, up to 400%) plus two-finger pinch: image zoomed to 150% became horizontally scrollable, HTML/text content zoomed with `zoom` and retained zoom across polling; zoom bar is present for image/text/HTML previews.

4. **Android shell**:
   - targets API 37 (minSdk 24), installs and launches on an Android 17 device;
   - loads bundled assets from a virtual HTTPS origin, avoiding dependency on the host PWA server;
   - edge-to-edge insets handled; file picker and artifact download bridge verified structurally;
   - asset responses are non-cacheable at the WebView layer so an APK update always brings the latest PWA JS/CSS.

5. **Rendering/update behavior**:
   - the composer is persistent and outside the main content render root;
   - background polling updates the session view using a content signature, avoiding timeline DOM replacement when only live status or relative timestamps change;
   - automated tests confirmed input focus, text and DOM node identity are preserved while index updates arrive;
   - queued-message updates appear in the current session without leaving and re-entering it.

## Not verified / limitations

- Live camera QR scanning was exercised only via QR image upload; HTTPS is required for camera access on phones.
- Publishing to npm has not been done; running from a checkout or a packed tarball is supported.
- Multi-computer switching was verified against a second snapshot bridge, not two simultaneously running Host processes.
- Bucket CORS must pre-exist; the wizard tests it but does not modify bucket policy.
- Goal editing, arbitrary queue edits/removal, and forking are intentionally not exposed on the phone.
- Android builds need a local Android SDK and JDK; the APK is not distributed in this repository.
