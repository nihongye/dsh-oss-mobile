# DSH OSS Mobile — 验证摘要

[English](VERIFICATION.md) | 中文

最后更新：2026-12-31

这是一份经过脱敏的技术验证摘要，刻意不包含本机路径、账号标识、Bucket 名称、设备 ID、配对密钥和私有会话内容。

## 组件

- **Host 组合包**：`dsh-oss-mobile` — DSH Web Host 插件，提供设置页（`OSS 手机桥`）、配对链接/二维码、bridge 运行时、STS/OSS 传输、按电脑的 `pcName` 配置与审计 RoleSessionName、时间线投影（错误、重试、审批、工具失败）、带顶层待处理列表的审批/问答、队列和实时阶段发布。
- **Android App**：`android/` — WebView Activity，打包 `dsh-oss-mobile/pwa/public/` 中的 UI 资源，目标 Android API 37（minSdk 24）。这是受支持的手机分发方式；`pwa/bin.mjs` 仅用于开发者预览。最新构建：v1.10（versionCode 11）。
- **一键开通脚本**：`scripts/aliyun-oneclick.sh` — 在阿里云 Cloud Shell 一键创建 RAM 用户、角色、策略、AccessKey、私有 Bucket 和 CORS；`--pc-name` 创建按电脑的身份和前缀，`--allowed-ip` 可选限制 `sts:AssumeRole`。
- **插件索引**：`market/index.json` — 用于「发现」标签页的 DSH 格式 1 自定义插件索引；`scripts/make-market-index.mjs` 根据包清单和图标重新生成。

## 已验证行为

1. **单元测试**：`npm test` 的 29 项测试全部通过，覆盖：
   - AES-256-GCM JSON/二进制信封与 AAD 绑定；
   - 按事件排序的时间线、聚合过程卡片，且不泄露原始思考、工具参数或工具结果；
   - 工具调用附带的 Assistant 叙述会保留，但不泄露思考/工具参数；
   - 文本/JSON 凭据文件解析，以及使用虚拟测试数据的一键 JSON 导入/回填，包括按电脑的 `pcName` 规范化和 `RoleSessionName` 构造；
   - 审批/问答竞态（手机先作答时胜出，推送一次处理结果并结束本地待处理 UI），包括本地链没有回答者（`unavailable`/`NO_PROVIDER`）时必须继续等待手机的情况；
   - 已处理审批记录、工具失败元数据、模型重试卡片和终止回合错误会被投影，且不泄露工具负载；提供方 AUTH 诊断内容会被隐藏；
   - 即使请求所属会话不出现在手机会话列表中，发布的 index 仍包含顶层待处理请求列表；
   - 命令分发（发送/新会话/斜杠命令/上传、拒绝重复作答、模型/权限、`steerQueued`）、队列提取和 Assistant 流阶段跟踪；
   - 累计 Token 用量分桶和缓存命中率与 DSH Web 一致（包括 Assistant 尝试和重试替换）；
   - Workspace 注册表顺序、成员关系、归档和固定身份用于手机分组；
   - STS 有效期默认 12 小时，并限制在阿里云允许的 0.25–12 小时范围内；
   - 配对链接指向 Android App 的来源，并携带加密 OSS bootstrap 负载。

   Cloud Shell 开通脚本 `scripts/aliyun-oneclick.sh` 已通过语法检查，并在旧模式和按电脑模式下通过 `--dry-run` 测试（包括自定义前缀/基础名称以及无效 PC 名称/IP 的拒绝）。使用模拟 `aliyun` CLI 验证了按电脑模式的完整流程（RAM 用户/角色/策略/角色密钥创建、`MaxSessionDuration=43200`、临时附加/分离 OSS 策略、包含 `pcName` 和按电脑前缀的 JSON 输出）；生成的 `sts:AssumeRole` 策略包含 `IpAddress`/`acs:SourceIp` 条件。使用模拟环境验证了已有用户/角色/策略/绑定和 AccessKey 时重复执行不会进行任何 RAM 写操作，并以 0 退出。pip 安装带有有限重试和阿里云 PyPI 镜像回退，临时 `AliyunOSSFullAccess` 权限只在 `oss2` 可用后附加。由于模拟环境没有 `oss2`，OSS 设置步骤被跳过。未对测试账号执行真实 RAM 开通，因为现有运行时 RAM 用户刻意不具备 RAM 管理员权限。当前阿里云文档中永久 AccessKey 的网络访问限制仅在控制台提供，因此脚本只校验并打印该步骤，不调用 API。

2. **阿里云 STS + OSS 协议**：
   - STS `AssumeRole` 配合私有 Bucket；仅 bootstrap 对象 public-read，其余对象均为私有；
   - 按配置请求 STS 有效期（`stsDurationHours`，默认 12 小时，范围 0.25–12 小时）；阿里云会按角色的 `MaxSessionDuration` 截断实际有效期；
   - 加密 bootstrap 刷新，以及带条件的 index/session GET（200/304）；
   - 产物加密/上传/下载；
   - 连接向导中的 CORS 预检和缺失规则提示。

