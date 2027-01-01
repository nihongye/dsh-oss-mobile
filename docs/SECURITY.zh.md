# DSH OSS Mobile — 安全设计说明

[English](SECURITY.md) | 中文

本文说明 DSH OSS Mobile 的安全设计与威胁模型，覆盖当前实现（插件 0.3.4 / Android App 1.15）。它是设计文档，不是正式的第三方安全审计。运行模型和数据流见 [ARCHITECTURE.zh.md](ARCHITECTURE.zh.md)；测试结果见 [VERIFICATION.zh.md](../VERIFICATION.zh.md)。

## 1. 范围与假设

**受保护资产**

- Host 侧长期保存的阿里云 RAM AccessKey 及 Secret。
- 每台设备的配对密钥（所有应用负载的根密钥）。
- DSH 会话数据、消息、审批/问答数据、上传文件和产物。
- Android App 的配对存储和 Host 的 `state.json`。
- DSH Host 和用户的阿里云账号。

**可信组件**

- 运行 DSH 的电脑及其操作系统账户；DSH Host 进程是可信的。
- 手机及其中安装的 DSH OSS Mobile App。
- 作为服务提供方的阿里云 RAM/STS 与 OSS；OSS 中的内容本身不被信任为具有机密性或真实性（除非经过加密）。

**不可信或较低信任组件**

- 任何可以读取 OSS 对象的人，尤其是 public-read 的 `bootstrap.json`。
- 手机与 OSS 之间的网络路径（即使不假设 TLS/OSS 服务安全，负载本身也加密）。
- 同一阿里云账号、RAM 角色、Bucket 或前缀的其他访问方。
- 产物预览或外部链接中的不可信 HTML/Markdown 内容。
- 被盗的电脑、手机、配对链接/二维码和 AccessKey。

本设计不防护已被攻陷的 Host、被攻陷的手机操作系统、恶意 DSH 构建或阿里云账号/主账号被攻陷；这些攻击者已经控制受信任端点。

## 2. 资产与信任边界

```text
Host（可信） --- 长期 RAM AK/SK（文件，权限 0600）
    |
    | AES-256-GCM 加密的应用数据
    v
阿里云 OSS（不可信内容传输；私有 Bucket）
    ^
    | 手机端解密密钥
    |
手机（可信） --- 本地 App 存储中的配对密钥
```

系统有两个不同的机密：

1. **云凭证**：按电脑模式下每台电脑各有一个 RAM 用户 AccessKey，只有 Host 用它调用 `sts:AssumeRole`。
2. **配对密钥**：每台电脑 32 个随机字节，由 Host 和已配对手机用于加解密 OSS 应用对象。它与云凭证相互独立。

Host 是 `index.json` 和会话对象的唯一写入者。手机写入命令和上传文件。手机从不直接连接 Host；所有通信都通过 OSS。

## 3. 威胁模型

