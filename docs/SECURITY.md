# DSH OSS Mobile — Security Design

English | [中文](SECURITY.zh.md)

This document describes the security design and threat model of DSH OSS Mobile. It covers the current implementation (plugin 0.3.4 / Android app 1.15). It is a design document, not a formal third-party audit. For the operating model and data flow see [ARCHITECTURE.md](ARCHITECTURE.md); for test results see [VERIFICATION.md](../VERIFICATION.md).

## 1. Scope and assumptions

**Protected assets**

- Host-side long-lived Aliyun RAM AccessKey and secret.
- The per-device pairing key (the root key for all application payloads).
- DSH session data, messages, approval/question data, uploads and artifacts.
- The Android pairing store and the Host `state.json`.
- The DSH Host and the user's Aliyun account.

**Trusted components**

- The computer running DSH and its OS account; the DSH Host process is trusted.
- The phone and the DSH OSS Mobile app installed on it.
- Alibaba Cloud RAM/STS and OSS as the service provider; OSS content itself is not trusted to be confidential or authentic without encryption.

**Untrusted or lower-trust components**

- Anyone who can read OSS objects, especially the public-read `bootstrap.json`.
- The network path between the phone and OSS, to the extent TLS/OSS service security is not assumed; payloads are encrypted regardless.
- Other parties with access to the same Aliyun account, RAM role, bucket or prefix.
- Untrusted HTML/Markdown content rendered in an artifact preview or external links.
- Stolen computers, stolen phones, stolen pairing links/QR codes and stolen AccessKeys.

This design does not protect against a compromised Host, a compromised phone OS, a malicious DSH build, or an Aliyun account/root compromise; such an actor already controls a trusted endpoint.

## 2. Assets and trust boundaries

```text
Host (trusted) --- long-lived RAM AK/SK (file, mode 0600)
    |
    | AES-256-GCM encrypted application data
    v
Aliyun OSS (untrusted content transport; private bucket)
    ^
    | phone-side decryption key
    |
Phone (trusted) --- pairing key in local app storage
```

There are two distinct secrets:

1. **Cloud credential**: a RAM user AccessKey in per-PC mode (one per computer), used by the Host only to call `sts:AssumeRole`.
2. **Pairing key**: 32 random bytes per computer, used by the Host and the paired phone(s) to encrypt/decrypt the OSS application objects. It is independent of the cloud credential.

The Host is the only writer of `index.json` and session objects. The phone writes commands and uploads. The phone never talks to the Host directly; all communication goes through OSS.

