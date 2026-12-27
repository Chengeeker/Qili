# <img src="public/qili.svg" width="34" alt=""> 栖历 Qili

把 Google 日历带进手机自带的日历。栖历是一个部署在 Cloudflare 上的个人 CalDAV 服务，带中文网页日历。你可以继续用 Google 安排日程，也可以把旧日程搬到自己的账号，在网页和手机上一起管理。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Chengeeker/Qili) [![GitHub Actions 一键安装](docs/install-actions.svg)](#github-actions-一键安装)

> [!TIP]
> **Workers Builds 不可用？** 选择右侧的 [GitHub Actions 一键安装](#github-actions-一键安装)。第一次安装也能直接用浏览器完成，GitHub 会创建数据库、建表并发布到你的 Cloudflare 账号。
>
> 左侧的 Cloudflare 按钮会自动复制仓库。用 GitHub Actions 或[手动连接 GitHub](docs/deploy.md#先-fork-再连接-github) 时，请先 Fork 到自己的账号。

[**下载 Android 正式版**](https://github.com/Chengeeker/Qili/releases/latest) · Android 8.0 及以上，arm64-v8a。已有栖历站点的用户可以直接安装，登录自己的服务器。

[一键部署](#一键部署) · [手动部署](docs/deploy.md#手动部署) · [Actions 自动部署](docs/deploy.md#用-github-actions-更新已有站点) · [Android 客户端](docs/android.md) · [导入与订阅](#导入与订阅) · [手机同步](#手机同步) · [升级与备份](docs/deploy.md#升级与备份) · [常见问题](docs/deploy.md#常见问题)

![栖历浅色月视图，右侧显示选中日期的日程](docs/desktop.webp)

[手机月历](docs/mobile.webp) · [深色月历](docs/darkdesktop.webp) · [首次建号](docs/setup.webp) · [导入面板](docs/import.png) · [手机设置](docs/phone.png)

**每套部署只有一个个人账号，可以连接多台设备。** 网页和 CalDAV 服务运行在 Workers 上，账号与日程存在你自己 Cloudflare 账号的 D1 数据库中。可从免费套餐开始，无需购买服务器、准备域名或开通 KV、R2。[查看用量限制](docs/deploy.md#免费额度)

## 一键部署

新站可选 [GitHub Actions](#github-actions-一键安装) 或 [Cloudflare 部署按钮](#cloudflare-部署按钮)，只用其中一种即可。两种方式都会创建独立的日历和 D1 数据库。上游更新不会自动发布到你的副本。

> [!IMPORTANT]
> **已经在使用栖历？** 请先[备份原站点](docs/deploy.md#升级与备份)。一键部署会创建新项目。更新现有 Worker 时，下面两种自动发布方式选一种即可。
>
> - [GitHub Actions 直接发布](docs/deploy.md#用-github-actions-更新已有站点)默认关闭。启用后，向自己的 `main` 推送更新，测试通过后由 Wrangler 发布到原站点，无需 Workers Builds。只改 Android 时跳过网页构建。
> - [Cloudflare Workers Builds](docs/deploy.md#已有站点连接-github) 在 Cloudflare 控制台连接自己的仓库，由 Cloudflare 构建和发布。

### GitHub Actions 一键安装

无需在本机安装工具，也不用先创建 Worker、D1 或连接 Workers Builds。[查看分步教程和令牌权限](docs/deploy.md#用-github-actions-一键安装)

1. **[Fork 栖历](https://github.com/Chengeeker/Qili/fork)**，进入自己的副本并启用 **Actions**。在 **Settings → Environments** 新建 `qili-install`，限制只有 `main` 分支能使用。
2. **[添加三个环境机密](docs/deploy.md#第二步-添加三个环境机密)**。将账号 ID 填入 `CLOUDFLARE_ACCOUNT_ID`，短期安装令牌填入 `QILI_INSTALL_TOKEN`，另生成并保存一串 32 位随机字母数字作为 `QILI_SETUP_TOKEN`。恢复时需要自备长期密钥的用户请同时配置 `QILI_SECRET_KEY`。
3. **运行一次**。打开自己仓库的 **Actions → 一键安装栖历 → Run workflow**，选择 `main`。默认创建 `qili` 和 `qili-data`。尚未开通 `workers.dev` 时，填写想注册的子域名前缀。想先试跑可勾选「只演练安装」，无需凭据。
4. **首次登录**。运行结束后立即撤销临时安装令牌。安装成功后在 Cloudflare 的 **Workers & Pages** 打开新站，用保存的 `QILI_SETUP_TOKEN` [创建账号](#3-创建个人账号)。

安装不会覆盖同名站点。后续可用[单个 Worker 的权限开启自动更新](docs/deploy.md#用-github-actions-更新已有站点)，无需重复安装。

### Cloudflare 部署按钮

适合可使用 Workers Builds 的账号。点击按钮即可复制仓库，不用提前 Fork。

#### 1. 准备两串密钥

用密码管理器分别生成两串随机字母和数字，**先保存，再填写**。这两串值由你自己设置，和网页登录密码分开保管。

| 部署页面的字段 | 建议填写 | 什么时候用 |
| --- | --- | --- |
| `SECRET_KEY` | 64 个随机字符 | 服务长期使用，保护登录和订阅地址。升级、恢复时保留原值 |
| `SETUP_TOKEN` | 另生成 32 个随机字符 | 第一次打开网页时，填进「初始化密钥」一栏 |

#### 2. 在 Cloudflare 创建服务

1. 打开 **[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/Chengeeker/Qili)**，登录 Cloudflare，按提示连接 GitHub，选择你要使用的账号和新仓库名。
2. 为 Worker 和 D1 选择未被占用的名称。可使用默认的 `qili` 和 `qili-data`，保留数据库绑定名 `DB`。
3. 在 **Worker Secrets** 中填入上面两串值。展开构建设置，核对构建命令为 `npm run build`，部署命令为 `npm run deploy`。点击 **Deploy**。
4. 构建成功后，在 **Workers & Pages → 你的 Worker → Settings → Domains & Routes** 打开自己的 HTTPS 地址。可以直接用 `workers.dev`，也可以[绑定自定义域名](docs/deploy.md#自定义域名)。

如果没看到密钥输入框，按[配置运行时密钥](docs/deploy.md#配置运行时密钥)补齐后再建号。无需把密钥写进 GitHub 仓库。按钮无法使用时，可选 [GitHub Actions 一键安装](#github-actions-一键安装)或[下载完整部署包手动安装](docs/deploy.md#手动部署)。

### 3. 创建个人账号

打开刚部署的 HTTPS 地址，在「创建个人账号」页面的「初始化密钥」栏粘贴保存的 **`SETUP_TOKEN`**（Actions 安装时填入的 **`QILI_SETUP_TOKEN`**）。设置用户名和网页密码，点击「创建账号并登录」。[查看界面示例](docs/setup.webp)

用户名支持中文，长度为 1～40 个字符，区分大小写。请避开英文冒号、正斜杠和反斜杠，也不能单独使用 `.` 或 `..`。网页密码为 8～32 个字符。

进入月历后，试着新建一条日程并刷新页面。日程仍然可见，就可以开始迁移或订阅。建号成功后注册自动关闭，日常登录只需用户名和网页密码。

## 导入与订阅

打开网页的「导入与订阅」，按你打算在哪里修改日程来选。同一份日历同时导入和订阅会显示两份。

| 你希望怎样使用 | 选择 | 后续更新 |
| --- | --- | --- |
| 继续在 Google 创建和修改日程 | 订阅 Google iCal 网址 | Google → 栖历 → 手机，只读 |
| 把多个 Google 日历搬到栖历 | 导入 Google 日历 ZIP | 一次性复制到个人日历，之后可在栖历和可写 CalDAV 客户端间双向同步 |
| 从其他应用迁移 | 导入标准 ICS 文件 | 与 ZIP 相同 |

**订阅 Google 日历**

在电脑上打开 [Google 日历设置](https://calendar.google.com/calendar/u/0/r/settings)，从「我的日历设置」选择日历，进入「集成日历」。点击 **「以 iCal 格式显示的非公开网址」** 右侧的复制按钮，将以 `/basic.ics` 结尾的链接粘贴到栖历，点击「保存并同步」。无需公开自己的日历。这个链接能读取日程，请勿分享或截图。

支持订阅一个 Google 日历，默认每小时第 17 分钟检查更新，也可点「立即同步」。拉取失败会保留上次数据。已有日程时，连续两次成功获取到空日历才会清空副本。更换或取消订阅只影响栖历里的订阅副本，保留 Google 原件和个人日历。

**导入 ZIP 或 ICS**

在电脑上打开 [Google 日历导出设置](https://calendar.google.com/calendar/u/0/r/settings/export)，下载 ZIP，直接拖进栖历。勾选要迁移的日历，点击「导入个人日历」。建议[只导出日历](https://support.google.com/calendar/answer/37111?hl=zh-Hans)，避免上传整套 Google Takeout。其他日历应用导出的 `.ics` 也可以直接选择。

ZIP 在浏览器内解压，只上传勾选的日历。多个来源合并到同一个个人日历。导入中断可以重试，已有相同 UID 的日程会跳过，保留你已做的修改。

<details>
<summary>查看导入与订阅界面</summary>

<img src="docs/import.png" width="460" alt="上方选择 ZIP 或 ICS 文件，下方填写 Google 订阅网址">

</details>

## 手机同步

**Android 用户**可以[下载已签名的 APK](https://github.com/Chengeeker/Qili/releases/latest)，按[客户端指南](docs/android.md)迁移本地日程、检查重复项并在后台同步，日常查看和编辑继续用系统日历。换机后登录同一个栖历账号，允许日历权限即可恢复「个人日历」。同一台手机上请为同一个日历选择一种同步方式，避免多个客户端重复显示和提醒。

**使用手机自带的 CalDAV 或其他客户端**

默认在栖历网页打开「手机同步」，填写方便辨认的设备名称，点击「生成设备密码」。**设备密码只显示一次，撤销前可反复使用**。每台设备分别生成，丢失后可单独撤销。修改网页密码会退出其他网页会话，已授权的设备密码仍可同步。

想直接用网页密码添加 CalDAV 账号，可以在网页「账号」里打开 **「网页与日历密码通用」**，输入当前网页密码确认。开启后，网页和 CalDAV 都能用任一有效密码查看、修改日程，**以前生成的设备密码也能登录网页**。建议先检查已授权的设备。改密或切换此设置仍需确认网页密码，生成或撤销设备密码须用网页密码登录。

关闭通用后，使用设备密码的网页会话会退出。直接使用网页密码的 CalDAV 客户端需要改填设备密码。栖历 Android 客户端始终可以直接用网页密码登录，无需开启此选项。

在手机的日历应用或系统设置中选择「添加账号」或「日程导入」→ **CalDAV**。如果系统日历没有此选项，可以使用支持 CalDAV 的客户端。

| 手机要求填写的项目 | 该填什么 |
| --- | --- |
| 服务器 | 从「手机同步」复制自己的 HTTPS 地址。仅接受主机名时填写域名 |
| 用户名 | 栖历用户名，大小写与网页一致 |
| 密码 | 设备密码。开启密码通用后也可以填网页密码。请勿填写初始化密钥 |
| 安全连接与端口 | 开启 SSL/TLS，端口 `443` |

勾选要显示的日历，在网页的「个人日历」新建一条测试日程。等手机同步后，尝试在手机上修改它，再刷新网页核对。手机的刷新间隔、可写权限取决于客户端。订阅的「Google 日历」请回 Google 修改。

<details>
<summary>查看手机同步界面与手动路径</summary>

<img src="docs/phone.png" width="460" alt="手机同步页的示例地址、用户名和设备密码入口">

若无法自动发现，尝试在服务器地址后加 `/dav/`。需要手动指定日历集合时，把下面的示例域名和用户名 `alice` 换成自己的信息。用户名中的中文或空格需要进行 URL 编码。

- 个人日历 `https://calendar.example.com/dav/calendars/alice/personal/`
- 已订阅的 Google 日历 `https://calendar.example.com/dav/calendars/alice/google/`

</details>

## 使用范围与隐私

- 网页支持浅色和深色外观、月视图、每日议程、普通日程的增删改、全天和跨日事件、按日历导出 ICS。重复系列可查看和整组删除，编辑重复规则或单次例外请使用支持该操作的 CalDAV 客户端。
- 保留事件的重复规则、例外、提醒和引用的时区。没有时区的浮动时间按 `Asia/Shanghai` 解释，网页按浏览器时区显示。复杂规则可能无法在网页完整展开，CalDAV 仍可获取原始资源。
- ZIP 上限 20 MiB，最多 128 个日历，合计解压不超过 32 MiB。单个 ICS 上限 8 MiB。单个 UID 连同重复例外和引用时区上限 512 KiB。请使用未加密的日历 ZIP。
- 网页使用安全 Cookie，设备通过 HTTPS Basic 认证。栖历用 AES-GCM 加密保存 Google 订阅网址。日程正文存放在 D1，没有端到端加密，部署管理员可以读取。请使用自己信任的部署，定期[导出备份](docs/deploy.md#升级与备份)。

## 开发与反馈

项目采用 [MITNC-1.0 许可证](LICENSE)。[提交问题](https://github.com/Chengeeker/Qili/issues)时请附上客户端名称、版本、复现步骤和错误提示，遮盖账号、日程、域名及所有密钥和私密链接。

`npm test` 运行 Node 和内存 SQLite 测试。GitHub Actions 使用隔离 D1 验证打包后的 Worker。查看[部署与验证指南](docs/deploy.md)了解手动安装、升级和 CalDAV 检查步骤。

Android 和网页共用仓库，分别构建。Cloudflare 部署只上传 Worker 和 `public/` 静态资源。已连接 Git 的 Worker 可以[设置构建监视路径](docs/deploy.md#跳过仅修改-android-的构建)，减少重复构建。

支持 [CalDAV](https://www.rfc-editor.org/rfc/rfc4791) 自动发现、PROPFIND、calendar-query（VEVENT 时间窗和 UID）、calendar-multiget、[增量同步](https://www.rfc-editor.org/rfc/rfc6578)、GET、HEAD 及条件 PUT / DELETE。日历集合固定，暂不支持任务、共享、会议邀请、部分字段投影和忙闲查询。