3. **DSH 兼容性**：
   - 组合包可在 DSH `0.4.0-rc.2`（当前 Host）上运行，此前在 `0.4.0-rc.1` 和 `0.3.0-rc.4` 上验证过；
   - `engines.dsh` 为 `>=0.3.0-0`，因此 DSH 的 semver 检查（包含预发布版）会接受 0.3.0 预发布版、0.3.x、0.4.x 及更新版本；
   - 0.1/0.2 系列不在官方兼容范围内，也未做端到端验证。对 0.1.7-rc.2 和 0.2.3-alpha.4 的静态检查找到了相关服务方法，但这不能构成运行时保证。

4. **手机 UI**（打包进 Android 的资源；渲染行为也在桌面 Chromium 的移动视口中检查过）：
   - 粘贴链接和二维码图片配对；多设备切换；重载后保留配对；
   - 会话列表按桌面 Workspace 注册表顺序分组，未分组会话置后，隐藏归档会话，组头可折叠；
   - 列表视图保留顶栏；进入会话/新会话视图后隐藏顶栏，绿色在线指示移入标题行；紧凑两行粘性标题（标题/时间行 + 单行横向滚动徽章行）；
   - 会话卡片和会话标题中显示累计 Token 用量与缓存命中率；
   - 事件时间线包含 Assistant 叙述、安全 Markdown 子集、包含失败工具代码/原因的折叠过程卡片、模型重试卡片、终止回合错误卡片、已处理审批记录，以及实时阶段（`思考中`、生成中、准备/执行工具，仅显示工具名）；
   - 模型、权限和附件按钮与发送/停止处于同一行，均为紧凑图标按钮；模型/权限面板读取实时状态；
   - 排队消息显示 `立即发送`；`steerQueued` 将条目移入「已加入当前轮」分组；
   - 手机上可新建会话、使用斜杠命令候选、添加附件并上传、回答审批/问答；
   - 待处理审批/问答来自顶层 index，显示在会话列表、会话视图和新会话视图中；跨会话请求会标注所属会话；
   - 产物预览支持图片、文本/Markdown/JSON/代码和沙箱 HTML（无 `allow-same-origin`），支持 25% 步进缩放（最高 400%）、重置和双指缩放；超过 3 MiB 的 HTML 显示明确的“不支持预览”提示；文本预览在 512 KiB 处截断并提示；下载始终为完整文件；
   - 输入区常驻且位于内容渲染根节点之外；后台轮询使用内容签名，因此焦点、文本和 DOM 节点身份在更新后得以保留；
   - 预览 DOM 在后台轮询期间保持，可关闭后重新打开。
   - 无头 Chromium 测试框架使用合成状态加载了更新后的移动端源码，验证了会话/列表/新会话视图中的错误、重试、AUTH 内容隐藏、审批记录、工具失败和全局待处理卡片，且没有页面错误。

5. **Android 壳**：
   - 目标 API 37（minSdk 24），已在 Android 17 设备上安装并启动；
   - 已使用更新后的资源构建 v1.10（versionCode 11）；已检查 v1.10 APK 的包元数据和打包资源，但本次构建没有连接 Android 设备进行安装测试；
   - 从虚拟 HTTPS 源 `https://appassets.local` 加载打包资源，不依赖任何 Host Web 服务；
   - 处理 edge-to-edge 系统栏内边距；文件选择器和产物下载桥已完成结构验证；
   - WebView 层的资源响应禁用缓存，因此更新 APK 会立即加载最新 UI 资源。

6. **插件索引**：
   - `market/index.json` 已使用 DSH 的 `@deepseek-ai/dsh-plugin-market-index` 解析器和安装目标 API 验证；图标为内联 SVG data URL，版本来源为固定提交的 Git；
   - 从索引推导出的 Git 安装 spec 已使用 pnpm 12.23 在干净的临时项目中安装成功，得到包含详情文档和中文 README 的 `dsh-oss-mobile` 0.2.2；
   - 索引 URL 通过 HTTPS 从 GitHub raw 提供并返回 HTTP 200；在 DSH「发现」标签页中添加该索引源并经由 UI 安装属于用户手动步骤，本次验证未端到端执行。

## 未验证 / 限制

- 当前安装的 DSH 0.4.0-rc.2 没有官方统一插件市场；上架就是托管自定义索引源并分享其 URL。
- 经由「发现」UI 安装本组合包尚未端到端验证；包的 Git 安装 spec 已用 pnpm 验证，且未发布 npm 包。
- App 内未实现实时摄像头扫码；二维码配对使用粘贴链接或从 Android 文件选择器选择图片。
- 多电脑切换是针对第二个快照 bridge 验证的，未同时运行两个 Host 进程验证。
- 按电脑模式仍会在每台电脑上使用长期 RAM AccessKey（本地没有 OIDC IdP 时的官方退路）；它缩小了影响范围并支持按电脑吊销，但没有消除 AK。旧模式共享一个 AccessKey。阿里云永久 AccessKey 的网络访问限制仅在控制台提供；`--allowed-ip` 会为 `sts:AssumeRole` 添加 `acs:SourceIp` 条件并打印控制台步骤，但未对测试账号实际执行该阿里云策略。
- Bucket CORS 必须预先存在；向导只测试，不修改 Bucket 策略。
- 手机端有意不提供目标编辑、任意队列编辑/删除和分叉。
- 构建 Android APK 需要本机 Android SDK 和 JDK；APK 通过 `dist/DSH-Mobile.apk` 和 GitHub Releases 分发，不通过 npm。