## 3. Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| OSS object read by an unauthorized party | Bucket is private; only `bootstrap.json` is public-read, and it is AES-256-GCM ciphertext; all other objects require STS | Object names, sizes, timestamps, ETags and access patterns are visible to parties with OSS access; public bootstrap URL/ciphertext is visible |
| Tampering or swapping of encrypted objects | GCM authentication tag; AAD binds each object to its logical identity; decrypt rejects wrong key/AAD/corrupted data | Availability/DoS (deletion, replacement with garbage) is not prevented; no cryptographic anti-rollback counter for replayed old ciphertext |
| Stolen RAM AccessKey | Per-PC mode has a separate RAM user/role/policy/AccessKey; object permissions are prefix-scoped; optional `sts:AssumeRole` source-IP condition; STS is short-lived and role restriction is enforced; revoke/delete the affected AK | Each PC still needs a long-lived AK when no OIDC IdP is available locally; a stolen AK can read/delete/overwrite ciphertext in that PC's prefix and can cause DoS; if the pairing key is also stolen, contents can be decrypted |
| Stolen pairing link or QR | Treat it as a secret; rotating the pairing key invalidates all previously paired phones | No per-phone revocation; anyone who saw the link before rotation retains any data they already downloaded and any old pairing key |
| Stolen/unlocked phone | App storage holds the pairing key and cached STS; phone OS-level encryption and lock are the last line of defense | No hardware-backed keystore binding, no remote wipe, no per-device key; rotate the pairing key and revoke the PC's AK if the phone was compromised |
| Malicious or untrusted artifact HTML | Artifact HTML is previewed in an iframe sandboxed with `allow-scripts allow-forms allow-modals allow-popups` and **without** `allow-same-origin`; app storage/pairing keys are not reachable from the frame | The artifact can still run JavaScript and make network requests; treat unknown artifacts like untrusted web content; links open externally |
| Pairing/credential data copied to another computer | Per-PC credentials and prefixes are separate; `state.json` must not be copied between computers | Copying `state.json` duplicates deviceId/pairing key and can cause OSS write collisions |
| Metadata leakage through OSS | Payloads encrypted; object identity is authenticated via AAD | Session IDs, device IDs, artifact/command IDs, sizes, ETags and update times remain observable |
| Host compromise | Host is trusted; long-lived AK and pairing key never leave the Host except the encrypted bootstrap/STS flow | A compromised Host can read all data and act with the Host AK; revoke credentials and rotate pairing key |
| Lost or leaked APK signing key | Debug keystore is local and not committed; APK is distributed through the GitHub repository/releases | The APK is signed with a local debug key rather than a Play Store production key; verify the release source/hash and protect the keystore |
| Replay/corruption/DoS by an OSS writer | GCM authentication detects forged content; Host rewrites bootstrap/index/session on a schedule/events | A writer can delete objects, replay an old valid ciphertext, or overwrite with garbage; availability is not guaranteed |

## 4. Cryptographic design

Implementation: `dsh-oss-mobile/lib/crypto.js` (Host) and `dsh-oss-mobile/pwa/public/app.js` (phone).

- **Cipher**: AES-256-GCM, 256-bit key, 12-byte IV/nonce, 16-byte authentication tag.
- **Key generation**: `crypto.randomBytes(32)` on the Host; the key is encoded as base64url. It is not derived from a password, so no password KDF is needed.
- **Nonce**: a fresh random 96-bit IV is generated for every `encryptJson`/`encryptBinary` call. It is stored with the ciphertext and never reused deliberately. With random 96-bit nonces, the collision probability is negligible for expected bridge write volumes.
- **Additional authenticated data (AAD)**: each object's logical identity is authenticated and checked in the envelope. Examples: `bootstrap`, `index`, `session:<sessionId>`, `command:<commandId>`, `artifact:<artifactId>`, `artifact:<artifactId>:<chunkIndex>`, `upload:<uploadId>`.
- **Envelope**: JSON `{ v, alg, aad, iv, data }` where `data` is base64 of `ciphertext || GCM tag`; binary blobs use `iv || ciphertext || tag`.
- **Implementation**: Node's native `crypto` on the Host; WebCrypto AES-GCM when available on the phone, with vendored `@noble/ciphers` as the fallback for non-secure contexts.
- **Key rotation**: rotating the pairing key generates a new 32-byte key and invalidates all old pairing links/phones. The Host restarts and writes the bootstrap/index/session data under the new key; old unreferenced ciphertext and previously downloaded copies remain old-key material and should be cleaned if needed.
- **Not provided**: forward secrecy, per-message key rotation, anti-rollback counters, post-quantum cipher suites, or hardware-backed key attestation. AES-256's classical security margin is high; the practical security root is the pairing key and the Host AK.

AAD prevents cross-object substitution (for example, moving a session ciphertext to `index`), but it does not hide the AAD string itself and does not prevent deletion, replacement with invalid ciphertext, or replay of an older valid ciphertext by a party with write access.

## 5. Cloud credentials and authorization

The one-click provisioner (`scripts/aliyun-oneclick.sh`) supports:

