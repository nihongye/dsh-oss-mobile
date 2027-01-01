# Publishing to the DSH Plugin Index

English | [中文](MARKET.zh.md)

## Is there an official DSH plugin marketplace?

As of DSH `0.4.0-rc.2`, the installed DSH has **no built-in central/official plugin marketplace** and no default index source. It ships an experimental **Custom plugin indexes** bundle. Once enabled, the Plugins page gains a **Discover** tab where a user adds one or more index-source URLs. DSH also exposes a read-only `plugin_market` tool in Creator mode while that bundle is on.

Publishing a plugin therefore means:

1. writing a format-1 JSON index that lists the bundle and its versions, and
2. hosting it at a stable HTTPS URL that users add to Discover (or asking a curated-index owner to list it).

DSH validates the index format, then performs its normal plugin installation after the user confirms the source. It does not verify the index's claims about author, title, or source.

## Ready-to-use index in this repository

This repository publishes a custom index:

```text
https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json
```

- Entry name: `dsh-oss-mobile`
- Source: `https://github.com/nihongye/dsh-oss-mobile`, commit pinned by the index, package directory `dsh-oss-mobile`
- Generated from `dsh-oss-mobile/package.json` (currently version `0.3.4`), requiring DSH `>=0.3.0-0`
- Icon: inline base64 SVG from `dsh-oss-mobile/icon.svg`
- Install spec DSH derives (pnpm-compatible): `git+https://github.com/nihongye/dsh-oss-mobile.git#<commit>&path:/dsh-oss-mobile`

The index is a repository file, not part of the plugin package. It can also be mirrored to GitHub Pages, an Aliyun OSS static website, or any HTTPS static host.

## Add the index in DSH

1. Open **Plugins** and find **Custom plugin indexes** under **Experimental plugins**; switch it on.
2. Open **Discover** and choose **Add index source**.
3. Paste `https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json`.
4. Select **DSH OSS Mobile**, review the version list and source, and confirm the install. DSH then runs its normal compatibility and package checks.
5. In **Settings → OSS Mobile Bridge**, import credentials from Cloud Shell, run **Test connection**, and pair the Android app.

Each index source belongs to the current DSH profile; adding one is a local user action. Treat third-party index content as untrusted and verify the source shown in the confirmation dialog before installing. DSH's index format requires an HTTPS URL (or HTTP for trusted local networks); the URL must not contain credentials or a `#` fragment, and the response must be a 2xx without redirects.

## Update the index for a new plugin version

1. Bump `version` in `dsh-oss-mobile/package.json`, keeping `"private": false` and `engines.dsh` accurate. Optionally update the locale descriptions or `docs/DETAIL*.md`.
2. Commit and push the plugin changes.
3. Generate `market/index.json` from the commit that contains the new version:

   ```sh
   node scripts/make-market-index.mjs
   ```

   The generator pins the package Git source to `git rev-parse HEAD`. To pin another commit/ref (which must contain the matching package version), use `MARKET_COMMIT=<sha-or-ref>`. To set an explicit Unix publish timestamp, use `MARKET_PUBLISH_TIMESTAMP=<unix-seconds>`.
4. Inspect the diff, validate it (for example with DSH's `@deepseek-ai/dsh-plugin-market-index` parser when available), then commit and push `market/index.json`.
5. Verify the raw index URL after pushing. Users can refresh the index from **Discover → Manage index sources…**; index sources show their latest fetch error.

Tagging the Android APK release is independent of the plugin index. The plugin version in `package.json` and the APK version in `android/build.sh` are separate version numbers.

## What the index contains

Format 1 requires a root `format: 1`, a `title` with at least an `en` entry, optional index-level `metadata` declarations, and a non-empty `plugins` array. Each plugin has a unique npm package name and at least one version with:

- exact `version` and Unix `publishTimestamp`;
- `source`: either `{ "type": "git", "url": "https://...", "commit": "<40 lowercase hex>", "path": "dsh-oss-mobile" }` or `{ "type": "npm", "registry": "..." }`;
- `engines.dsh`, which should match the package's `engines.dsh`.

Icons may be inline base64 `data:` URLs (up to 32 KiB decoded) or absolute HTTPS URLs; a relative icon resolves against the index URL. Categories, labels, and sort keys used by a plugin must be declared in the index metadata. DSH's format reference is in its installed documentation at `docs/user/guide/plugin-market.md` (English) and `plugin-market.zh.md` (Chinese).

## npm alternative

This package is not published to npm. If you prefer an npm install source, publish `dsh-oss-mobile` publicly (the package is already marked non-private), then add a version with `source.type` `npm` to the index. A Git source needs no npm account and is what this repository uses today.

## Why not just "publish to the official market"?

There is no official index to publish into in this DSH version. If a central curated index is introduced later, submission will follow that index owner's process. Until then, hosting this index and sharing its URL is the available listing path, and users choose whether to add it. Keep the index on HTTPS, pin each version to a reviewed commit, and make the description and source clear so users can verify what they install.
