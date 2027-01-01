# DSH OSS Mobile — 架构与实现

[English](ARCHITECTURE.md) | 中文

本文说明 DSH Host 插件、阿里云 OSS 传输和 Android App 如何协同工作。文档已经过脱敏处理：不包含账号 ID、Bucket 名称、设备 ID、配对密钥或本机路径。独立的威胁模型、密码学设计、凭证生命周期和部署检查清单见 [SECURITY.zh.md](SECURITY.zh.md)。

## 1. 目标与非目标

**目标**

- 让手机在不同网络环境下也能操作 DSH 会话。
- 所有应用内容端到端加密；阿里云 OSS 仅作为不可信传输通道。
- 长期 OSS 凭据只保存在 Host；手机只拿到短期 STS 凭据。
- Android App 自包含：UI 资源打包进 APK，App 直接访问 OSS。
- 不向手机发送原始工具参数、工具结果或思考原文。

**非目标**

- 向手机实时流式传输 Token（手机接收阶段/状态更新和已完成内容）。
- 多租户托管服务或基于网页的手机分发。受支持的手机客户端是 Android App。
- 在任意崩溃场景下保证命令恰好执行一次。
- 服务端搜索或会话编辑；手机是 DSH 会话的客户端。

## 2. 组件与数据流

```text
┌──────────────────────────┐        ┌────────────────────────────────┐
│ DSH Web Host             │        │ Android App (WebView)          │
│  - Host 插件             │        │  - 打包的 UI 资源              │
│  - 设置页                │        │  - 加密的 OSS 请求             │
│  - Bridge 运行时         │        │  - 本地配对/密钥存储           │
│  - Bridge watcher / STS  │        │                                │
└────────────┬─────────────┘        └───────────────┬────────────────┘
             │ HTTPS                                │ HTTPS
             │                                      │
             ▼                                      ▼
      ┌─────────────────────────────────────────────────────┐
      │ 阿里云 OSS Bucket（私有）                           │
      │  <prefix>/<deviceId>/bootstrap.json  (public-read,  │
      │                                       加密)        │
      │  <prefix>/<deviceId>/index.json       (私有)        │
      │  <prefix>/<deviceId>/sessions/*.json  (私有)        │
      │  <prefix>/<deviceId>/commands/*.json  (私有)        │
      │  <prefix>/<deviceId>/uploads/*        (私有)        │
      │  <prefix>/<deviceId>/artifacts/*      (私有)        │
      └─────────────────────────────────────────────────────┘
             ▲                                      ▲
             │ STS AssumeRole（RAM 用户）           │ 通过 bootstrap 获取短期 STS
             │                                      │
      ┌──────┴──────────────────────────────────────┴───────┐
      │ 阿里云 RAM/STS                                       │
      └──────────────────────────────────────────────────────┘
```

手机从不直接连接电脑。它从 OSS 读取加密状态，向 OSS 写入加密命令/上传，由 Host 轮询并处理。DSH Host 是 `index.json` 和会话对象的唯一写入者。

## 3. 仓库模块

### Host 组合包（`dsh-oss-mobile/`）

- `index.js` — 注册 DSH 插件，注入所需服务，在 `/dsh-oss-mobile/api` 下挂载 HTTP 路由，并订阅会话/Agent/Workspace 事件。
- `lib/bridge.js` — bridge 运行时：OSS 客户端与 STS 生命周期、index/session 发布、命令轮询与执行、审批/问答处理、队列/实时阶段/Token/Workspace 投影、产物上传、bootstrap 刷新。
- `lib/timeline.js` — 纯投影：`buildTimeline`、`summarizeEvents`、`tokenUsageFromEvents`/`normalizeTokenUsage`、`subagentCatalogFromEvents`、`subagentIdentityFromEvents`；面向手机的安全时间线；过程卡片聚合、模型重试/终止错误卡片、已处理审批记录、父会话子智能体完成/消息通知和工具失败元数据。
- `lib/oss.js` — 阿里云 STS `AssumeRole` 以及带签名的 OSS REST 操作，包括列出、获取/写入/删除、带 ETag 的条件请求和 CORS 查询。
- `lib/crypto.js` — 带 AAD 绑定的 AES-256-GCM JSON/二进制信封。
- `lib/credential.js` — 凭据文件/文本解析、私有状态/凭据存储、设置解析、配对密钥轮换。
- `lib/qr.js` / `lib/util.js` — 二维码 SVG 生成、MIME 猜测、局域网辅助工具。
- `client.js` — DSH Web Client 设置页（`OSS 手机桥`）、一键 JSON 导入、配对二维码/链接、连接测试，以及本地待处理卡片处理结果轮询器。
- `pwa/public/` — 打包进 Android WebView 资源的浏览器 UI 源码（无单独构建步骤）；`pwa/public/vendor/katex/` 包含用于数学公式渲染的离线 KaTeX 0.18.7 JS/CSS/字体。