- **Per-PC mode (`--pc-name <name>`)**: creates a distinct RAM user, role, AssumeRole policy, OSS role policy and AccessKey, named with a `-<name>` suffix, and defaults the OSS prefix to `dsh-oss-mobile/<name>`. The JSON includes `pcName` and the per-PC `prefix`.
- **Legacy mode (no `--pc-name`)**: fixed shared names (`dshossmobile`, `dshossrole`, `dsh-oss-mobile-assume-role`, `dsh-oss-mobile-role`) and default prefix `dsh-oss-mobile`. This mode shares one AccessKey across computers and is intended only for a single deployment.

Re-running the provisioner skips existing RAM users, roles, policies and attachments by default; `--update-existing` updates an existing role and policy. If the user already has an AccessKey, the script does not issue another one implicitly; it skips credential/Bucket setup and exits successfully, requiring an explicit `--new-access-key` or deletion of an old key for fresh credentials. This avoids silently accumulating unused keys and keeps repeated runs safe.

The role policy grants object read/write/delete/ACL operations under `<bucket>/<prefix>/*`, plus bucket-level `oss:ListObjects` and `oss:GetBucketCors`. Object operations are therefore scoped to the per-PC prefix in per-PC mode; bucket-level list/CORS-read permission remains shared. The script's per-PC AccessKey is separate and can be revoked independently.

The Host only uses the AccessKey to call `sts:AssumeRole`; the AccessKey is not sent to the phone. STS credentials are written, encrypted with the pairing key, into the public-read bootstrap object and are used by the phone for OSS object access.

- STS duration defaults to 12 hours and is configurable from 0.25–12 hours, subject to the RAM role's `MaxSessionDuration` (3600–43200s).
- The Host refreshes STS when fewer than 15 minutes remain; the phone refreshes bootstrap when fewer than 2 minutes remain or OSS returns 403.
- `--allowed-ip <ip/cidr>` adds an `acs:SourceIp` condition to the RAM user's `sts:AssumeRole` policy. Use the computer's stable public egress IP/CIDR; changing networks can cause AssumeRole to fail until the policy is updated.
- Alibaba Cloud's permanent-AccessKey network restriction is configured in the RAM console (the script validates and prints the steps; the current public API/SDK set does not expose that console-only setting). This restriction applies to permanent AccessKeys, not already-issued STS tokens.
- `RoleSessionName` is built from the optional `pcName` profile and the device ID (`dshoss-<pcName>-<deviceId>`); ActionTrail can use the role ARN, AccessKey ID, source IP and session name to correlate activity. Because the long-lived AccessKey is a bearer credential, per-PC RAM users—not the session name—are the revocation and attribution boundary.

**Official Alibaba Cloud guidance:** use temporary STS credentials and avoid AccessKeys where possible; for cloud-hosted workloads use ECS/ACK/FC RAM roles, and for non-Aliyun workloads use `AssumeRoleWithOIDC` if an OIDC IdP is available. Where an AccessKey is unavoidable for a local computer, use a dedicated RAM user/AccessKey per application/environment, least privilege, environment/secret-manager storage, network restrictions, rotation/idle disable and ActionTrail monitoring. This project's per-PC mode follows that fallback; an optional OIDC mode would be the next step if an IdP is introduced.

## 6. Pairing and device identity

- The pairing link/QR uses the Android app's virtual origin (`https://appassets.local/#pair=<token>`). The token contains the bootstrap URL, 32-byte pairing key, device ID/name and app origin.
- The pairing key is per computer. Multiple phones paired to the same computer share that key; there is no per-phone identity or revocation list. Rotating the key invalidates all phones paired to that computer.
- The phone stores pairings locally (WebView local storage). The pairing link/QR should be protected like a password: anyone with it can decrypt the device's objects and send commands.
- The device ID is a 12-hex-character random identifier used for the OSS prefix and display; it is not a secret and is not sufficient to decrypt anything without the pairing key.
- The pairing key must never be copied into a public repository, screenshot, chat log or support message.

## 7. OSS transport and object security

Object layout for one device:

