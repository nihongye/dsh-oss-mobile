# DSH OSS Mobile

[English](README.md) | 中文

一个 DSH Web Host 组合包和一个 Android App，通过阿里云 OSS Bucket 把运行 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）的电脑与手机连接起来。应用状态和命令使用 AES-256-GCM 端到端加密；OSS 仅作为传输通道。手机端使用 **Android App**；UI 资源已打包进 APK，手机不需要局域网 Web 服务。

## 仓库结构

- [`dsh-oss-mobile/`](dsh-oss-mobile/) — DSH Host 插件、Web 设置页、打包进 Android App 的 UI 源码和单元测试。它本身也是可加载的 DSH 组合包（`dsh-oss-mobile`）。
- [`android/`](android/) — Android WebView App。`build.sh` 将 UI 资源复制进 APK 并生成独立 App。
- [`scripts/aliyun-oneclick.sh`](scripts/aliyun-oneclick.sh) — 在阿里云 Cloud Shell 一键开通 RAM 角色、AccessKey、Bucket 和 CORS 的脚本。
- [`dist/DSH-Mobile.apk`](dist/DSH-Mobile.apk) — 最新构建的 APK（也作为 GitHub Release 附件）。
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — 架构与实现说明。
- [`docs/SECURITY.md`](docs/SECURITY.md) — 安全设计、威胁模型与部署检查清单。
- [`docs/COST.md`](docs/COST.md) — 存储、请求与流量成本估算。
- [`docs/MARKET.md`](docs/MARKET.md) — DSH 插件索引发布与安装说明。
- [`market/index.json`](market/index.json) — 可直接添加到 DSH 实验性「发现」标签页的自定义插件索引。
- [`VERIFICATION.md`](VERIFICATION.md) — 验证摘要。
- [`LICENSE`](LICENSE) — MIT。

中文版文档：[`README.zh.md`](README.zh.md)、[`dsh-oss-mobile/README.zh.md`](dsh-oss-mobile/README.zh.md)、[`docs/ARCHITECTURE.zh.md`](docs/ARCHITECTURE.zh.md)、[`docs/SECURITY.zh.md`](docs/SECURITY.zh.md)、[`docs/COST.zh.md`](docs/COST.zh.md)、[`docs/MARKET.zh.md`](docs/MARKET.zh.md)、[`VERIFICATION.zh.md`](VERIFICATION.zh.md)。

## 插件索引（「发现」标签页）

DSH 0.4.0-rc.2 没有内置的官方统一插件市场，也没有默认索引源。DSH 提供了实验性的 **Custom plugin indexes（自定义插件索引）** 组合包，为「插件」页增加 **发现** 标签页。本仓库发布了格式 1 的插件索引：

```text
https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/market/index.json
```

使用方式：打开 **插件**，在 **实验性插件** 下开启 **自定义插件索引**，然后打开 **发现 → 添加索引源** 并粘贴该 URL。选择 DSH OSS Mobile，确认固定到提交的 Git 来源后安装。同一个索引也可以托管在 GitHub Pages 或任意 HTTPS 静态主机上。格式、索引生成和更新发布方式见 [`docs/MARKET.zh.md`](docs/MARKET.zh.md)。

## 快速开始

### 1. 开通阿里云（在 Cloud Shell 一键完成）

细粒度的 RAM 配置（RAM 用户 + 角色 + 信任策略 + 限定范围的 OSS 策略 + AccessKey + Bucket + CORS）已由 `scripts/aliyun-oneclick.sh` 自动化。推荐使用阿里云 Cloud Shell，它已登录账号，无需把管理员 AccessKey 粘贴到 DSH。