| 威胁 | 缓解措施 | 剩余风险 |
|---|---|---|
| OSS 对象被未授权方读取 | Bucket 私有；只有 `bootstrap.json` 是 public-read 且为 AES-256-GCM 密文；其他对象需要 STS | 能访问 OSS 的一方仍能看到对象名、大小、时间和 ETag；公开 bootstrap 的 URL 和密文可见 |
| 加密对象被篡改或替换 | GCM 认证标签；AAD 将对象绑定到逻辑身份；解密会拒绝错误密钥、错误 AAD 或损坏数据 | 不能防止删除/用垃圾数据替换造成的拒绝服务；旧合法密文的重放没有密码学防回滚计数 |
| RAM AccessKey 被盗 | 按电脑模式使用独立 RAM 用户/角色/策略/AccessKey；对象权限按前缀限制；可选的 `sts:AssumeRole` 来源 IP 条件；STS 短期有效并受角色限制；可吊销/删除受影响的 AK | 本地没有 OIDC IdP 时仍需长期 AK；被盗 AK 可以读取/删除/覆盖该电脑前缀内的密文并造成 DoS；如果配对密钥也泄露，内容可被解密 |
| 配对链接或二维码被盗 | 将其视为机密；轮换配对密钥会使所有已配对手机失效 | 没有按手机吊销；轮换前看过链接并已下载数据的一方仍拥有旧数据和旧配对密钥 |
| 手机被盗或未锁定 | App 存储包含配对密钥和缓存的 STS；手机系统加密和锁屏是最后一道防线 | 没有硬件密钥库绑定、远程擦除或按设备密钥；若手机被入侵，需要轮换配对密钥并考虑吊销该电脑 AK |
| 恶意或不可信产物 HTML | 产物 HTML 在沙箱 iframe 中预览，只允许 `allow-scripts allow-forms allow-modals allow-popups`，**不包含** `allow-same-origin`；iframe 无法访问 App 存储或配对密钥 | 产物仍可执行 JavaScript 和发网络请求；应把未知产物当作不可信网页；链接会在外部打开 |
| 配对/凭据数据被复制到另一台电脑 | 按电脑模式的凭证和前缀相互独立；`state.json` 不应在电脑间复制 | 复制 `state.json` 会重复 deviceId/配对密钥，并可能导致 OSS 写入冲突 |
| 通过 OSS 泄露元数据 | 负载加密；对象身份通过 AAD 认证 | 会话 ID、设备 ID、产物/命令 ID、大小、ETag 和更新时间仍可观测 |
| Host 被攻陷 | Host 是可信端点；长期 AK 和配对密钥不会离开 Host，除加密 bootstrap/STS 流程外 | 被攻陷的 Host 可以读取全部数据并用 Host AK 操作；应吊销凭证并轮换配对密钥 |
| APK 签名密钥丢失或泄露 | 调试密钥库保存在本地且不提交；APK 通过 GitHub 仓库/Release 分发 | APK 使用本地调试密钥而非应用商店生产密钥签名；应验证发布来源/哈希并保护密钥库 |
| 持有 OSS 写权限者重放/破坏/DoS | GCM 认证检测伪造内容；Host 按计划/事件重写 bootstrap/index/session | 写入者可以删除对象、重放旧的合法密文或用垃圾数据覆盖；不保证可用性 |

## 4. 密码学设计

实现：`dsh-oss-mobile/lib/crypto.js`（Host）和 `dsh-oss-mobile/pwa/public/app.js`（手机）。

- **算法**：AES-256-GCM，256 位密钥，12 字节 IV/nonce，16 字节认证标签。
- **密钥生成**：Host 使用 `crypto.randomBytes(32)`，以 base64url 编码。密钥不从密码派生，因此不需要口令 KDF。
- **Nonce**：每次 `encryptJson`/`encryptBinary` 都生成新的随机 96 位 IV，与密文一起保存，从不有意重用。随机 96 位 nonce 在预期的桥接写入量下碰撞概率可忽略。
- **附加认证数据（AAD）**：每个对象的逻辑身份都会认证并在信封中校验，例如 `bootstrap`、`index`、`session:<sessionId>`、`command:<commandId>`、`artifact:<artifactId>`、`artifact:<artifactId>:<chunkIndex>`、`upload:<uploadId>`。
- **信封**：JSON `{ v, alg, aad, iv, data }`，其中 `data` 为 `ciphertext || GCM tag` 的 base64；二进制对象使用 `iv || ciphertext || tag`。
- **实现**：Host 使用 Node 原生 `crypto`；手机优先使用 WebCrypto AES-GCM，缺少安全上下文时使用打包的 `@noble/ciphers`。
- **密钥轮换**：轮换配对密钥会生成新的 32 字节密钥，并使所有旧配对链接/手机失效。Host 重启后以新密钥写入 bootstrap/index/session；未重新引用的旧密文和之前下载的副本仍是旧密钥材料，必要时需要清理。
- **不提供**：前向保密、逐消息密钥轮换、防回滚计数、后量子算法或硬件密钥证明。AES-256 的经典安全强度很高；实际安全根是配对密钥和 Host AK。

AAD 可以防止跨对象替换（例如把 session 密文移到 `index`），但不会隐藏 AAD 字符串本身，也不能防止有写权限的一方删除对象、替换为无效密文或重放旧的合法密文。

## 5. 云凭证与授权

一键开通脚本（`scripts/aliyun-oneclick.sh`）支持：

