# dsh-oss-mobile — DSH OSS Mobile

[English](README.md) | 中文

需要 DSH `>=0.3.0-0`（包含所有 0.3.0 预发布版及更新版本；已测试 0.3.0-rc.4、0.4.0-rc.1 和 0.4.0-rc.2）。DSH 0.1/0.2 不在官方支持范围内，也未做端到端验证。

这是一个 DSH Web Host 组合包，以及通过阿里云 OSS Bucket 提供 UI 的 Android App。所有应用负载都使用 AES-256-GCM 端到端加密；OSS 仅作为传输通道。手机分发方式是仓库根目录下的 **Android APK**（`dist/DSH-Mobile.apk` / GitHub Releases）；`pwa/public/` 中的 UI 资源会打包进该 APK。

## 提供的功能

- **DSH 设置 → OSS 手机桥**（`设置 → OSS 手机桥`）：OSS 配置向导（一键凭证 JSON 导入、凭据文件、RoleArn、Bucket、Region、Endpoint、Prefix）、配对二维码和链接、实时 bridge 状态，以及分步连接测试（凭据 → STS AssumeRole → List → Put/Get/Delete → CORS）。
- **Android App UI**：通过粘贴链接或二维码图片配对，在多台电脑间切换；列表默认按最近会话活动排序（置顶会话优先），也可以切换为不按更新排序、按 DSH Workspaces 分组的视图（与 DSH Web 侧边栏相同的分组/顺序，`未分组` 分组置后；隐藏归档会话）。查看每个会话的累计 Token 用量和缓存命中率（`累计 … tok · 缓存命中 …%`，与 DSH Web 的每会话 Token 总量一致），折叠/展开分组，新建会话时选择已有工作区和模型，跟随事件时间线（用户消息、Assistant 回复和叙述（包括工具调用附带的文本）、包含工具失败代码/原因的折叠聚合过程卡片、模型重试卡片、终止错误卡片、已处理的审批记录，以及父会话中的子智能体完成/消息通知），可复制用户和 Assistant 的消息文本，回答审批和问题，通过输入区图标控件切换模型和权限模式，随消息上传文件，使用 `/` 斜杠命令候选，预览 `present` 工具展示的产物（图片、纯文本/Markdown/JSON/代码和沙箱 HTML）并支持缩放控件和双指缩放，还可以下载产物。Markdown 渲染通过本地打包的 KaTeX 0.18.7 离线支持 LaTeX 数学公式：行内 `\(...\)` 和 `$...$`、展示 `\[...\]` 和 `$$...$$`、fenced `math`/`latex` 代码块，以及 `equation`/`align`/`gather` 环境；提供 `\Sha` 和 `\Br` 宏，公式中的裸 `#` 会被转义，货币美元符号和代码段保持字面显示。超长数学会话中 KaTeX 会按公式接近视口时懒渲染。输入区上方只有一个紧凑的悬浮 `导航` 按钮，点击后打开包含 `顶部`/`产物` 快捷操作和轮次/用户消息列表的面板（点击某轮会滚动到该用户消息，并显示后续 Agent 回复）。产物按更新时间排序，默认显示最新 3 个，可按需展开全部；每个产物行在同一行紧凑显示文件大小和更新时间。从会话或产物预览返回时会恢复到打开该会话时在列表中的位置，Android 系统返回操作会依次关闭产物预览、面板，再将会话返回列表。每个会话视图都有子智能体区域（显示运行数量）列出直接子级，展示状态/耗时/模式和按需加载的子会话：可继续子级接受后续文本消息和停止，一次性子级为只读，外部任务只展示目录元数据。所有会话的待处理审批/问题会显示在会话列表、会话视图和新会话视图中，自动滚动到可见位置，并可通过输入区上方的跳转按钮到达。
- **实时状态与队列**：列表页保留 DSH Mobile 顶栏；进入会话后隐藏顶栏，连接指示移入标题行，粘性会话标题显示 Agent 当前正在做什么（`思考中…`、`生成回复中…`、`准备调用工具：…`、`正在执行工具：bash`），只使用阶段和工具名称——绝不包含原始思考文本或工具参数。回合运行期间发送的消息会显示在手机的 `排队中` 面板中，包含文本/文件和 `立即发送` 按钮；点击后通过 DSH 队列 `steer` 将排队项移入当前回合。转向后，该条目移入单独的 `已加入当前轮` 分组并标记 `待下一步`，直到下一步开始。

