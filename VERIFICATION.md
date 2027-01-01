# DSH OSS Mobile — Verification Summary

English | [中文](VERIFICATION.zh.md)

Last updated: 2027-01-01

This is a sanitized technical verification summary. It intentionally omits local paths, account identifiers, bucket names, device IDs, pairing keys and private session content.

## Components

- **Host bundle**: `dsh-oss-mobile` — DSH Web Host plugin with settings page (`OSS Mobile Bridge`), pairing link/QR, bridge runtime, STS/OSS transport, per-computer `pcName` profile and audit RoleSessionName, timeline projection (errors, retries, approvals, tool failures, parent subagent notices), subagent catalog metadata with lazy child payloads, per-session subagent listing/continuation controls, approvals/questions with a top-level pending list, queue and live-phase publication, latest-activity session ordering fields, artifact update-time metadata, and new-session Workspace/model selection.
- **Android app**: `android/` — a WebView activity that bundles the UI assets from `dsh-oss-mobile/pwa/public/` and targets Android API 37 (minSdk 24). It is the supported phone distribution; `pwa/bin.mjs` is a developer preview server only. Latest build: v1.14 (versionCode 15).
- **Provisioner**: `scripts/aliyun-oneclick.sh` — Aliyun Cloud Shell one-shot setup for the RAM user, role, policies, AccessKey, private Bucket and CORS; `--pc-name` creates per-computer identities/prefixes, and `--allowed-ip` optionally restricts `sts:AssumeRole`.
- **Plugin index**: `market/index.json` — format-1 DSH custom plugin index for the Discover tab; `scripts/make-market-index.mjs` regenerates it from the package manifest and icon.

## Verified behavior