### Android 壳（`android/`）

- `MainActivity.java` — 单 WebView Activity。拦截 `https://appassets.local/*`，以正确的 MIME 类型和 no-store 响应头提供打包资源；禁用 WebView 缓存；处理 Android 返回键、外部链接、文件选择器和产物下载。
- `AndroidManifest.xml` — 目标 SDK 37，最低 SDK 24，启动 Activity，INTERNET 权限。
- `build.sh` — 将 `dsh-oss-mobile/pwa/public` 复制到 `assets/www`（排除可下载的 APK），使用 `aapt2` 编译资源、`javac` 编译 Java、`d8` 生成 dex、`zipalign` 对齐、本地调试密钥签名，并输出 `DSH-Mobile.apk`。
- `dist/DSH-Mobile.apk`（仓库根目录）— 可分发的安装包；同时作为 GitHub Release 附件。

### 一键开通脚本（`scripts/aliyun-oneclick.sh`）

带 `--pc-name <名称>` 时，创建该电脑专用的 RAM 用户/角色/策略/AccessKey（名称追加 `-<名称>` 后缀）、用户的 `sts:AssumeRole` 策略、角色的运行时 OSS 策略、私有 Bucket 和 CORS 规则；该模式默认前缀为 `dsh-oss-mobile/<名称>`。不带 `--pc-name` 时保留旧的固定名称（`dshossmobile`、`dshossrole`、`dsh-oss-mobile-assume-role`、`dsh-oss-mobile-role`），用于单一共享部署。可选的 `--allowed-ip` 会给用户的 `sts:AssumeRole` 策略添加 `acs:SourceIp` 条件；永久 AccessKey 的网络访问限制仅在 RAM 控制台配置，脚本会在输出凭据后打印相应步骤。重复执行时，已有的 RAM 用户、角色、策略和策略绑定默认保持不变并跳过；`--update-existing` 会更新现有角色的信任策略/MaxSessionDuration 和策略版本。如果 RAM 用户已有 AccessKey 且没有传 `--new-access-key`，脚本会跳过 AccessKey 创建和 Bucket/CORS 设置并正常退出，从而保证重复执行幂等（要生成新凭据需删除旧 Key 或传 `--new-access-key`）。配置 OSS 期间会临时给用户附加 `AliyunOSSFullAccess`，并在输出凭据前分离；pip 和 OSS 设置都有超时，且临时权限只在 `oss2` 准备好后才附加。脚本不会删除无关的资产或策略。脚本输出的 JSON 凭据块可由设置页的**一键凭证 JSON**直接接收；按电脑模式还会输出 `pcName`。

## 4. 授权与配对

### RAM/STS 拓扑

1. 按电脑模式下，每台电脑都有自己的 RAM 用户和长期 AccessKey（旧模式在多台电脑间共用一个 RAM 用户和 AccessKey）。
2. 该用户对同账号下自己的角色拥有 `sts:AssumeRole` 权限（使用 `--allowed-ip` 时可额外用 `acs:SourceIp` 条件限制）。
3. 角色信任策略只允许该 RAM 用户扮演它。
4. 角色拥有针对 Bucket/前缀的限定 OSS 策略（List/Get/Put/Delete、对象 ACL、Bucket CORS 读取）。按电脑模式下前缀通常为 `dsh-oss-mobile/<电脑名>`，因此对象读取/写入/删除权限仅限该电脑的前缀；Bucket 级的 ListObjects/GetBucketCors 权限仍为共享。
5. Host 按配置的 STS 有效期调用 `AssumeRole`（设置项 `stsDurationHours`，默认 12 小时，允许 0.25–12 小时，与阿里云 43200 秒上限一致），使用的 `RoleSessionName` 包含可选的 `pcName` 配置和设备 ID。阿里云会把实际会话截断到 RAM 角色的 `MaxSessionDuration`（合法范围 3600–43200 秒；开通脚本请求 43200 秒）。
6. bootstrap 对象用配对密钥加密后以对象 ACL `public-read` 上传；Bucket 本身保持私有。