```text
<prefix>/<deviceId>/bootstrap.json      public-read, AES-256-GCM ciphertext
<prefix>/<deviceId>/index.json          private, encrypted
<prefix>/<deviceId>/sessions/<id>.json  private, encrypted
<prefix>/<deviceId>/commands/<id>.json  private, encrypted
<prefix>/<deviceId>/uploads/<id>        private, encrypted
<prefix>/<deviceId>/artifacts/<id>      private, encrypted
<prefix>/<deviceId>/artifacts/<id>/chunk-NNNNNN  private, encrypted 4 MiB chunks
```

- The Bucket is private; only the bootstrap object is uploaded with object ACL `public-read`.
- The bootstrap contains current STS credentials, bucket/endpoint/prefix, device ID/name and update time, all encrypted with the pairing key. Anyone can fetch the ciphertext from its URL, but cannot read the STS credentials without the pairing key.
- Commands and uploads are deleted by the Host after processing; command results are bounded.
- Artifacts are content-addressed; new files over 8 MiB are stored as numbered 4 MiB chunks with independent IVs and AAD (`artifact:<id>:<index>`), while existing legacy single-object artifacts stay readable without re-upload. The Host defaults to 1000 artifacts per session with each file capped by `maxArtifactBytes` (1024 MiB by default). Old unreferenced artifact objects and chunks are not automatically garbage-collected.
- OSS object names, sizes, ETags and update times are not encrypted. The public bootstrap URL also reveals that the endpoint exists.
- The script defaults CORS to `*` for compatibility; if the deployment has no browser/developer-preview clients, restrict the CORS origin to the Android app origin (`https://appassets.local`) as hardening. The phone accesses OSS from that virtual HTTPS origin.

## 8. Host API and Web UI

- Bridge HTTP routes are mounted under `/dsh-oss-mobile/api` on the DSH Web server and inherit DSH's host authentication; unauthenticated requests are rejected. They expose status, resolutions, config update, connection test and pairing-key rotation.
- The settings page is a same-origin DSH Web Client plugin. The one-click credential JSON is stored in `$DSH_HOME/dsh-oss-mobile/credential.json` (mode `0600`); the pairing key/state is in `state.json` (mode `0600`).
- The config route is not a general credential exfiltration API: it returns status/form metadata with only an AccessKey prefix, never the secret. The settings UI displays the transferred `pcName` profile.
- Rotating the pairing key from Settings invalidates all paired phones. The Host should be kept on a trusted machine and DSH's own authentication/permissions should be protected.
- The Host publishes pending approvals/questions both per session and in a top-level index list so hidden/archived/subagent requests remain visible. Phone answers are raced against the local DSH answerer; duplicate answers are rejected. A local chain without an answerer leaves the request available to the phone.
- Subagent controls are validated on the Host rather than trusted from the phone: `send`/`cancel` detect a child from its Session header, route through DSH's `subagents` service, restore the live root for continuations, and refuse child attachments, model/permission changes and queue steering. `requestSession` only marks known subagent sessions for on-demand payload upload.

## 9. Android app security

- UI assets are bundled into the APK and served from the virtual HTTPS origin `https://appassets.local`; WebView caching is disabled and asset responses use no-store headers, so an APK update replaces the UI.
- The app uses Android's file picker for QR images and attachments; it does not implement an in-app live camera QR scanner.
- Artifact downloads use the Android download bridge (MediaStore on modern Android): the phone calls `beginDownload`/`writeDownloadChunk`/`finishDownload` with at most 1 MiB per bridge chunk (from 4 MiB OSS chunks or a decrypted legacy single-object artifact), and partial files are deleted on abort, failure or activity destruction. The whole decrypted file never crosses the WebView bridge as one Base64 string. Previews are generated in the app; HTML artifacts are sandboxed without same-origin access.
- Math formula rendering is bundled (KaTeX JS, CSS and WOFF2 fonts) and works offline. KaTeX runs with its untrusted-input trust policy (`trust: false`), and formula text is not sent to any CDN or rendering service.
- Pairings and cached STS data live in the app's WebView storage. They are protected by the phone's app sandbox and OS lock, not by a hardware-backed keystore; a rooted/compromised phone or an unlocked, backed-up copy can expose them.
- The APK is signed with a local debug key stored outside the repository and distributed through the repository/GitHub Releases. There is no Play Store production signing key. Users should verify the source and APK hash/signature; losing or leaking the local keystore affects update authenticity.
- The app's artifact HTML sandbox prevents script access to app storage/pairing keys, but artifact scripts can still make network requests and run JavaScript. Treat unknown artifacts as untrusted content.