1. 登录阿里云控制台，打开 **Cloud Shell**。
2. 下载并运行脚本：

   ```sh
   curl -fsSL https://raw.githubusercontent.com/nihongye/dsh-oss-mobile/main/scripts/aliyun-oneclick.sh -o /tmp/aliyun-oneclick.sh
   bash /tmp/aliyun-oneclick.sh --pc-name my-laptop
   ```

   **每台电脑使用不同的 `--pc-name` 运行一次脚本**。按电脑模式会创建带名称后缀的独立 RAM 用户、角色、策略和 AccessKey，并默认使用前缀 `dsh-oss-mobile/<pc-name>`。按回车接受其余默认值（地域 `cn-shanghai`、自动生成 Bucket、按电脑的前缀、CORS 来源 `*`），或传入 `--region cn-shanghai --bucket my-bucket --yes` 等参数。不传 `--pc-name` 时，脚本保留旧的共享名称（`dshossmobile`/`dshossrole`/`dsh-oss-mobile-*`），只适合单一共享部署。可选的 `--allowed-ip <ip/cidr>` 会限制该配置的 `sts:AssumeRole` 来源地址，并打印仅在 RAM 控制台完成的 AccessKey 网络访问限制步骤；请使用电脑稳定的公网出口 IP/CIDR，更换网络可能导致 AssumeRole 被拒绝，需要更新策略。重复执行是幂等的：已有的 RAM 用户、角色、策略和策略绑定默认跳过，只有传 `--update-existing` 才更新现有角色/策略。如果 RAM 用户已有 AccessKey，脚本会跳过 AccessKey 创建和 Bucket/CORS 设置并正常退出；可以复用之前保存的 JSON，或者传 `--new-access-key`（或删除旧 Key）来生成新凭据。脚本只创建/更新自己的 RAM 用户/角色/策略、私有 Bucket 和 CORS，并输出一次 JSON 凭据块。
3. 复制该 JSON 并妥善保密——其中包含 `AccessKeySecret`。

### 2. 安装 DSH 组合包并导入凭据

1. 将 `dsh-oss-mobile/` 作为 DSH 组合包安装（插件 → 添加插件、自定义插件索引的「发现」标签页，或使用插件管理器选择该包目录）。
2. 打开 **设置 → OSS 手机桥 → 一键凭证 JSON**，粘贴**该电脑自己的** Cloud Shell JSON，点击 **保存并生效**。每台电脑必须导入属于自己的 JSON，不要复用其他电脑的凭据文件。插件将其保存为 `~/.dsh/dsh-oss-mobile/credential.json`（权限 `0600`），自动填入 RoleArn/Bucket/Region/Endpoint/Prefix，并记录电脑配置名称。
3. 执行 **测试连接**。五个步骤（凭据 → STS → List → 读写删 → CORS）应全部通过。
4. 保持电脑上的 DSH 运行。手机无需访问电脑的局域网地址，只与 OSS 通信。

如果希望手动填写凭据，向导仍然接受凭据文件路径和 RoleArn/Bucket/Region/Endpoint/Prefix 字段。STS 有效期默认为 12 小时，可在 0.25–12 小时范围内调整；阿里云还会受 RAM 角色 `MaxSessionDuration` 上限约束（一键脚本会将其设为 43200 秒）。

### 3. 安装 Android App

从 GitHub Releases 或 [`dist/DSH-Mobile.apk`](dist/DSH-Mobile.apk) 下载最新 APK，传输到 Android 手机并安装（需要允许安装未知来源应用；在旧版本上覆盖更新会保留 App 的配对数据）。

首次启动：

1. 在 DSH **设置 → OSS 手机桥** 中复制 **配对链接**，或保存/展示配对二维码图片。
2. 在 Android App 中粘贴配对链接，或选择二维码图片（App 会打开 Android 文件选择器；也可以先用系统相机拍摄二维码照片）。
3. 选择电脑并开始使用。App 直接连接 OSS，不需要电脑提供网页服务。