Host 在剩余有效期不足 15 分钟时刷新 STS，并在刷新后立即重写 `bootstrap.json`。配置的时长只是请求值；实际到期时间从 STS 响应读回，因此角色上限较短时会自动被遵守。Android App 在本地缓存 STS 剩余不足 2 分钟或 OSS 请求返回 403 时重新拉取 bootstrap。

### 配对

- 配对链接/二维码使用 Android App 的虚拟来源（`https://appassets.local/#pair=<token>`）。token 是 Base64URL JSON 负载，包含 bootstrap URL、32 字节 AES-256-GCM 配对密钥、设备 ID/名称及相关 bootstrap 元数据。
- App 将配对信息保存在自身本地存储中。多台手机可以共用同一个配对链接；轮换密钥会使所有旧链接失效。
- App 可通过粘贴链接或从 Android 文件选择器选择二维码图片完成配对；没有 App 内实时摄像头扫码器。

### Cloud Shell 开通参数

脚本有意只暴露低风险参数：

- region（默认 `cn-shanghai`）；
- bucket（可选；留空自动生成 `dsh-oss-<random>`）；
- prefix（默认 `dsh-oss-mobile`；按电脑模式为 `dsh-oss-mobile/<电脑名>`）；
- CORS 来源（默认 `*`）；
- 电脑配置名称（`--pc-name <名称>`，可选；启用独立的 RAM 用户/角色/策略/AccessKey 和按电脑默认前缀）；
- 可选的 `--update-existing`，更新现有角色的信任策略/MaxSessionDuration 和策略版本（默认跳过已有的用户/角色/策略及其绑定）；
- 可选的 `--allowed-ip <ip/cidr>`，限制 `sts:AssumeRole` 来源地址（同时打印 RAM 控制台的 AccessKey 网络访问限制步骤）；
- 高级 RAM 用户/角色基础名称（按电脑模式下追加 `-<名称>` 后缀）。

Cloud Shell 中不需要管理员 AK。如果 RAM 用户已有 AccessKey，需要传 `--new-access-key`。

## 5. OSS 布局与加密

| 对象 | 公开？ | 写入方 | 用途 |
|---|---|---|---|
| `<prefix>/<deviceId>/bootstrap.json` | 是（对象 ACL） | Host | 加密的 STS 凭据 + 路由元数据 |
| `<prefix>/<deviceId>/index.json` | 否 | Host | 加密的会话列表/元数据、子智能体目录元数据、目录、Workspaces、命令结果、generatedAt |
| `<prefix>/<deviceId>/sessions/<sessionId>.json` | 否 | Host | 单个根会话或按需请求的子智能体会话的加密时间线和产物元数据 |
| `<prefix>/<deviceId>/commands/<id>.json` | 否 | 手机 | 加密的一次性命令 |
| `<prefix>/<deviceId>/uploads/<id>` | 否 | 手机 | 加密文件上传；Host 暂存后删除 |
| `<prefix>/<deviceId>/artifacts/<id>` | 否 | Host | 加密的已展示产物；按内容寻址的单对象（小文件和旧的单对象大产物） |
| `<prefix>/<deviceId>/artifacts/<id>/chunk-NNNNNN` | 否 | Host | 新的超过 8 MiB 产物的加密 4 MiB 分块；每块有独立 IV 和 AAD |

所有对象负载都使用 AES-256-GCM。AAD 将对象绑定到其逻辑身份（如 `index`、`session:<id>`、`command:<id>`、`artifact:<id>`、`artifact:<id>:<index>`、`upload:<id>`），因此密文不能在对象之间替换。命令和上传在 Host 处理后被删除；旧的内容寻址产物不会自动垃圾回收。

