# 发布到 DSH 插件索引

[English](MARKET.md) | 中文

## DSH 有官方插件市场吗？

截至 DSH `0.4.0-rc.2`，当前安装的 DSH **没有内置的官方统一插件市场**，也没有默认索引源。它提供了一个实验性的 **Custom plugin indexes（自定义插件索引）** 组合包，启用后「插件」页会出现 **发现** 标签页，用户可以在其中添加一个或多个索引源 URL。开启该组合包时，Creator 模式还会获得只读的 `plugin_market` 工具。

因此，这里的“上架”就是：

1. 编写一个列出该组合包及其版本的格式 1 JSON 索引；
2. 将索引托管在一个稳定的 HTTPS URL 上，让用户添加到「发现」（或请求某个精选索引的维护者收录）。

DSH 会校验索引格式，并在用户确认来源后执行常规插件安装。DSH 不会验证索引声明的作者、标题或来源是否真实。

## 本仓库提供的现成索引

本仓库发布了自定义索引：

```text
https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json
```

- 条目名称：`dsh-oss-mobile`
- 来源：`https://github.com/nihongye/dsh-oss-mobile`，索引固定到具体提交，包目录为 `dsh-oss-mobile`
- 由 `dsh-oss-mobile/package.json` 生成（当前版本 `0.3.2`），要求 DSH `>=0.3.0-0`
- 图标：来自 `dsh-oss-mobile/icon.svg` 的内联 base64 SVG
- DSH 推导出的安装 spec（兼容 pnpm）：`git+https://github.com/nihongye/dsh-oss-mobile.git#<commit>&path:/dsh-oss-mobile`

索引是仓库文件，不包含在插件包中。也可以将它镜像到 GitHub Pages、阿里云 OSS 静态网站或任意 HTTPS 静态主机。

## 在 DSH 中添加索引

1. 打开 **插件**，在 **实验性插件** 下找到 **自定义插件索引** 并开启。
2. 打开 **发现**，选择 **添加索引源**。
3. 粘贴 `https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json`。
4. 选择 **DSH OSS Mobile**，查看版本列表和来源，确认安装。DSH 随后执行常规兼容性和包检查。
5. 在 **设置 → OSS 手机桥** 中导入 Cloud Shell 的输出凭据，运行 **测试连接**，并配对安卓 App。

每个索引源属于当前 DSH profile；添加索引源是用户本地操作。第三方索引内容应视为不可信，安装前请核对确认框中的来源。DSH 索引格式要求使用 HTTPS（受信任的本地网络可使用 HTTP）；URL 不能包含用户名/密码或 `#` 片段，响应必须是 2xx 且不能经过重定向。

## 新版本发布时更新索引

1. 递增 `dsh-oss-mobile/package.json` 中的 `version`，保持 `"private": false` 和准确的 `engines.dsh`。可以同时更新 locale 描述或 `docs/DETAIL*.md`。
2. 提交并推送插件变更。
3. 从包含新版本的提交生成 `market/index.json`：

   ```sh
   node scripts/make-market-index.mjs
   ```

   生成器会把 Git 安装源固定到 `git rev-parse HEAD`。若要固定到其他提交/引用（其中必须包含匹配的包版本），使用 `MARKET_COMMIT=<sha-or-ref>`。若要显式指定 Unix 发布时间戳，使用 `MARKET_PUBLISH_TIMESTAMP=<unix-seconds>`。
4. 检查 diff，验证索引（例如在可用时使用 DSH 的 `@deepseek-ai/dsh-plugin-market-index` 解析器），然后提交并推送 `market/index.json`。
5. 推送后验证 raw 索引 URL。用户可以在 **发现 → 管理索引源…** 中刷新索引；每个索引源会显示其最近一次获取错误。

给 Android APK 打 Release 标签与插件索引相互独立。`package.json` 中的插件版本和 `android/build.sh` 中的 APK 版本是两套版本号。

## 索引内容说明

格式 1 要求根对象包含 `format: 1`、至少含 `en` 的 `title`、可选的索引级 `metadata` 声明，以及非空的 `plugins` 数组。每个插件有唯一的 npm 包名和至少一个版本，版本包含：

- 精确的 `version` 和 Unix `publishTimestamp`；
- `source`：`{ "type": "git", "url": "https://...", "commit": "<40 位小写十六进制>", "path": "dsh-oss-mobile" }` 或 `{ "type": "npm", "registry": "..." }`；
- `engines.dsh`，应与包自身的 `engines.dsh` 一致。

图标可以是内联 base64 `data:` URL（解码后不超过 32 KiB）或绝对 HTTPS URL；相对图标会相对于索引 URL 解析。插件使用的分类、标签和排序键必须在索引元数据中声明。DSH 的格式参考位于其已安装文档 `docs/user/guide/plugin-market.md`（英文）和 `plugin-market.zh.md`（中文）。

## npm 备选方案

本包未发布到 npm。如果更想用 npm 安装源，可以公开命名并发布 `dsh-oss-mobile`（包已标记为非私有），然后在索引中添加一个 `source.type` 为 `npm` 的版本。Git 来源不需要 npm 账号，也是本仓库当前采用的方式。

## 为什么不直接“上架官方市场”？

这个 DSH 版本没有可提交的官方索引。如果以后出现集中维护的精选索引，需要按该索引维护者的流程提交。在此之前，托管本索引并分享 URL 就是可用的上架方式，由用户自行决定是否添加。请保持索引使用 HTTPS、每个版本固定到经过审查的提交，并清晰填写描述和来源，使用户可以核对安装内容。