手机默认按最近会话活动排序（置顶会话优先），并可在顶部切换为不按更新排序、按 DSH Workspaces 分组的视图。手机支持查看累计 Token 用量/缓存命中统计和实时阶段；支持子智能体（会话内的子智能体列表及状态/耗时、父会话中的完成与消息通知、只读的一次性或外部条目、按需加载子会话内容，以及可继续子智能体的后续消息和停止）；跟随包含工具调用之间 Assistant 叙述、模型重试、终止错误和工具失败的事件时间线；使用本地打包的 KaTeX 离线渲染 LaTeX 数学公式，支持行内 `\(...\)`/`$...$`、展示 `\[...\]`/`$$...$$`、fenced math 以及常见 equation/align/gather 环境（超长数学会话按公式懒渲染）；可复制用户和 Assistant 的消息内容；提供一个紧凑的悬浮 `导航` 按钮，打开一个包含顶部/产物快捷操作和轮次/用户消息列表的导航面板；从会话或产物预览返回时可回到会话在列表中的位置（包括 Android 系统返回操作）；查看审批记录；回答任意会话的审批/问答；在输入区切换模型/权限模式；上传文件和使用 `/` 命令；新建会话时选择已有工作区和模型；查看排队消息；并以缩放方式预览/下载产物。产物按文件更新时间排序，默认显示最新 3 个，可展开显示全部；每个产物行在同一行内紧凑显示文件大小和更新时间。新的大产物在 Host 端按 4 MiB 分块进行认证加密上传；所有 Android 下载都以不超过 1 MiB 的桥接分块流式写入下载目录（旧的单对象大产物也会解密后按同样方式流式写入），1 GiB 文件不会以单个巨大 Base64 字符串跨 WebView 桥传输。

### 从源码构建 Android App

依赖：`PATH`/`JAVA_HOME` 中有 Java 11+（推荐 JDK 17 或更新；Android Build-Tools 的 `d8` 需要 Java 11+），Android SDK Platform 37 和 Android Build-Tools 37+（或兼容的更新版本）。设置 `ANDROID_SDK_ROOT` / `ANDROID_HOME`（或直接指定 `BUILD_TOOLS` 和 `ANDROID_JAR`）。

```sh
cd android
chmod +x build.sh
./build.sh
```

脚本会从 `../dsh-oss-mobile/pwa/public/` 刷新 `assets/www/`（排除可下载的 APK），使用 `aapt2`、`javac`、`d8` 和 `zipalign` 编译 WebView Activity，首次运行时创建本地调试密钥库，并输出 `DSH-Mobile.apk`。Android App 通过虚拟来源 `https://appassets.local` 加载打包资源且不使用网络缓存，因此更新 APK 后会立即替换 UI。

## 安全与仓库卫生

完整的威胁模型、密码学设计、凭证生命周期、剩余风险和部署检查清单见 [`docs/SECURITY.zh.md`](docs/SECURITY.zh.md)。

- 不提交任何凭据、配对密钥、设备 ID、签名密钥、截图或个人主机数据。
- `dist/` 和 GitHub Releases 中的 APK 只包含 App 代码/资源，并使用本地调试密钥签名；签名密钥本身不提交。
- 运行时的 bridge 状态位于仓库之外：`$DSH_HOME/dsh-oss-mobile/state.json`（权限 `0600`），不会随包分发。
- 多电脑部署应为每台电脑使用独立的 `--pc-name` 配置（独立 RAM 用户、角色、策略、AccessKey 和前缀），这样吊销某台电脑的 AccessKey 不会影响其他电脑；Host 会把配置名称加入 AssumeRole 会话名，便于审计。旧模式会在多台电脑间共享同一个 AccessKey，仅适合单一部署。
- 配对链接包含所有设备共用的 AES-256-GCM 密钥，应视为机密。
- 只有每台设备的 `bootstrap.json` 对象是 public-read；Bucket 保持私有。
- 工具参数、工具结果内容和原始思考文本不会上传到手机。过程卡片包含聚合信息及工具失败代码/原因（不包含工具结果内容），审批记录包含面向用户的工具名称和原因。子智能体目录元数据、父会话中的完成/消息通知以及子会话时间线遵循相同规则；只有手机打开某个子会话后，Host 才会上传该子会话的正文。

## 测试

```sh
cd dsh-oss-mobile
npm test
```

测试套件覆盖加密信封/AAD 绑定、时间线隐私/顺序、子智能体通知与目录提取、子智能体按需发布及续接/停止路由、新建会话的工作区/模型选择、凭据解析/导入、审批/问答竞态（包括没有桌面回答者时回退到手机）、错误/重试/审批投影、队列提取与转向、实时阶段跟踪、累计 Token 用量、Workspace 分组、命令路径和设置页 Client 同步，以及 STS 有效期上下限。

## 许可证

MIT。第三方许可证保留在 vendored 代码旁（`vendor/`、`pwa/public/vendor/`）。