`index.json` 仅在其明文内容哈希变化时写入。会话对象仅在其加密负载变化时写入。Host 使用 SHA-256 内容哈希和 OSS ETag 避免不必要的写入。

## 6. 同步与命令

### Host 侧

- 事件监听器以 450 毫秒防抖触发 `markDirty`；Assistant 流实时阶段变化使用 800 毫秒定时器。
- 20 秒的 housekeeping tick 会在需要时刷新 STS，并在超过 12 秒没有发布时安排一次发布。
- 命令轮询每 1.2 秒运行一次（LIST commands 前缀）。
- `publish` 保留最新 40 个普通根会话（隐藏归档会话和未运行的空白会话），并在顶层 `subagents` 数组中发布可达子智能体元数据，每个根最多 60 个子级、总共最多 200 条元数据。每个子智能体条目携带父/根会话、模式/标签/名称、运行状态、耗时、Token 和模型提示，以及是否可打开/可继续/外部任务。
- 根会话负载按原有方式构建。子会话的 `sessions/<id>.json` 正文只有在手机发送 `requestSession` 命令将该子会话标记为已请求后，才会构建并上传；仅有目录元数据不会上传子会话时间线。
- 会话负载只包含时间线条目及元数据：标题、模型、权限、目标、上下文压力、累计 Token 用量、队列、当前实时阶段、产物、会话 ETag 和最后序号。父会话时间线包含子智能体完成通知和消息转发，带有停止原因/发送方身份。
- 产物元数据包含文件名、字节大小、MIME 类型和宿主文件更新时间（`updatedAt`，本地路径可读取文件 mtime 时提供）；分块产物还携带 `chunked: true`、`chunkSize` 和 `chunks`，加密产物字节仍按内容寻址。
- 顶层 index 还包含 `pending` 列表，列出所有活跃的审批/问答，包括手机看不到的会话（归档或 subagent 会话）中的请求；每个条目都带有所属会话，手机可直接回答。
- 实时阶段由 `agent/assistant-stream` 和活跃工具调用推导：`thinking`、生成/准备/工具阶段，且只包含工具名称。
- 命令解密、执行、记录到有界的 `commandResults` 列表后删除。命令结果 AAD/ID 绑定到命令身份。

### 手机侧

- 页面可见（前台）时每 2 秒轮询 `index.json`，带 `If-None-Match`；从计费角度看，304 仍然是一次 OSS GET 请求。
- index 变化时更新状态，并且只在当前会话对象 ETag 不同时获取它。打开子智能体且 index 条目还没有会话 ETag 时，App 发送 `requestSession`；下一次 index 发布该 ETag 后，再获取子会话对象。
- 打开会话/新建会话会安排一次立即轮询；发送命令后再约 350 毫秒轮询一次，并在约 1.2 秒时跟进一次。
- 命令加密后写入唯一命令对象；上传是 `uploads/` 下的加密对象。
- App UI 位于 `https://appassets.local`；OSS CORS 应允许 `*`（默认）或该源。

### 命令类型

- `send` — 提示会话（已有或新建），可带上传；普通消息使用 DSH 队列模式。新会话接受 `workspaceId` 和 `modelProvider`/`modelId`/`reasoningEffort`；子智能体子级只接受文本，并由 Host 恢复其存活的根会话后通过 DSH `subagents.prompt` 路由。
- `answer` — 审批结果或结构化问题答案。
- `steerQueued` — 将 `next-turn` 排队项移入当前轮（仅根会话；子智能体会被拒绝）。
- `requestSession` — 将已知的本地子智能体标记为下次发布会按需上传其时间线。
- `selectModel`、`setPermission`、`cancel`、`refresh`。`cancel` 对子会话使用 `subagents.interruptByUser`；子会话的模型/权限切换会被拒绝，因为子级继承权限策略。

## 7. 语义投影