1. **Unit tests**: 39 tests pass via `npm test`, covering:
   - AES-256-GCM JSON/binary envelopes and AAD binding;
   - event-ordered timeline and aggregate process cards without leaking raw reasoning, tool arguments or tool results;
   - Assistant narration accompanying tool calls is preserved without leaking reasoning/tool arguments;
   - parent subagent `subagent-settled` and `agent-message` notices keep stop reason, sender id, safe summary/closing text and supported stop-reason normalization; subagent catalog/descriptor extraction keeps only safe discovery fields;
   - published subagent metadata includes direct children, root/parent linkage, timing, modes, external leaves and child pending titles; child conversation bodies are absent until `requestSession` marks the child requested, then uploaded with an ETag;
   - artifact sync adds the host file's update time (`updatedAt`) while keeping the content-addressed artifact payload free of file bytes or extra descriptions;
   - default artifact limits allow 100 files per session and 128 MiB per file;
   - text/JSON credential file parsing and one-click JSON import/backfill with dummy fixture data, including per-PC `pcName` normalization and `RoleSessionName` construction;
   - approval/question races (phone answer wins, pushes one resolution and settles the local pending UI), including races where the local chain has no answerer (`unavailable`/`NO_PROVIDER`) and must keep waiting for the phone;
   - resolved approval records, tool failure metadata, model retry cards and terminal turn errors are projected without leaking tool payloads, and provider AUTH diagnostics are redacted;
   - the published index carries a top-level pending list even when the requesting session is hidden from the phone's session list;
   - command dispatch (send/new session/slash command/upload, new-session workspace/model, subagent `send`/`cancel` routing through DSH's subagent service and root restore, non-resumable/file rejection, `requestSession`, answer duplicates rejected, model/permission, `steerQueued`), queue extraction and assistant-stream phase tracking;
   - cumulative token usage buckets and cache-hit percentage match DSH Web (including assistant attempts and retry replacement);
   - Workspace registry order, membership, archived and pinned identities for phone grouping;
   - STS duration default of 12 hours and clamping to the Aliyun 0.25–12 hour range;
   - the pairing link targets the Android app origin and carries the encrypted-OSS bootstrap payload.

   The Cloud Shell provisioner `scripts/aliyun-oneclick.sh` was syntax-checked and dry-run tested in both legacy mode and per-PC mode (custom prefix/base names and invalid PC/IP rejection). Its full per-PC flow was exercised with a mocked `aliyun` CLI (RAM user/role/policy/role-key creation, `MaxSessionDuration=43200`, temporary OSS policy attach/detach, JSON output including `pcName` and per-PC prefix); the generated `sts:AssumeRole` policy document contained the `IpAddress`/`acs:SourceIp` condition. A mocked re-run with an existing user/role/policies/attachments and an existing AccessKey made no mutating RAM calls and exited 0. The pip helper has bounded retries with an Aliyun PyPI mirror fallback, and the temporary `AliyunOSSFullAccess` permission is attached only after `oss2` is available. OSS setup was skipped because the mock environment had no `oss2`. Live RAM provisioning was not run against the test account because the existing runtime RAM user intentionally lacks RAM administrator permissions. The permanent-AccessKey network restriction is console-only in the current Alibaba Cloud docs, so the script validates and prints that step rather than calling an API.

2. **Aliyun STS + OSS protocol**:
   - STS `AssumeRole` with a private bucket; bootstrap object public-read and all other objects private;
   - the configured STS duration is requested (`stsDurationHours`, default 12h, range 0.25–12h); Aliyun caps the actual session at the role's `MaxSessionDuration`;
   - encrypted bootstrap refresh and conditional index/session GETs (200/304);
   - artifact encryption/upload/download;
   - CORS preflight and missing-rule reporting in the connection wizard.

3. **DSH compatibility**:
   - the bundle runs on DSH `0.4.0-rc.2` (current Host) and was previously verified on `0.4.0-rc.1` and `0.3.0-rc.4`;
   - `engines.dsh` is `>=0.3.0-0`, so DSH's semver check (with prereleases included) accepts 0.3.0 prereleases, 0.3.x, 0.4.x and newer;
   - DSH 0.1/0.2 are not officially supported or end-to-end verified. Static inspection of 0.1.7-rc.2 and 0.2.3-alpha.4 found the referenced service methods, but that is not a runtime guarantee.
   - on the current Host, publish produced 23 root sessions and 78 subagent metadata rows; one root exposed 54 direct children, with child payload ETags absent until requested. A phone-style `requestSession` command caused the Host to upload the requested child payload and publish its ETag within about 2 seconds, and recorded a successful command result. Artifact entries published file sizes and host file update times.

4. **Phone UI** (bundled Android assets; rendering behaviors also checked in desktop Chromium at a mobile viewport):
   - pairing by pasted link and QR image; multiple device switching; reload retains pairing;
   - session list defaults to latest conversation activity (`lastActivityAt`, pinned sessions first) and can switch to a non-recent Workspace-grouped view in desktop registry order (ungrouped last, archived hidden);
   - list view keeps the topbar; entering a session/new-session view hides it and moves the green online indicator into the title row; compact two-row sticky header (title/time row + one-line horizontally scrollable badges row);
   - cumulative token usage and cache-hit rate displayed in session cards and the session header;
   - event timeline including Assistant narration, safe Markdown subset, collapsed process cards with failed tool codes/reasons, model retry cards, terminal turn-error cards and resolved approval records, plus live phase (`thinking`, generating, preparing/executing tool with tool names only);
   - model, permission and attach controls are compact icon buttons in the same row as send/stop; model/permission sheets read the live current state;
   - queued message display with `立即发送`; `steerQueued` moves the item into the already-steering group;
   - new-session creation from the phone with selectable existing Workspace and model/effort, slash-command candidates, file attachments and uploads, approvals/questions answered from the phone;
   - parent-session subagent section with count/status/mode/timing/token badges, expandable group and lazy child loading; parent settled/relay notice cards expand and offer `打开子会话`; a continuable child view hides model/permission/attach controls, shows a text-only follow-up composer and Stop, and returns to the parent; one-shot/external entries are read-only or metadata-only;
   - pending approvals/questions come from the top-level index and are rendered in the session list, session view and new-session view, with the originating session named for cross-session requests;
   - artifact preview for images, text/Markdown/JSON/code and sandboxed HTML (no `allow-same-origin`), with 25%-step zoom controls (up to 400%), reset and two-finger pinch; HTML over 3 MiB shows an explicit unsupported notice; text previews truncate at 512 KiB with a notice; downloads are always complete;
   - offline LaTeX math via bundled KaTeX 0.18.7: inline `\(...\)`/`$...$`, display `\[...\]`/`$$...$$`, fenced `math` blocks and `equation`/`align`/`gather` environments; `\Sha`/`\Br` macros, bare-`#` escaping, currency/code-span exclusion, and lazy `IntersectionObserver` rendering (800px margin);
   - a single compact floating `↕ 导航` button (about 64×40px) above the composer opens one navigation sheet with `顶部`/`产物` shortcuts and the round/user-message list; the list shows each user round with time, excerpt, assistant count and process count, and selecting one scrolls that user message below the sticky header and briefly highlights it. Artifacts are sorted by update time, display the latest 3 by default, and expand to all; rows stay single-line (58px high) and show `size · 更新 HH:mm` with the full timestamp in the title;
   - composer is persistent and outside the content render root; background polling uses a content signature so focus, text and DOM identity survive updates;
   - preview DOM survives background polling and can be closed/reopened.
   - a headless Chromium harness loaded the updated mobile source with synthetic state and verified rendering of error, retry, AUTH-redaction, approval-record, tool-failure and global pending cards in session/list/new-session views with no page errors.
   - a second Chromium harness used the real encrypted index/session fixtures through mocked OSS endpoints and verified: default latest-activity ordering, list/grouped toggle, a parent with 39 rendered direct subagent rows, expandable parent notice, `requestSession` then on-demand child timeline load, child follow-up command payload, back-to-parent navigation, and a new-session Workspace/model command payload; no page errors.
   - a third Chromium harness used the current real session (80 user rounds and two APK artifacts) and verified: the navigation bar sits above the composer, `顶部` returns to scrollY 0, `产物` places the artifact section above the navigation bar, the round sheet lists all 80 rounds, jumping to round 40 scrolls the user message below the sticky header, and both artifact rows show size plus update time at the unchanged 58px row height; no page errors.
   - a fourth Chromium harness opened the real “recent major math theory breakthrough” session: the page parser recognized all 3522 inline and 120 display formulas, opened with 11 formulas rendered near the bottom and 3631 pending, then jumping to a middle round rendered 649 KaTeX formulas with 0 fallbacks and the `\Sha` glyph present. A synthetic fixture verified `\(...\)`, `$...$`, `\[...\]`, `$$...$$`, fenced math, `align*`/`equation*`, table/list math, bare-`#`/`\Sha`/`\Br`, literal currency `$5 and $10`, escaped `\$20`, and code-span `\(x\)`; all 9 formulas rendered, 0 fallbacks, and no page errors.
   - a fifth Chromium harness used a synthetic session with 5 artifacts in scrambled order and verified: the default list shows only the newest 3 in descending update-time order, the compact toggle expands to all 5 in the same order and collapses again, rows remain 58px high, the floating navigation button is about 64×40px and sits above the composer, its sheet offers `顶部`/`产物` shortcuts and all 5 rounds, `顶部` returns to scrollY 0, `产物` places the artifact section above the composer, and selecting round 3 scrolls that user message below the sticky header; no page errors.

5. **Android shell**:
   - targets API 37 (minSdk 24), installs and launches on an Android 17 device;
   - v1.14 (versionCode 15 / versionName 1.14) was built from the updated assets; `aapt2` metadata and bundled `app.js`/`styles.css`/KaTeX hashes match the current sources; its signing certificate SHA-256 matches v1.10 (`e98c1ecd407a2dc9243b421d789e5952ed9417e4476ed0c0f5caa1af736742a4`), and no Android device was attached for an install test of this build;
   - loads bundled assets from the virtual HTTPS origin `https://appassets.local`, avoiding dependency on any host web server;
   - edge-to-edge insets handled; file picker and artifact download bridge verified structurally;
   - asset responses are non-cacheable at the WebView layer so an APK update brings the latest UI assets.

6. **Plugin index**:
   - `market/index.json` is validated with DSH's `@deepseek-ai/dsh-plugin-market-index` parser and install-target API; the icon is an inline SVG data URL and the version source is a pinned Git commit;
   - the Git install spec derived from the index was installed with pnpm 12.23 in a clean temporary project, yielding `dsh-oss-mobile` 0.3.3 with the packaged detail docs and Chinese README;
   - the index URL is served from GitHub raw over HTTPS with HTTP 200; adding the index in a DSH Discover tab and installing through that UI is left as a manual user step and has not been exercised end-to-end in this verification.

## Not verified / limitations

- No central official DSH marketplace exists in the installed DSH 0.4.0-rc.2; publishing means hosting a custom index source and sharing its URL.
- Installing this bundle through the Discover UI has not been exercised end-to-end; the package's Git install spec has been verified with pnpm, and no npm package has been published.
- Live in-app camera QR scanning is not implemented; QR pairing uses a pasted link or an image picked through the Android file chooser.
- Multi-computer switching was verified against a second snapshot bridge, not two simultaneously running Host processes.
- Per-computer mode still uses a long-lived RAM AccessKey on each computer (the official fallback when no OIDC IdP is available locally); it reduces blast radius and enables per-PC revocation but does not eliminate the AK. Legacy mode shares one AccessKey. Alibaba Cloud's permanent-AccessKey network restriction is console-only; `--allowed-ip` adds an `acs:SourceIp` condition to `sts:AssumeRole` and prints the console step, but live Aliyun policy behavior was not exercised against the test account.
- Bucket CORS must pre-exist; the wizard tests it but does not modify bucket policy.
- Goal editing, arbitrary queue edits/removal, and forking are intentionally not exposed on the phone.
- Subagent metadata is capped at 60 per root and 200 total rows; child conversation bodies are loaded only after the phone opens them. Child model/permission changes, attachments, queue steering and external task opening are not exposed; a continuable child's root session is restored by the Host before a follow-up prompt.
- KaTeX supports common LaTeX math but not every package/environment (for example `multline` or `eqnarray`); rejected formulas fall back to literal TeX rather than being dropped. Very long math messages are rendered lazily, so off-screen formulas remain raw TeX until they approach the viewport.
- The Host uploads at most 100 artifacts per session and reads files up to the configured `maxArtifactBytes` (128 MiB by default); the phone shows all received artifacts, with the latest 3 visible initially and expand-all available.
- Android builds need a local Android SDK and JDK; the APK is distributed in `dist/DSH-Mobile.apk` and via GitHub Releases, not through npm.
