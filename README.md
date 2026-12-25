# DSH OSS Mobile

A DSH Web Host bundle and mobile PWA that bridge a computer running [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) to a phone through an Aliyun OSS bucket. Application state and commands are end-to-end encrypted with AES-256-GCM; OSS is only the transport.

The repository also contains an optional Android WebView wrapper that bundles the PWA assets into a standalone APK.

## Repository layout

- [`dsh-oss-mobile/`](dsh-oss-mobile/) — DSH Host plugin, Web settings page, phone PWA, PWA server and unit tests. This is also a loadable DSH bundle (`dsh-oss-mobile`).
- [`scripts/aliyun-oneclick.sh`](scripts/aliyun-oneclick.sh) — one-command Cloud Shell provisioner for the RAM role, AccessKey, bucket and CORS.
- [`android/`](android/) — optional Android shell. `build.sh` copies the PWA into the APK at build time and produces a standalone app.
- [`VERIFICATION.md`](VERIFICATION.md) — verification summary.
- [`LICENSE`](LICENSE) — MIT.

## Quick start

### 1. Provision Aliyun (one command in Cloud Shell)

The fine-grained RAM setup (RAM user + role + trust policy + scoped OSS policy + AccessKey + Bucket + CORS) is automated by `scripts/aliyun-oneclick.sh`. The recommended path uses Aliyun Cloud Shell, whose login already has account credentials; no admin AccessKey needs to be pasted into DSH.

1. Log in to the Aliyun console and open **Cloud Shell**.
2. Download and run the script:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/scripts/aliyun-oneclick.sh -o /tmp/aliyun-oneclick.sh
   bash /tmp/aliyun-oneclick.sh
   ```

   Press Enter to accept the defaults (region `cn-shanghai`, auto-generated bucket, prefix `dsh-oss-mobile`, CORS origin `*`), or pass flags such as `--region cn-shanghai --bucket my-bucket --yes`. The script creates/updates only its own RAM user/role/policies, a private Bucket, and CORS, and prints a JSON credential block once.
3. Copy that JSON and keep it private — it contains `AccessKeySecret`.

### 2. Install the DSH bundle and import the credentials

1. Install `dsh-oss-mobile/` as a DSH bundle (Plugins → Add plugin, or use the plugin manager with the package directory).
2. Open **Settings → OSS 手机桥 → 一键凭证 JSON**, paste the JSON from Cloud Shell, and click **保存并生效**. The plugin stores it as `~/.dsh/dsh-oss-mobile/credential.json` (mode `0600`) and fills in RoleArn/Bucket/Region/Endpoint/Prefix automatically.
3. Run **Test connection**. All five steps should pass (credentials → STS → List → read/write/delete → CORS).
4. Start the phone PWA server on the computer:

   ```sh
   cd dsh-oss-mobile
   node pwa/bin.mjs --port 4173
   # or, after installing/packing the package: npx dsh-oss-mobile --port 4173
   ```

   Add `--tls-cert cert.pem --tls-key key.pem` for HTTPS. Plain LAN HTTP works for QR-photo pairing and uses the bundled pure-JS crypto fallback; HTTPS or localhost is needed for live camera scanning and Service Worker installation.
5. On the phone, open `http://<LAN-IP>:4173/` (or the HTTPS URL), pair by QR code, QR image or pasted pairing link, and select the computer.

If you prefer to provide credentials manually, the wizard still accepts a credential file path and RoleArn/Bucket/Region/Endpoint/Prefix fields.

The phone's session view hides the list topbar (moving the online indicator into the title row) for more content space. It can browse sessions grouped by DSH Workspaces (matching the default desktop sidebar grouping and order), see cumulative token usage/cache-hit statistics, collapse groups, follow the live timeline including Assistant narration, answer approvals/questions, change model/permission mode, upload files, use `/` commands, view queued messages, and preview or download presented artifacts (images, text/Markdown/Code, and sandboxed HTML) with in-preview zoom controls and pinch zoom. See [`dsh-oss-mobile/README.md`](dsh-oss-mobile/README.md) for the full protocol and limitation list.

### Android app (optional)

Requirements: Java 11+ in `PATH`/`JAVA_HOME` (JDK 17 or newer recommended; the Android Build-Tools `d8` requires Java 11+), Android SDK Platform 37 and Android Build-Tools 37+ (or compatible newer). Set `ANDROID_SDK_ROOT` / `ANDROID_HOME` (or point `BUILD_TOOLS` and `ANDROID_JAR` directly).

```sh
cd android
chmod +x build.sh
./build.sh
```

The script:

- refreshes `assets/www/` from `../dsh-oss-mobile/pwa/public/`;
- compiles the WebView activity with `aapt2`, `javac`, `d8` and `zipalign`;
- creates a local debug keystore on first run and signs the APK;
- writes `DSH-Mobile.apk` (ignored by Git).

The Android shell loads bundled assets over a virtual `https://appassets.local` origin with no network cache, so updating the APK replaces the frontend immediately. It talks directly to OSS and can be paired from the app's panel.

## Security and repository hygiene

- No credentials, pairing keys, device IDs, signing keys, built APKs, screenshots or personal host data are committed.
- Runtime bridge state lives outside the repository in `$DSH_HOME/dsh-oss-mobile/state.json` (mode `0600`) and is never shipped.
- The pairing link contains the AES-256-GCM key for all devices; treat it as a secret.
- Only the per-device `bootstrap.json` object is public-read; the bucket remains private.
- Tool arguments, tool result contents and raw reasoning text are not uploaded to the phone. Process cards contain aggregates only.

## Tests

```sh
cd dsh-oss-mobile
npm test
```

The suite covers crypto envelope/AAD binding, timeline privacy/order, credential parsing, approval/question races, queue extraction and steering, live phase tracking, command paths, and settings-client synchronization.

## License

MIT. Third-party licenses are kept beside vendored code (`vendor/`, `pwa/public/vendor/`).