- **时间线**：按时间顺序的用户消息、Assistant 文本（包括附着在工具调用消息上的叙述）、聚合过程卡片、已处理的审批记录、模型重试卡片、终止回合错误卡片，以及父会话中的 `subagent-settled`/`agent-message` 通知（停止原因、发送方 ID、安全摘要/收尾文本）。不包含工具参数、工具结果和原始思考文本。过程卡片包含步骤数、工具调用数、思考段数/字符数、耗时、各工具调用次数，以及工具失败代码/面向用户的原因（不含工具结果内容）。重试卡片显示最新重试状态、尝试次数/上限、失败消息和代码；终止错误覆盖 `turn/end` error 和崩溃中断的回合，并隐藏提供方 AUTH 诊断内容。
- **Token 用量**：累计分桶 `uncachedInputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`outputTokens`，以及派生总量和缓存命中率。实时时使用 DSH 的 `tokenUsage` 投影，否则使用事件日志回退，并采用相同的重试/替换规则。
- **会话/Workspaces**：手机默认按最近会话活动（`lastActivityAt`，最新事件时间，回退到摘要更新时间）排序的扁平列表展示，固定会话优先。可切换为不按更新排序、按 DSH Workspace 注册表顺序分组（未分组置后）；归档会话仍隐藏，空白会话在运行前隐藏。新建会话可选择一个已有 Workspace 和模型；Host 传递 `workspaceId`，并在首次提示前应用所选模型。
- **子智能体**：Host 读取父会话 `subagent/catalog` 事实和子会话 `subagent/descriptor` 身份，发布直接子级元数据和耗时，并允许手机打开只读的一次性子会话、仅展示元数据的外部任务叶子，以及可发送纯文本后续消息和停止的可继续子会话。父会话中的完成/消息通知以类似触发卡片的样式渲染，并可打开子会话。
- **队列**：`next-turn` 条目可通过 `立即发送` 转向；`next-step` 条目已经在转向中，显示在单独分组（`已加入当前轮` / `待下一步`）。
- **产物**：已展示文件按内容寻址。新的超过 8 MiB 文件会哈希并以 4 MiB 加密分块上传到 `artifacts/<id>/chunk-NNNNNN`（哈希与上传两遍都使用 `fs.readByteRange`，Host 不会把整个文件读入内存）。已有的旧单对象产物会直接复用而不再重传；手机将旧文件解密后，以不超过 1 MiB 的桥接分块流式写入 Android 下载桥，分块产物也逐块解密并按同样方式流式写入。手机预览图片、文本/Markdown/JSON/代码和沙箱 HTML；超过 3 MiB 的 HTML 拒绝预览（不截断）。下载始终是完整的解密文件。
- **待处理审批/问答**：Host 在所有 Agent scope 监听，将待处理请求同时发布到所属会话和顶层 `pending` 列表，并让手机回答与本地 DSH UI 竞争。本地链没有桌面回答者时（审批返回 `unavailable`，问题抛出 `NO_PROVIDER`）不再立即结束请求，手机仍可回答。先到者胜出，并暴露一条处理结果记录供 DSH Client 结束本地待处理 UI。已处理的审批还会投影为时间线记录。

## 8. Android 壳实现

- WebView 加载 `https://appassets.local/index.html`；`shouldInterceptRequest` 从 APK 资源提供文件。虚拟 HTTPS 源提供安全上下文并避免 `file://` 限制。
- `WebSettings.LOAD_NO_CACHE`、`clearCache(true)` 和 `Cache-Control: no-store` 响应头防止 APK 更新后出现旧 UI。
- 文件输入使用 `WebChromeClient.onShowFileChooser` 配合 `ACTION_GET_CONTENT`（单选/多选），使附件和二维码图片选择可用。
- `DshAndroid.beginDownload(name, mime)`、`writeDownloadChunk(handle, base64)` 和 `finishDownload(handle)` 在 API 29+ 通过 MediaStore 将产物流式写入 Android 公共 `Download/`（更旧版本写入应用专属存储），每次桥接分块不超过 1 MiB；`abortDownload(handle)` 会清理未完成的文件。`saveDownload(name, mime, base64)` 仅作为没有流式方法时的旧桥回退。
- Android 15+ 强制 edge-to-edge，通过按系统栏/挖孔/输入法（IME）内边距填充根容器处理。
- 外部链接使用系统浏览器打开。硬件/系统返回操作先调用 `window.__dshHandleBack()`（依次关闭产物预览、面板和输入区选择器，再将会话返回父会话或列表），否则在 WebView 历史中后退或退出。Manifest 在 API 33+ 启用 `OnBackInvokedCallback`，更旧版本由 `onBackPressed` 处理。

