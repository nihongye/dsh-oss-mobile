# DSH OSS Mobile

English | [中文](README.zh.md)

A DSH Web Host bundle and an Android app that bridge a computer running [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) to a phone through an Aliyun OSS bucket. Application state and commands are end-to-end encrypted with AES-256-GCM; OSS is only the transport. The phone experience is the **Android app**; the app UI assets are bundled into the APK and no LAN web server is required on the phone.

## Repository layout

- [`dsh-oss-mobile/`](dsh-oss-mobile/) — DSH Host plugin, Web settings page, UI sources bundled into the Android app, and unit tests. This is also a loadable DSH bundle (`dsh-oss-mobile`).
- [`android/`](android/) — Android WebView app. `build.sh` copies the UI assets into the APK and produces a standalone app.
- [`scripts/aliyun-oneclick.sh`](scripts/aliyun-oneclick.sh) — one-command Aliyun Cloud Shell provisioner for the RAM role, AccessKey, bucket and CORS.
- [`dist/DSH-Mobile.apk`](dist/DSH-Mobile.apk) — latest built APK (also attached to GitHub Releases).
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — architecture and implementation details.
- [`docs/SECURITY.md`](docs/SECURITY.md) — security design, threat model and deployment checklist.
- [`docs/COST.md`](docs/COST.md) — storage, request and traffic cost estimates.
- [`docs/MARKET.md`](docs/MARKET.md) — DSH plugin index publishing and install instructions.
- [`market/index.json`](market/index.json) — ready-to-add custom plugin index for DSH's experimental Discover tab.
- [`VERIFICATION.md`](VERIFICATION.md) — verification summary.
- [`LICENSE`](LICENSE) — MIT.

Chinese versions: [`README.zh.md`](README.zh.md), [`dsh-oss-mobile/README.zh.md`](dsh-oss-mobile/README.zh.md), [`docs/ARCHITECTURE.zh.md`](docs/ARCHITECTURE.zh.md), [`docs/SECURITY.zh.md`](docs/SECURITY.zh.md), [`docs/COST.zh.md`](docs/COST.zh.md), [`docs/MARKET.zh.md`](docs/MARKET.zh.md), [`VERIFICATION.zh.md`](VERIFICATION.zh.md).

## Plugin index (Discover)

DSH 0.4.0-rc.2 has no built-in central/official plugin marketplace or default index source. It provides an experimental **Custom plugin indexes** bundle that adds a **Discover** tab to Plugins. This repository publishes its own format-1 index at:

```text
https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json
```

To use it, open **Plugins**, enable **Custom plugin indexes** under **Experimental plugins**, then open **Discover → Add index source** and paste that URL. Select DSH OSS Mobile and confirm the pinned Git source. The same index can also be hosted on GitHub Pages or any HTTPS static host. See [`docs/MARKET.md`](docs/MARKET.md) for the format, how the index is generated, and how to publish updates.

## Quick start

### 1. Provision Aliyun (one command in Cloud Shell)

The fine-grained RAM setup (RAM user + role + trust policy + scoped OSS policy + AccessKey + Bucket + CORS) is automated by `scripts/aliyun-oneclick.sh`. The recommended path uses Aliyun Cloud Shell, whose login already has account credentials; no admin AccessKey needs to be pasted into DSH.