- **按电脑模式（`--pc-name <名称>`）**：创建独立的 RAM 用户、角色、AssumeRole 策略、OSS 角色策略和 AccessKey，名称追加 `-<名称>` 后缀，并默认使用 OSS 前缀 `dsh-oss-mobile/<名称>`。JSON 包含 `pcName` 和该电脑的 `prefix`。
- **旧模式（不带 `--pc-name`）**：固定共享名称（`dshossmobile`、`dshossrole`、`dsh-oss-mobile-assume-role`、`dsh-oss-mobile-role`）和默认前缀 `dsh-oss-mobile`。该模式在多台电脑间共享一个 AccessKey，仅适合单一部署。

重复执行开通脚本时，默认跳过已有的 RAM 用户、角色、策略和策略绑定；`--update-existing` 会更新现有角色和策略。如果用户已有 AccessKey，脚本不会隐式创建另一个；它会跳过凭据/Bucket 设置并正常退出，只有显式传 `--new-access-key` 或删除旧 Key 才生成新凭据。这样可以避免静默堆积无用 Key，并让重复执行更安全。

角色策略授予 `<bucket>/<prefix>/*` 下的对象读取/写入/删除/ACL 操作，以及 Bucket 级的 `oss:ListObjects` 和 `oss:GetBucketCors`。因此按电脑模式下对象操作限定在该电脑前缀内；Bucket 级列举/CORS 读取权限仍是共享的。按电脑的 AccessKey 独立，可以单独吊销。

Host 只使用 AccessKey 调用 `sts:AssumeRole`；AccessKey 不会发送给手机。STS 凭据用配对密钥加密后写入 public-read 的 bootstrap 对象，手机再用它访问 OSS 对象。

- STS 默认有效期 12 小时，可配置 0.25–12 小时，并受 RAM 角色 `MaxSessionDuration`（3600–43200 秒）限制。
- Host 在剩余不足 15 分钟时刷新 STS；手机在剩余不足 2 分钟或 OSS 返回 403 时刷新 bootstrap。
- `--allowed-ip <ip/cidr>` 给 RAM 用户的 `sts:AssumeRole` 策略添加 `acs:SourceIp` 条件。请使用电脑稳定的公网出口 IP/CIDR；更换网络后 AssumeRole 可能失败，直到更新策略。
- 阿里云永久 AccessKey 的网络访问限制在 RAM 控制台配置（脚本会校验并打印步骤；当前公开 API/SDK 未暴露该控制台设置）。该限制对永久 AccessKey 生效，不对已签发的 STS Token 生效。
- `RoleSessionName` 由可选的 `pcName` 配置和设备 ID 组成（`dshoss-<pcName>-<deviceId>`）；ActionTrail 可结合角色 ARN、AccessKey ID、源 IP 和会话名关联操作。由于长期 AccessKey 是持有者凭证，按电脑独立 RAM 用户——而不是会话名——才是吊销和归因边界。

**阿里云官方建议**：尽量使用临时 STS 凭据并避免 AccessKey；云上应用使用 ECS/ACK/FC RAM 角色；非阿里云应用如果已有 OIDC IdP，使用 `AssumeRoleWithOIDC`。本地电脑必须使用 AccessKey 时，应为每个应用/环境使用独立 RAM 用户/AccessKey、最小权限、环境变量或凭据管理、网络限制、轮换/闲置禁用和 ActionTrail 监控。本项目的按电脑模式遵循这一退路；如果未来引入 IdP，可选的 OIDC 模式是下一步。

## 6. 配对与设备身份

- 配对链接/二维码使用 Android App 的虚拟来源（`https://appassets.local/#pair=<token>`）。token 包含 bootstrap URL、32 字节配对密钥、设备 ID/名称和 App 来源。
- 配对密钥按电脑独立。同一台电脑的多台手机共用该密钥；没有按手机维度的身份或吊销列表。轮换密钥会使该电脑配对的所有手机失效。
- 手机将配对信息保存在本地 WebView 存储中。配对链接/二维码应按密码保护：拿到它就可以解密该设备对象并发送命令。
- 设备 ID 是 12 个十六进制字符的随机标识，用于 OSS 前缀和显示；它不是机密，没有配对密钥也无法解密任何东西。
- 配对密钥不得复制到公开仓库、截图、聊天日志或支持消息中。

## 7. OSS 传输与对象安全

单台设备对象布局：