## 9. UI 渲染架构

- 输入区是位于内容渲染根节点之外的常驻 DOM 子树。后台轮询绝不替换 textarea、文件输入或选区状态。
- App 外壳拆分为 topbar/banner/content/sheet 根节点。会话/新会话视图中隐藏 topbar；绿色在线指示移入会话标题行。标题行为单行；徽章行为单行横向滚动。
- 会话视图的后台更新使用内容签名：实时阶段或相对时间变化不会重建时间线；只有相关元数据/会话数据变化时才重建内容。
- 当内容根节点内的文本输入（例如问题的自定义答案输入框）处于焦点时，后台渲染会延后；输入区本身从不阻塞内容更新。
- 模型、权限和附件操作是与发送/停止同一行的紧凑图标按钮。点击模型/权限打开面板，其标题和选中勾选标记反映实时当前模型/推理强度/权限；面板从最新 index 读取当前状态。
- 列表工具栏在 `最近更新` 和 `按分组` 之间切换；新会话视图提供工作区/模型选项按钮并打开选择面板。会话视图渲染可折叠的子智能体区域，带有状态/模式/耗时徽章；子会话视图显示父会话链接，隐藏模型/权限/附件控件，并且只为可继续子会话显示纯文本续接输入区。
- 父会话子智能体通知是可折叠卡片，按停止原因显示本地化标题；展开内容使用同一安全 Markdown 渲染器，并在发送方可打开时提供 `打开子会话` 操作。
- 常驻输入区上方只有一个紧凑的悬浮 `导航` 按钮，点击后打开一个包含 `顶部`/`产物` 快捷操作和轮次/用户消息列表的面板。轮次由时间线中的用户消息划分，显示文本摘要、时间、助手条数和过程条数；选择一轮会滚动到该用户消息并短暂高亮。产物按文件更新时间倒序排列，默认显示最新 3 行，可通过紧凑的切换按钮展开全部。产物行保持单行布局，在同一行显示大小和文件更新时间（`更新 HH:mm`/日期），完整时间放在 title 属性中。
- 用户和 Assistant 消息带有紧凑的 `复制` 按钮，通过剪贴板 API（并提供 `textarea`/`execCommand` 回退）复制原始消息文本。列表记住打开会话时的会话 ID 和滚动位置；从会话、新会话视图或产物预览返回时恢复该位置并短暂高亮会话卡片。产物预览打开期间保持其返回滚动位置。
- Markdown 渲染使用本地打包的 KaTeX 0.18.7 支持行内 `\(...\)`/`$...$`、展示 `\[...\]`/`$$...$$`、fenced `math`/`latex` 代码块，以及 `equation`/`align`/`gather` 环境。解析器不会把代码段/代码块和货币美元符号当作公式，提供 `\Sha`/`\Br` 宏，转义公式中的裸 `#`，并在 KaTeX 仍拒绝公式时回退为原始 TeX。KaTeX 使用不信任输入默认设置（`trust: false`）和仅 HTML 输出以减小手机 DOM；公式通过 `IntersectionObserver` 在距离视口 800px 时懒渲染，因此超长数学会话打开时不会一次性排版数千个公式。KaTeX 资源和全部 WOFF2 字体随 APK 打包，不请求 CDN。
- 产物预览是带缩放控件的模态面板（−/+/重置，25% 步进，最高 400%），图片/文本/HTML 支持双指缩放。预览 DOM 不会被后台轮询重建。
- 时间线错误、重试和审批记录卡片由时间线条目渲染。顶层 index 中的待处理审批/问答会显示在会话列表、会话视图和新会话视图中；属于其他会话的请求会标注该会话名称。
- 离线/本地渲染栈使用无框架的原生 DOM 辅助函数（`h`）；Markdown 通过使用文本节点的安全子集渲染器渲染。

## 10. 安全模型