## 插件索引（「发现」标签页）

DSH 0.4.0-rc.2 没有内置的官方统一插件市场；其实验性 **Custom plugin indexes（自定义插件索引）** 组合包提供 **发现** 标签页，用户可在其中添加索引源 URL。本仓库发布：

```text
https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json
```

打开 **插件**，在 **实验性插件** 下开启 **自定义插件索引**，然后 **发现 → 添加索引源** 并粘贴 URL。该索引从本仓库固定提交的 Git 安装 `dsh-oss-mobile`（无需发布 npm 包）。发布与更新说明见仓库的 `docs/MARKET.md` / `docs/MARKET.zh.md`。

## 使用方式

1. 开通阿里云。最简单的方式是在阿里云 Cloud Shell 中为每台电脑使用不同名称运行仓库的 `scripts/aliyun-oneclick.sh --pc-name <电脑名>`；它会为该电脑创建独立的 RAM 用户/角色/策略和 AccessKey，默认使用前缀 `dsh-oss-mobile/<电脑名>`，并输出 JSON 凭据块。不传 `--pc-name` 时保留旧的共享名称，仅适合单一部署。可选的 `--allowed-ip <ip/cidr>` 会限制该配置的 `sts:AssumeRole` 来源地址，并打印仅在 RAM 控制台完成的 AccessKey 网络访问限制步骤；请使用电脑稳定的公网出口 IP/CIDR，更换网络可能导致 AssumeRole 被拒绝。重复执行会跳过已有的 RAM 用户、角色、策略和策略绑定，除非传入 `--update-existing`；如果用户已有 AccessKey，则跳过 AccessKey/Bucket 设置并正常退出，除非传入 `--new-access-key` 或先删除旧 Key。
2. 将该目录作为 DSH 组合包安装（插件 → 添加插件，或使用 `plugin_manager` 的 `install_bundle` 指定包目录）。
3. 打开 **设置 → OSS 手机桥**，将该电脑自己的 Cloud Shell JSON 粘贴到 **一键凭证 JSON**，点击 **保存并生效**。每台电脑必须使用自己的 JSON。插件将其写入 `$DSH_HOME/dsh-oss-mobile/credential.json`（权限 `0600`），填入 RoleArn/Bucket/Region/Endpoint/Prefix，并记录 `pcName`。仍可手动填写：凭据文件路径（文本或 JSON）、RoleArn、Bucket、Region 和 Prefix；Endpoint 留空时推导为 `oss-<region>.aliyuncs.com`。
4. 点击 **测试连接**。CORS 步骤接受允许 `*` 或 Android App 虚拟来源 `https://appassets.local` 的规则（一键脚本配置 `*`）。
5. 构建/下载 Android APK（仓库 `dist/DSH-Mobile.apk` 或 GitHub Releases）并安装到手机。在 App 中粘贴设置页的配对链接或选择二维码图片。App 直接与 OSS 通信，不需要手机 Web/局域网服务器。

## 协议与安全