```text
<prefix>/<deviceId>/bootstrap.json      public-read，AES-256-GCM 密文
<prefix>/<deviceId>/index.json          私有，加密
<prefix>/<deviceId>/sessions/<id>.json  私有，加密
<prefix>/<deviceId>/commands/<id>.json  私有，加密
<prefix>/<deviceId>/uploads/<id>        私有，加密
<prefix>/<deviceId>/artifacts/<id>      私有，加密
<prefix>/<deviceId>/artifacts/<id>/chunk-NNNNNN  私有，加密的 4 MiB 分块
```

- Bucket 保持私有；只有 bootstrap 对象以对象 ACL `public-read` 上传。
- bootstrap 包含当前 STS 凭据、Bucket/Endpoint/前缀、设备 ID/名称和更新时间，全部用配对密钥加密。任何人都可以根据 URL 下载密文，但没有配对密钥无法读取 STS 凭据。
- 命令和上传文件由 Host 处理完成后删除；命令结果有数量上限。
- 产物按内容寻址；新的超过 8 MiB 文件存储为带编号的 4 MiB 分块，每块有独立 IV 和 AAD（`artifact:<id>:<index>`），已有的旧单对象产物无需重传即可继续读取。Host 默认每个会话最多 1000 个产物，单文件受 `maxArtifactBytes` 限制（默认 1024 MiB）。旧的未引用产物对象和分块不会自动垃圾回收。
- OSS 对象名称、大小、ETag 和更新时间不加密；公开 bootstrap URL 也会暴露该端点存在。
- 脚本默认 CORS 为 `*` 以保持兼容；如果部署中没有浏览器/开发预览客户端，可将 CORS 来源收紧到 Android App 来源（`https://appassets.local`）作为加固。手机从该虚拟 HTTPS 来源访问 OSS。

## 8. Host API 与 Web UI

- Bridge HTTP 路由挂载在 DSH Web 服务器的 `/dsh-oss-mobile/api` 下，继承 DSH 的 Host 认证；未认证请求会被拒绝。路由提供状态、处理结果、配置更新、连接测试和配对密钥轮换。
- 设置页是同源的 DSH Web Client 插件。一键凭证 JSON 保存到 `$DSH_HOME/dsh-oss-mobile/credential.json`（权限 `0600`）；配对密钥/状态保存在 `state.json`（权限 `0600`）。
- 配置路由不是通用的凭据导出 API：状态/表单只返回 AccessKey 前缀，不含 Secret。设置页会显示导入的 `pcName` 配置。
- 在设置页轮换配对密钥会使所有已配对手机失效。Host 应运行在可信电脑上，并保护 DSH 自身的认证和权限。
- Host 将待处理审批/问答同时发布到所属会话和顶层 index 列表，因此隐藏/归档/subagent 会话中的请求在手机上仍可见。手机回答与本地 DSH 回答者竞争；重复回答被拒绝。本地链没有回答者时，请求会保持等待手机回答。
- 子智能体控制由 Host 校验，而不是信任手机参数：`send`/`cancel` 根据 Session header 识别子会话，通过 DSH 的 `subagents` 服务路由，续接时恢复存活的根会话，并拒绝子会话附件、模型/权限切换和队列转向。`requestSession` 只会把已知子智能体会话标记为按需上传正文。

## 9. Android App 安全

- UI 资源打包进 APK，并从虚拟 HTTPS 来源 `https://appassets.local` 提供；WebView 缓存被禁用，资源响应使用 no-store 头，因此更新 APK 会替换 UI。
- App 使用 Android 文件选择器选择二维码图片和附件；没有实现 App 内实时摄像头扫码器。
- 产物下载使用 Android 下载桥（现代 Android 使用 MediaStore）：手机通过 `beginDownload`/`writeDownloadChunk`/`finishDownload` 每次以不超过 1 MiB 的桥接分块写入（来自 4 MiB OSS 分块或解密后的旧单对象产物），中止、失败或 Activity 销毁时会删除未完成的文件。整个解密文件不会以单个 Base64 字符串跨 WebView 桥传输。预览在 App 内生成；HTML 产物在没有同源权限的沙箱中渲染。
- 数学公式渲染资源随 App 打包（KaTeX JS、CSS 和 WOFF2 字体），可离线工作。KaTeX 使用不信任输入的信任策略（`trust: false`），公式文本不会发送给任何 CDN 或渲染服务。
- 配对信息和缓存的 STS 位于 App 的 WebView 存储中，由手机 App 沙箱和系统锁保护，没有硬件密钥库绑定；被 root/入侵的手机或未锁定的备份副本可能泄露这些信息。
- APK 使用保存在仓库之外的本地调试密钥签名，通过仓库/GitHub Releases 分发；没有应用商店生产签名密钥。用户应验证来源及 APK 哈希/签名；本地密钥库丢失或泄露会影响更新真实性。
- 产物 HTML 沙箱阻止脚本访问 App 存储/配对密钥，但产物脚本仍可发网络请求和运行 JavaScript。未知产物应视为不可信内容。