## 10. Data minimization and privacy

Uploaded to OSS (encrypted unless noted):

- User messages, final Assistant replies, Assistant narration accompanying tool calls.
- Aggregated process metadata: step/tool/thinking counts, duration, tool names, tool failure codes and user-facing reasons.
- Resolved approval records: tool name, user-facing reason and outcome.
- Model retry cards and terminal turn-error messages/codes; provider AUTH diagnostics are redacted.
- Presented artifacts (including name, size, MIME type and host file update time), file uploads, commands, approvals/questions and their answers.
- Subagent catalog metadata (parent/root linkage, mode, label/name, creation/update time, status, timing and token usage), parent-session settled/relay notices, and child session timelines only for children the phone opens.

Not uploaded:

- Single tool arguments, tool result contents, raw reasoning/thinking text.
- Long-lived RAM AccessKey secrets (they remain in the Host credential file and are used only by the Host to call AssumeRole).
- The pairing key is not placed in OSS objects in plaintext; it is delivered by the pairing link/QR and stored on the phone and Host.

Metadata that remains observable includes object names (prefix/device/session/artifact IDs), sizes, ETags, timestamps and public bootstrap ciphertext. This is a deliberate tradeoff: the transport can see that a device is active and how many objects exist.

## 11. Availability, rotation and incident response

- **Host offline**: STS expires and the phone will receive 403 until the Host runs again and refreshes bootstrap. Pairing data survives. The public bootstrap does not contain a long-lived OSS key.
- **Suspected AccessKey leak**: disable/delete that PC's RAM AccessKey (or user), disable/remove the role trust/policy if needed, review ActionTrail and OSS access logs for the prefix, and rotate the pairing key if the computer or its state may have been compromised. Already-issued STS tokens remain valid until their expiration unless the role/permission is changed; shorten `MaxSessionDuration`/`stsDurationHours` if a shorter exposure window is required.
- **Suspected pairing key/link leak**: rotate the pairing key in Settings and re-pair all phones for that computer. Old phones lose access; clean up old OSS ciphertext if required.
- **Account / Host compromise**: treat all credentials and pairing keys on that machine as compromised; revoke the AK, rotate the pairing key, remove the machine's state/credential files after backup/investigation, and review the Aliyun account and OSS access logs.
- **Lost phone**: no per-phone revocation exists; rotate the pairing key for every computer that phone was paired with and revoke the PC AccessKey if the phone may have accessed the host credential through another route. The phone cannot access the RAM AccessKey directly unless it obtained it from the Host state, but it can execute commands and read the device data while the pairing remains valid.
- **Housekeeping**: periodically clean unreferenced artifacts, old uploads/commands and obsolete credentials; set Aliyun AccessKey maximum idle time and rotation alerts; enable ActionTrail and OSS access logging.

## 12. Residual risks and limitations