- **配对密钥**：32 个随机字节，只出现在配对二维码/链接中。它是所有对象的 AES-256-GCM 密钥；丢失它等同于丢失配对。
- **按电脑独立凭据**：`--pc-name` 为一台电脑创建独立的 RAM 用户、角色、策略、AccessKey 和前缀（默认 `dsh-oss-mobile/<电脑名>`），因此某台电脑的 AccessKey 泄露时可以单独吊销，不影响其他电脑。Host 会保存配置名称、在设置页显示，并把它加入 AssumeRole 会话名用于审计。不传 `--pc-name` 的旧模式会在多台电脑间共享一个 AccessKey。阿里云目前仅在 RAM 控制台提供永久 AccessKey 的网络访问限制；`--allowed-ip` 会为 `sts:AssumeRole` 添加 `acs:SourceIp` 条件，并打印控制台配置步骤。
- **公开对象**：只有 `<prefix>/<deviceId>/bootstrap.json` 是 public-read。它是包含当前短期 STS 凭据、Bucket/Endpoint/前缀和设备元数据的 AES-256-GCM 信封。Bucket 本身保持私有。
- **STS**：Host 使用凭据文件中的 RAM 凭据，按 `stsDurationHours`（默认 12 小时，范围 0.25–12 小时，与阿里云 43200 秒上限一致）调用 `AssumeRole`，缓存凭据并在剩余不足 15 分钟时刷新（同时重写 bootstrap 对象）。阿里云会把实际有效期截断到 RAM 角色的 `MaxSessionDuration`（3600–43200 秒）；要获得最长受支持会话，请将角色上限设为 43200 秒。App 在凭据接近到期或请求返回 403 时从公开 bootstrap 对象刷新。
- **基于 ETag 的状态同步**：Host 仅在明文内容变化时写入 `index.json` 和每会话 `sessions/<id>.json`；App 发送 `If-None-Match`，内容未变时收到 `304`。根会话对象按需获取，且仅在 index 中 ETag 变化时获取。子智能体目录元数据包含在 index 中；只有手机通过 `requestSession` 请求某个子会话后，Host 才会上传该子会话的 `sessions/<id>.json` 正文。
- **命令**：App 在 `commands/<time-id>.json` 下写入加密的一次性对象；Host 列出、解密、执行，在 index 中记录一条有界结果条目，然后删除命令。命令 AAD 绑定到命令 ID；状态/产物 AAD 绑定到对象身份。
- **审批与问题**：Host 插件在所有 Agent scope 监听 `approval/request` 和 `user-questions/request`，并在两个 waterfall 前插入回答者。它把每个待处理请求同时发布到所属会话和顶层 index 列表，因此隐藏、归档或 subagent 会话中的请求也能在手机上看到。它让手机回答与本地 DSH UI 链竞争。本地链没有桌面回答者时（审批返回 `unavailable`，问题抛出 `NO_PROVIDER`）不再立即结束请求，手机仍可回答。先作答者胜出；手机胜出时，Host 推送一条短期处理结果记录，DSH Client 插件轮询该记录以结束本地待处理卡片，使电脑侧 UI 消失。重复回答会被拒绝。
- **绝不上传到手机**：单次工具参数、工具结果内容、原始思考文本。工具调用附带的 Assistant 叙述会上传，以便排队/转向的回答在手机上可见。过程卡片携带步骤数、工具调用数、思考段数/字符数、耗时、各工具调用次数，以及工具失败代码和面向用户的原因（不含工具结果内容）。审批记录携带面向用户的工具名称和原因。用户消息和最终 Assistant 文本会按需上传。子智能体目录标签/名称、耗时/Token 元数据、父会话完成/消息通知以及已打开的子会话时间线遵循相同规则。KaTeX 及其字体打包在 APK 中；数学排版不请求 CDN，并使用 KaTeX 默认的不信任输入策略。
- **产物**：通过 `present` 工具声明的文件（`deliverables/presented`）在 Host 上读取、AES-256-GCM 加密、上传到 `artifacts/<id>`（新的超过 8 MiB 文件使用 4 MiB 认证加密分块，位于 `artifacts/<id>/chunk-NNNNNN`，每块 AAD 为 `artifact:<id>:<index>`；如果已有相同内容 ID 的旧单对象产物，则直接复用而不再重传），并在会话中列出预览和下载操作。手机端所有 Android 下载都通过下载桥（begin/write/finish/abort）以不超过 1 MiB 的桥接分块流式写入，因此 WebView 桥不会收到整个文件的单个 Base64 字符串；旧的单对象产物也会解密后按同样方式流式写入。图片用 `<img>` 渲染，文本/Markdown/JSON/代码在 App 中渲染，HTML 在不带 `allow-same-origin` 的沙箱 iframe 中渲染，因此产物脚本无法访问 App 存储或配对密钥。最大 3 MiB 的 HTML 可在沙箱预览中渲染；更大的 HTML 文件显示明确的“不支持预览”提示（绝不展示截断/损坏页面）。文本/代码预览上限为 512 KiB 并显示截断提示；下载始终提供完整文件。图片/文本/HTML 预览支持 25% 步进缩放、重置和双指缩放。
- **上传**：手机上选择的文件会加密并上传到 `uploads/<id>`；Host 解密后通过 DSH 的 `fileUploads` 服务暂存，附加到待发送提示，并删除中间对象。