## 10. 数据最小化与隐私

上传到 OSS（除非说明，否则均加密）：

- 用户消息、最终 Assistant 回复、工具调用附带的 Assistant 叙述。
- 聚合过程元数据：步骤数/工具调用数/思考统计、耗时、工具名、工具失败代码和面向用户的原因。
- 已处理的审批记录：工具名称、面向用户的原因和结果。
- 模型重试卡片和终止回合错误消息/代码；提供方 AUTH 诊断会被脱敏。
- 通过 `present` 展示的产物（包括名称、大小、MIME 类型和宿主文件更新时间）、文件上传、命令、审批/问答及其回答。
- 子智能体目录元数据（父/根关联、模式、标签/名称、创建/更新时间、状态、耗时和 Token 用量）、父会话完成/消息通知，以及仅当手机打开某子会话后才上传的子会话时间线。

不上传到手机/OSS 的内容：

- 单次工具参数、工具结果内容、原始思考文本。
- 长期 RAM AccessKey Secret（只保存在 Host 凭据文件中，仅 Host 用来调用 AssumeRole）。
- 配对密钥不会以明文放入 OSS 对象；它通过配对链接/二维码传递，并保存在手机和 Host 上。

仍然可观测的元数据包括对象名（前缀/设备/会话/产物 ID）、大小、ETag、时间戳和公开 bootstrap 密文。这是刻意的取舍：传输层能看到设备在活动以及对象数量。

## 11. 可用性、轮换与应急响应

- **Host 离线**：STS 到期后手机将收到 403，直到 Host 再次运行并刷新 bootstrap。配对数据会保留。公开 bootstrap 不包含长期 OSS 密钥。
- **怀疑 AccessKey 泄露**：禁用/删除该电脑的 RAM AccessKey（或用户），必要时禁用/移除角色信任/策略，检查该前缀的 ActionTrail 和 OSS 访问日志；如果电脑或其状态可能被入侵，轮换配对密钥。已签发 STS Token 在到期前仍有效，除非修改角色/权限；如需缩短暴露窗口，可缩短 `MaxSessionDuration`/`stsDurationHours`。
- **怀疑配对密钥/链接泄露**：在设置页轮换配对密钥，并让该电脑的所有手机重新配对。旧手机失去访问权限；如有必要清理 OSS 中的旧密文。
- **账号/Host 被攻陷**：将该机器上的所有凭据和配对密钥视为已泄露；吊销 AK、轮换配对密钥，备份/调查后删除该机器的 state/凭据文件，并检查阿里云账号与 OSS 访问日志。
- **手机丢失**：没有按手机吊销机制；应对该手机配对的每台电脑轮换配对密钥，并在手机可能通过其他路径获得 Host 凭据时吊销电脑 AK。手机本身无法直接获得 RAM AccessKey（除非从 Host 状态中获得），但在配对仍有效时可以执行命令和读取该设备数据。
- **日常维护**：定期清理未引用的产物、旧上传/命令和过期凭据；设置阿里云 AccessKey 最大闲置时长和轮换提醒；启用 ActionTrail 和 OSS 访问日志。

## 12. 剩余风险与限制