1. Log in to the Aliyun console and open **Cloud Shell**.
2. Download and run the script:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/scripts/aliyun-oneclick.sh -o /tmp/aliyun-oneclick.sh
   bash /tmp/aliyun-oneclick.sh --pc-name my-laptop
   ```

   Run the script **once per computer with a distinct `--pc-name`**. Per-PC mode creates an independent RAM user, role, policies and AccessKey named with that suffix, and defaults the OSS prefix to `dsh-oss-mobile/<pc-name>`. Press Enter to accept the remaining defaults (region `cn-shanghai`, auto-generated bucket, per-PC prefix, CORS origin `*`), or pass flags such as `--region cn-shanghai --bucket my-bucket --yes`. Without `--pc-name` the script keeps the legacy shared names (`dshossmobile`/`dshossrole`/`dsh-oss-mobile-*`) for a single shared deployment. The optional `--allowed-ip <ip/cidr>` restricts `sts:AssumeRole` for that profile and prints the console-only AccessKey network restriction steps; use the computer's stable public egress IP/CIDR, because changing networks can cause AssumeRole to be denied until the policy is updated. Re-running is idempotent: existing RAM users, roles, policies and attachments are skipped unless `--update-existing` is passed. If the RAM user already has an AccessKey, the script skips AccessKey creation and Bucket/CORS setup and exits successfully; reuse the saved JSON, or pass `--new-access-key` (or delete an old key) for a fresh credential. The script updates only its own RAM user/role/policies, a private Bucket, and CORS, and prints a JSON credential block once.
3. Copy that JSON and keep it private — it contains `AccessKeySecret`.

### 2. Install the DSH bundle and import the credentials

1. Install `dsh-oss-mobile/` as a DSH bundle (Plugins → Add plugin, the custom plugin index's Discover tab, or the plugin manager with the package directory).
2. Open **Settings → OSS Mobile Bridge → One-click credential JSON**, paste that computer's JSON from Cloud Shell, and click **Save and apply**. Each computer must import its own JSON; do not reuse another computer's credential file. The plugin stores it as `~/.dsh/dsh-oss-mobile/credential.json` (mode `0600`), fills in RoleArn/Bucket/Region/Endpoint/Prefix automatically, and records the PC profile name.
3. Run **Test connection**. All five steps should pass (credentials → STS → List → read/write/delete → CORS).
4. Keep DSH running on the computer. The phone does not need to reach the computer's LAN address; it communicates with OSS only.

If you prefer to provide credentials manually, the wizard still accepts a credential file path and RoleArn/Bucket/Region/Endpoint/Prefix fields.
STS validity defaults to 12 hours and can be set from 0.25–12 hours; Aliyun also caps it at the RAM role's `MaxSessionDuration` (the one-click script sets 43200 seconds).

### 3. Install the Android app

Download the latest APK from GitHub Releases or [`dist/DSH-Mobile.apk`](dist/DSH-Mobile.apk), transfer it to the Android phone, and install it (allow install from unknown sources; updating over an older build keeps the app's pairing data).

On first launch:

1. In DSH **Settings → OSS Mobile Bridge**, copy the **pairing link** or save/show the pairing QR image.
2. In the Android app, paste the pairing link or select the QR image (the app opens the Android file picker; the phone's system camera can be used to take a QR photo).
3. Select the computer and use the app. The app connects directly to OSS and does not require the computer to serve a web page.

The phone opens on sessions sorted by the latest conversation activity (pinned sessions first), with a switch to non-recent sorting grouped by DSH Workspaces. It shows cumulative token usage/cache-hit statistics and live phase; supports subagents (a per-session list with status/timing, parent-session settled/relay notices, read-only one-shot/external entries, on-demand child timeline loading, and follow-up prompts or Stop for continuable children); follows the event-ordered timeline including Assistant narration between tool calls, model retries, terminal errors and tool failures; renders LaTeX math offline with bundled KaTeX for inline `\(...\)`/`$...$`, display `\[...\]`/`$$...$$`, fenced math and common equation/align/gather environments (with lazy per-formula rendering for very long math sessions); copies user and Assistant message text; provides a compact floating `导航` button that opens one navigation sheet with top/artifact shortcuts and the round/user-message list; returns from a session or an artifact preview to the same list position (including the Android system back action); shows approval history; answers approvals/questions from any session; changes model/permission mode from the composer; uploads files and uses `/` commands; creates a new session with a selected existing Workspace and model; views queued messages; and previews/downloads artifacts with zoom. Artifacts are sorted by file update time, show the latest 3 by default, and can expand to all; each artifact row shows its size and update time inline in the same compact row. New artifacts over 8 MiB are uploaded in 4 MiB authenticated-encrypted chunks. All Android downloads are streamed to the Download folder in at most 1 MiB bridge chunks (legacy single-object artifacts are decrypted and streamed the same way), so a 1 GiB download never crosses the WebView bridge as one huge Base64 string.

### Build the Android app from source

Requirements: Java 11+ in `PATH`/`JAVA_HOME` (JDK 17 or newer recommended; Android Build-Tools `d8` requires Java 11+), Android SDK Platform 37 and Android Build-Tools 37+ (or compatible newer). Set `ANDROID_SDK_ROOT` / `ANDROID_HOME` (or point `BUILD_TOOLS` and `ANDROID_JAR` directly).

```sh
cd android
chmod +x build.sh
./build.sh
```

The script refreshes `assets/www/` from `../dsh-oss-mobile/pwa/public/` (excluding any downloadable APK), compiles the WebView activity with `aapt2`, `javac`, `d8` and `zipalign`, creates a local debug keystore on first run, and writes `DSH-Mobile.apk`. The Android app loads bundled assets over a virtual `https://appassets.local` origin with no network cache, so updating the APK replaces the UI immediately.

## Security and repository hygiene

The full threat model, cryptographic design, credential lifecycle, residual risks and deployment checklist are in [`docs/SECURITY.md`](docs/SECURITY.md).

- No credentials, pairing keys, device IDs, signing keys, screenshots or personal host data are committed.
- The built APK in `dist/` and GitHub Releases contains only the app code/assets and is signed with a local debug key; the signing key itself is not committed.
- Runtime bridge state lives outside the repository in `$DSH_HOME/dsh-oss-mobile/state.json` (mode `0600`) and is never shipped.
- Multi-computer deployments should use one `--pc-name` profile per computer (independent RAM user, role, policies, AccessKey and prefix), so an AccessKey can be revoked without affecting the others; the Host includes the profile name in the AssumeRole session name for audit logs. The legacy mode shares one AccessKey across computers and is intended only for a single deployment.
- The pairing link contains the AES-256-GCM key for all devices; treat it as a secret.
- Only the per-device `bootstrap.json` object is public-read; the bucket remains private.
- Tool arguments, tool result contents and raw reasoning text are not uploaded to the phone. Process cards contain aggregates plus tool failure codes/reasons (not tool result contents), and approval records carry the user-facing tool name and reason. Subagent catalog metadata, parent-session settled/relay notifications and child timelines follow the same rules; a child conversation body is uploaded only after the phone opens it.

## Tests

```sh
cd dsh-oss-mobile
npm test
```

The suite covers crypto envelope/AAD binding, timeline privacy/order, subagent notices and catalog extraction, lazy subagent publication and continuation/stop routing, new-session Workspace/model selection, credential parsing/import, approval/question races (including no-desktop-answerer fallback to the phone), error/retry/approval projections, queue extraction and steering, live phase tracking, cumulative token usage, workspace grouping, command paths, and settings-client synchronization.

## License

MIT. Third-party licenses are kept beside vendored code (`vendor/`, `pwa/public/vendor/`).