## 目录结构

- `index.js` — Host 插件入口、路由和事件接线。
- `lib/` — bridge 运行时、时间线投影、STS/OSS 客户端、加密、凭据/状态、二维码。
- `client.js` — DSH Web Client 插件：设置页和本地待处理 UI 处理结果同步。
- `pwa/public/` — 构建时打包进 Android APK 的 UI 源码。
- `pwa/bin.mjs` — 仅用于开发者预览的可选服务器；Android App 不需要，也不是手机分发路径。
- `docs/DETAIL.md`、`docs/DETAIL.zh.md` 和 `docs/preview.svg` — 本地化插件详情文档，以及 DSH 插件详情页展示的唯一共享功能插图。
- `../android/` — Android WebView 封装和生成 `DSH-Mobile.apk` 的构建脚本。
- `../scripts/aliyun-oneclick.sh` — Cloud Shell 一键开通脚本（RAM 角色/策略 + AccessKey + Bucket + CORS）。
- `vendor/`、`pwa/public/vendor/` — Apache-2.0 的 `qrcode-generator`、`jsQR`，以及 MIT 的 `@noble/ciphers` / `@noble/hashes` 回退实现；许可证保留在各自旁边。
- `pwa/public/vendor/katex/` — 用于离线数学渲染的 MIT KaTeX 0.18.7 JS/CSS 和 WOFF2 字体（许可证保留在旁边）。

## 限制

- 手机 App 是 Android APK；UI 不支持作为手机 Web 部署路径（`pwa/bin.mjs` 中的开发者预览服务器仅用于本地 UI 调试）。
- 二维码配对接受粘贴的链接或通过 Android 文件选择器选择的二维码图片；App 内没有实时摄像头扫码器。
- Bucket 必须允许所需的 CORS 规则（一键脚本配置 `*`）；连接测试会报告缺失规则，但不会修改 Bucket 配置。
- 根会话最多同步最新 40 个普通会话（归档会话和未运行的空白会话隐藏）；子智能体嵌套在父会话下，不挤占根列表，每个根最多 60 个、总共最多 200 个元数据条目。子会话正文按需上传。一次性子会话只读，外部任务没有本地会话，可继续子会话只接受纯文本后续消息和停止（不开放子会话的模型/权限切换、附件和队列转向）。分组遵循 Host Workspace 注册表顺序；手机端未复制 DSH Web 的 workspace-tree 模式。手机的「新会话」流程会在一步中发送第一条消息，并使用所选工作区和模型，因此新会话会在该消息创建它之后出现。
- 源文件已变化的旧内容寻址产物对象不会自动垃圾回收。
- Host 每个会话最多上传 1000 个产物（单个文件默认最多读取 1024 MiB，可通过 `maxArtifactBytes` 配置）；新的超过 8 MiB 文件按 4 MiB 分块上传，旧的单对象产物仍通过流式下载路径读取；手机展示收到的全部产物，默认先显示最新 3 个并提供展开全部。
- 超出其请求生命周期的继续/超时 `ask_user_question` 卡片不会提供给手机；活跃的审批/问题请求会提供。
- 目标（Goal）展示为只读；创建/编辑目标、任意队列编辑/删除和分叉（fork）不提供给手机。可以从手机发起新对话；普通发送会排队，而 `立即发送` 将现有排队项转向当前运行中的回合。
- Assistant 回复渲染安全 Markdown 子集（标题、列表、表格、围栏/行内代码、强调和 http(s) 链接；非 Web 链接目标以文本显示）。产物来自 `present` 工具；时间线中不内联渲染图片预览。
- Bridge 设置和配对密钥位于 `$DSH_HOME/dsh-oss-mobile/state.json`（权限 0600），不在 profile patch 中。