- 本地没有 OIDC IdP 时，按电脑模式仍使用长期 RAM AccessKey；它缩小影响范围并支持按电脑吊销，但没有消除 AK。旧模式在多台电脑间共享一个 AK。
- OIDC/`AssumeRoleWithOIDC` 以及 ECS/ACK/FC 实例角色路径在文档中作为未来选项；当前一键流程没有实现，因为本地个人电脑默认既没有本地实例角色也没有 IdP。
- 截至本文编写时，阿里云永久 AccessKey 的网络访问限制仅能在控制台配置；`--allowed-ip` 会为用户的 `sts:AssumeRole` 策略添加 `acs:SourceIp` 条件，但不会配置控制台 AccessKey 网络策略。后者可按脚本打印的步骤手动配置。
- 没有前向保密、按手机吊销、硬件密钥证明、防回滚保护，也没有对协议/实现进行正式的第三方审计。
- OSS 元数据和公开 bootstrap 密文可见；即使按电脑模式，Bucket 级的 `oss:ListObjects`/`oss:GetBucketCors` 权限仍是共享的。
- APK 使用本地调试密钥而非生产商店密钥签名；App 内没有带独立签名验证的自动更新通道。
- CORS 默认 `*`；除非手动配置，默认没有永久 AccessKey 的网络限制；使用 `--allowed-ip` 时必须随着电脑公网出口 IP 变化维护策略。
- 可用性：手机需要 Host 在线才能获得新的 STS/bootstrap 并执行 Host 侧操作；OSS 故障或凭据被吊销会导致 403/离线。
- 旧的未引用产物/对象不会自动删除，可能长期保留密文。

## 13. 部署安全检查清单

1. **每台电脑使用不同的 `--pc-name`**；绝不要把一台电脑的凭据 JSON 导入到另一台。
2. 优先为每个部署使用专用 Bucket，至少使用按电脑前缀模式；不要使用主账号根 AccessKey。
3. 如果电脑有稳定的公网出口 IP/CIDR，使用 `--allowed-ip`，并按脚本打印的步骤单独在阿里云控制台配置 AccessKey 网络访问限制。IP 变化后要更新策略。
4. 保护 `$DSH_HOME/dsh-oss-mobile/credential.json`、`state.json` 和配对链接/二维码；使用 `0600` 权限且不要提交到仓库。不要在电脑间复制 `state.json`。
5. 一键凭证 JSON 只保存在 Host；不要粘贴到聊天、日志、issue 或截图。
6. 将 RAM 角色的 `MaxSessionDuration` 和插件的 `stsDurationHours` 设为实际需要的最短值；记得阿里云上限为 43200 秒。
7. 手机丢失或链接泄露时轮换配对密钥并重新配对；AccessKey 泄露时立即吊销受影响的 AK。
8. 启用 ActionTrail 和 OSS 访问日志；监控异常的 AssumeRole、List/Get/Put/Delete、源 IP 和 RoleSessionName。设置 AccessKey 最大闲置时长和轮换提醒。
9. 保持 DSH、插件、Node 和 Android WebView/浏览器更新；审查 `vendor/` 中的依赖许可证和变更。
10. 从旧模式迁移后，清理旧的产物/上传/命令以及过时的 RAM 用户/角色/策略。
11. 如果部署没有开发者预览浏览器客户端，将 Bucket CORS 从 `*` 收紧到 `https://appassets.local`。
12. 安装前验证 APK 来源及 SHA-256/签名；将本地 APK 签名密钥库安全地离线和备份保存。

## 14. 参考资料

- 阿里云：[创建 AccessKey 及安全使用建议](https://help.aliyun.com/zh/ram/user-guide/create-an-accesskey-pair)
- 阿里云：[RAM 常见使用场景 / 应用开发](https://help.aliyun.com/zh/ram/product-overview/ram-use-cases)
- 阿里云：[身份与访问控制最佳实践](https://help.aliyun.com/zh/ram/product-overview/best-practices-for-identity-and-access-control)
- 阿里云：[使用访问凭据访问阿里云 OpenAPI 最佳实践](https://help.aliyun.com/zh/ram/use-cases/best-practices-for-using-access-credentials-to-access-alibaba-cloud-openapi)
- 阿里云：[AccessKey 网络访问限制策略](https://help.aliyun.com/zh/ram/user-guide/accesskey-network-access-restriction-policy)
- 阿里云：[`AssumeRoleWithOIDC`](https://help.aliyun.com/zh/ram/developer-reference/api-sts-2015-04-01-assumerolewithoidc)
- [架构与实现](ARCHITECTURE.zh.md) · [验证摘要](../VERIFICATION.zh.md)
