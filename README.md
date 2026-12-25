# DSH OSS Mobile

A DSH Web Host bundle and mobile PWA that bridge a computer running [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) to a phone through an Aliyun OSS bucket. Application state and commands are end-to-end encrypted with AES-256-GCM; OSS is only the transport.

The repository also contains an optional Android WebView wrapper that bundles the PWA assets into a standalone APK.

## Repository layout

- [`dsh-oss-mobile/`](dsh-oss-mobile/) — DSH Host plugin, Web settings page, phone PWA, PWA server and unit tests. This is also a loadable DSH bundle (`dsh-oss-mobile`).
- [`android/`](android/) — optional Android shell. `build.sh` copies the PWA into the APK at build time and produces a standalone app.
- [`VERIFICATION.md`](VERIFICATION.md) — verification summary.
- [`LICENSE`](LICENSE) — MIT.

## Quick start

### Host plugin and PWA

1. Install `dsh-oss-mobile/` as a DSH bundle (Plugins → Add plugin, or use the plugin manager with the package directory).
2. Open **Settings → OSS 手机桥** in DSH. Configure a credential file containing RAM AccessKeyId/AccessKeySecret, RoleArn, bucket and endpoint, then set the region and prefix. The endpoint can be left empty to derive `oss-<region>.aliyuncs.com`.
3. Save and run the connection test. The bucket needs a CORS rule allowing the PWA origin (or `*`), GET/PUT/DELETE, request headers, and exposing `ETag`.
4. Start the phone PWA server on the computer:

   ```sh
   cd dsh-oss-mobile
   node pwa/bin.mjs --port 4173
   # or, after installing/packing the package: npx dsh-oss-mobile --port 4173
   ```

   Add `--tls-cert cert.pem --tls-key key.pem` for HTTPS. Plain LAN HTTP works for QR-photo pairing and uses the bundled pure-JS crypto fallback; HTTPS or localhost is needed for live camera scanning and Service Worker installation.
5. On the phone, open `http://<LAN-IP>:4173/` (or the HTTPS URL), pair by QR code, QR image or pasted pairing link, and select the computer.

The phone can browse sessions grouped by DSH Workspaces (matching the default desktop sidebar grouping and order), see cumulative token usage/cache-hit statistics, collapse groups, follow the live timeline including Assistant narration, answer approvals/questions, change model/permission mode, upload files, use `/` commands, view queued messages, and preview or download presented artifacts (images, text/Markdown/Code, and sandboxed HTML). See [`dsh-oss-mobile/README.md`](dsh-oss-mobile/README.md) for the full protocol and limitation list.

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