- 配对密钥是信任根；OSS 对象在上传前加密，Host 不依赖 Bucket 私密性来保证机密性。
- 工具参数、工具结果内容和原始思考文本不会上传。过程卡片可以携带工具名称、失败代码和面向用户的失败原因；审批记录携带面向用户的工具名称和原因。子智能体目录元数据、父会话完成/消息通知和被请求的子会话时间线遵循相同规则。这些是用户可见的诊断信息，不是原始工具结果负载。
- 数学公式渲染完全在本地离线完成：KaTeX JS/CSS/字体打包在 APK 中，公式通过 `trust: false` 的 KaTeX 处理，不会把公式内容发送给渲染服务或 CDN。
- 只有 `bootstrap.json` 是 public-read；其内容是密文。拥有密文但没有配对密钥的攻击者无法恢复 STS 凭据。
- STS 限制凭据生命周期；角色/权限限定在 Bucket/前缀内。生成的开通脚本仅在开通期间临时附加 `AliyunOSSFullAccess`，随后分离。
- 按电脑开通会隔离 RAM 用户、角色、策略、AccessKey 和前缀，使一次 AccessKey 泄露可以单独吊销；旧模式共享同一个 AccessKey。Host 会记录 `pcName` 并加入 AssumeRole 会话名，便于在 ActionTrail 中关联。
- Android App 的 HTML 产物预览使用不包含 `allow-same-origin` 的沙箱，防止产物脚本读取 App 存储/配对密钥。它仍可运行自己的脚本和网络请求。
- 凭据 JSON 以 0600 权限存储在 `$DSH_HOME/dsh-oss-mobile` 下；配对密钥/状态同样是 0600。
- 配对密钥由同一设备的所有手机共享；没有按手机维度的吊销列表。轮换密钥会使所有现有手机失效。

## 11. 失败模式与限制

- DSH/电脑离线：Host 停止刷新 STS/index；手机在 Host 恢复并重写 bootstrap 之前保持离线。配对数据会保留。
- STS 过期：Host 在到期前刷新；App 在接近到期或遇到 403 时刷新 bootstrap。
- OSS 请求失败/网络变化：UI 保留最后已知状态，在下一次轮询时重试，并显示错误/toast。
- 命令投递在 Host 崩溃时不保证恰好一次：命令执行后被删除；如果 Host 在删除前崩溃，重试可能重复非幂等操作。命令结果在 `index.json` 中限制为 30 条。
- 只同步最新 40 个普通根会话；归档会话隐藏。子智能体元数据每个根最多 60 条、总共最多 200 条，子会话正文按需加载。外部任务条目没有本地子会话；一次性子会话只读；可继续子会话接受纯文本后续消息和停止，但不支持切换模型/权限、附件或队列转向。
- 产物写入每个会话最多 1000 个（`MAX_ARTIFACTS_PER_SESSION`），单文件受 `maxArtifactBytes` 限制（默认 1024 MiB）；新的超过 8 MiB 文件按 4 MiB 分块，旧的单对象产物仍可读取，手机展示收到的全部产物，默认先显示最新 3 个并提供展开全部。
- KaTeX 支持常见 LaTeX 数学语法，但不支持所有宏包/环境（例如 `multline` 或 `eqnarray`）；被拒绝的公式会回退显示原始 TeX，而不会丢失。超长数学消息按公式懒渲染，因此视口外的公式在接近视口前保持原始 TeX。
- 没有 App 内实时摄像头二维码扫码；没有任意队列编辑/删除/分叉（fork）；没有目标编辑；时间线中不内联预览图片。
- 多台手机共享同一个配对密钥，不存在按设备维度的身份/吊销列表。

## 12. 构建、测试与发布

- `cd dsh-oss-mobile && npm test` 运行 Node 测试套件（加密、时间线/隐私、子智能体通知/目录与按需发布、续接/停止和 requestSession 路由、新建会话的工作区/模型选择、凭据解析/导入、包括无回答者回退的审批/问答竞态、错误/重试/审批投影、队列、实时阶段、Token 用量、Workspaces、命令、Client 处理结果同步、STS 有效期）。
- `cd android && ./build.sh` 需要 JDK 11+（推荐 JDK 17+）、Android SDK Platform 37 和 Build-Tools 37+；输出 `DSH-Mobile.apk`。
- APK 和源码通过仓库分发；Release 由带标签的提交创建并附加 APK（`dist/DSH-Mobile.apk`）。
- 插件索引及上架方式见 [MARKET.zh.md](MARKET.zh.md)；DSH 当前没有内置的官方统一插件市场，而是使用自定义插件索引。