- Per-PC mode still uses a long-lived RAM AccessKey when no OIDC IdP is available; it reduces blast radius and enables per-PC revocation but does not remove the AK. Legacy mode shares one AK across computers.
- The OIDC/`AssumeRoleWithOIDC` and ECS/ACK/FC instance-role paths are documented as future options; the current one-click flow does not implement them because the local personal-computer scenario has no local instance role or IdP by default.
- Alibaba Cloud's permanent-AccessKey network restriction is console-only as of this writing; `--allowed-ip` adds an `acs:SourceIp` condition to the user's `sts:AssumeRole` policy but does not configure the console AccessKey network policy. The latter can be configured manually as printed by the script.
- No forward secrecy, no per-phone revocation, no hardware key attestation, no anti-rollback protection, and no formal third-party audit of the protocol/implementation.
- OSS metadata and public bootstrap ciphertext are visible; the bucket-level `oss:ListObjects`/`oss:GetBucketCors` permissions remain shared even in per-PC mode.
- The APK is signed with a local debug key, not a production store key. There is no auto-update channel with independent signature verification in the app.
- CORS defaults to `*`; default credential network restrictions are omitted unless you configure them; the script's `--allowed-ip` condition must be maintained when the computer's public egress IP changes.
- Availability: the phone depends on the Host being online for fresh STS/bootstrap and for Host-side execution; OSS outages or credential revocation cause 403/offline behavior.
- Old unreferenced artifacts/objects are not automatically removed; they may retain ciphertext indefinitely.

## 13. Deployment security checklist

1. Use **one distinct `--pc-name` per computer**; never import one computer's credential JSON into another.
2. Prefer a dedicated bucket per deployment or at least the per-PC prefix mode; do not use the account root AccessKey.
3. If the computer has a stable public egress IP/CIDR, use `--allowed-ip`, and separately configure the Alibaba Cloud console AccessKey network restriction as printed by the script. If the IP changes, update the policy.
4. Keep `$DSH_HOME/dsh-oss-mobile/credential.json`, `state.json` and pairing links/QRs private; use file mode `0600` and do not commit them. Do not copy `state.json` between computers.
5. Store the one-click credential JSON only in the Host; do not paste it into chats, logs, issues or screenshots.
6. Set the RAM role's `MaxSessionDuration` and the plugin's `stsDurationHours` to the shortest practical value; remember that Aliyun caps it at 43200 seconds.
7. Rotate the pairing key when a phone is lost or a link leaks; re-pair phones. Revoke the affected AccessKey immediately if it leaked.
8. Enable ActionTrail and OSS access logging; monitor unusual AssumeRole, List/Get/Put/Delete, source IPs and RoleSessionName values. Set AccessKey maximum idle time/rotation reminders.
9. Keep DSH, the plugin, Node and the Android WebView/browser updated; review dependency licenses and changes in `vendor/`.
10. Clean old artifacts/uploads/commands and obsolete RAM users/roles/policies after migration from legacy mode.
11. If the deployment has no developer-preview browser clients, restrict bucket CORS to `https://appassets.local` instead of `*`.
12. Verify the APK source and SHA-256/signature before installing; keep the local APK signing keystore backed up securely and offline.

## 14. References

- Alibaba Cloud: [Create an AccessKey and security best practices](https://help.aliyun.com/zh/ram/user-guide/create-an-accesskey-pair)
- Alibaba Cloud: [RAM use cases / application development](https://help.aliyun.com/zh/ram/product-overview/ram-use-cases)
- Alibaba Cloud: [Identity and access control best practices](https://help.aliyun.com/zh/ram/product-overview/best-practices-for-identity-and-access-control)
- Alibaba Cloud: [Use access credentials to access Alibaba Cloud OpenAPI](https://help.aliyun.com/zh/ram/use-cases/best-practices-for-using-access-credentials-to-access-alibaba-cloud-openapi)
- Alibaba Cloud: [AccessKey network access restriction policy](https://help.aliyun.com/zh/ram/user-guide/accesskey-network-access-restriction-policy)
- Alibaba Cloud: [`AssumeRoleWithOIDC`](https://help.aliyun.com/zh/ram/developer-reference/api-sts-2015-04-01-assumerolewithoidc)
- [Architecture and implementation](ARCHITECTURE.md) · [Verification summary](../VERIFICATION.md)
