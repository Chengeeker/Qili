# 栖历 Qili

一个自托管的个人日历。把 Google 日历导出的 ZIP 拖进网页，再在手机的系统日历里添加 CalDAV 账号，就能在两边查看和维护日程。每套部署仅有一个个人账号，运行在 Cloudflare Workers 和 D1。

![桌面月历与当日议程，使用模拟日程](docs/desktop.webp)

[手机月历](docs/mobile.webp) · [深色外观](docs/darkdesktop.webp) · [首次设置](docs/setup.webp)

## 如何选择导入方式

| 方式 | 适合的场景 | 更新方向 |
| --- | --- | --- |
| Google 日历 ZIP | 搬走多个日历，在浏览器勾选要迁移的文件 | 导入后，网页和可写 CalDAV 客户端共用个人日历 |
| 标准 ICS | 从其他日历应用迁移 VEVENT 日程 | 与 ZIP 相同，已有 UID 自动跳过 |
| Google iCal 地址 | 继续在 Google 创建和修改日程 | 每小时拉取到独立只读日历，也能手动刷新 |

在电脑上进入 [Google 日历导出设置](https://calendar.google.com/calendar/u/0/r/settings/export)，下载 ZIP 后直接选择「导入与订阅」。压缩包在浏览器内解压，仅上传选中日历的内容。多个来源会合并到一个个人日历。分批导入中断时可重试，已写入的 UID 会跳过。需要保留 Google 后续修改时，请在「集成日历」复制 iCal 格式的非公开网址。对同一日历同时使用文件和订阅会看到两份日程。

订阅支持一个 Google 日历地址。不会把网页或手机中的修改回写 Google。非公开网址相当于读取日历的凭证，请勿分享。更换或断开订阅会替换或移除本地订阅副本，保留 Google 原件和个人日历。

## 手机同步

1. 首次访问自己的部署，用初始化密钥创建唯一账号。网页的「手机同步」中为每台设备分别生成密码，立即保存。
2. 在手机的日历应用或系统设置中找到「添加账号」或「日程导入」，选择 CalDAV。填入栖历显示的 HTTPS 服务器地址、用户名和设备密码。若系统日历没有此选项，可使用支持 CalDAV 的日历客户端。若需手动填写端口，请启用 SSL 并使用 443。
3. 若自动发现失败，尝试把服务器写为 `https://你的域名/dav/`。需要手动指定集合的客户端可以填 `/dav/calendars/用户名/personal/` 或 `/dav/calendars/用户名/google/`。
4. 选中日历并执行同步。建议先创建一条测试日程，再核对网页和手机是否双向可见。不同系统版本的菜单、同步频率和写入能力可能不同。

设备密码仅显示一次，随时可以撤销。网页密码不能用于 CalDAV。网页修改密码会使其他网页会话失效，保留独立设备授权。

## 自行部署

需要 Node.js 22.16+、Cloudflare Workers、D1 和一个 GitHub 仓库。代码以 [MIT](LICENSE) 授权。请勿把个人配置、密钥、私密网址、真实日历或备份放进 Git 仓库。

1. Fork 仓库，启用 GitHub Actions。在自己的 main 分支运行 **Verify and bundle**。下载该次运行的 `qili-worker` 制品，将其中的 `index.js` 和 `SHA256SUMS` 解压到项目 `dist/`。使用与制品相同提交的网页文件。
2. 安装锁定的依赖，登录 Cloudflare 并新建 D1 数据库。已有同名项目时请先检查归属，不要覆盖。

```sh
npm ci
npx wrangler login
npx wrangler d1 create qili-data
```

3. 将上一步的 D1 UUID 传给初始化脚本。可在 UUID 后追加自定义 Worker 名称。脚本会创建本机配置及随机密钥，拒绝覆盖已有文件。

```sh
node scripts/init.mjs YOUR_D1_UUID
npx wrangler d1 migrations apply qili-data --remote --config wrangler.local.jsonc
npx wrangler deploy dist/index.js --no-bundle --config wrangler.local.jsonc --secrets-file .local/secrets.json
```

4. 打开 Wrangler 输出的 HTTPS 地址，从 `.local/setup.txt` 复制初始化密钥并设置账号。用户名支持 1～40 个字符，可使用中文、大小写字母、数字和中间空格，首尾空白会自动去除。为兼容 CalDAV，不能包含英文冒号、正反斜杠或控制字符，也不能仅用 `.` 或 `..`。用户名区分大小写。首次设置和修改网页密码时使用 8～32 个字符。旧密码仍可登录，手机继续使用独立的设备密码。首个账号创建后关闭注册。
5. 妥善保管 `.local/secrets.json`。其中的服务密钥参与登录校验和订阅地址加密，升级时必须沿用。升级前按日历导出 ICS，并备份 D1、密钥和部署配置。将本机代码与新制品对齐，应用新增迁移后重新运行部署命令。工作流不含 Cloudflare 凭据，也不自动发布。

## 范围与限制

- Web 支持明暗主题、月视图、每日议程、普通日程增删改、全天和跨日事件、ICS 备份。重复系列可查看和整组删除，请在支持 CalDAV 的客户端中编辑重复规则或单次例外。
- CalDAV 提供发现、PROPFIND、calendar-query（VEVENT 时间窗及 UID）、calendar-multiget、sync-collection、GET、HEAD、条件 PUT / DELETE。固定集合，不含任务、会议邀请、共享、部分字段投影或忙闲查询。
- 保存事件的重复规则、例外、提醒和引用的时区。浮动时间按 Asia/Shanghai 处理，网页按浏览器时区显示。过于复杂的规则可能无法在网页展开，仍可通过 CalDAV 获取完整资源。
- ZIP 限 20 MiB，最多 128 个日历，合计解压不超过 32 MiB。单个 ICS 限 8 MiB，单个 UID 含重复例外及引用的时区限 512 KiB。支持未加密的标准 ZIP。建议只导出日历，避免上传整套 Google Takeout。
- 面向个人小型日历。大文件、复杂重复规则、全库查询或订阅可能先触及 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) 或 [D1 限制](https://developers.cloudflare.com/d1/platform/limits/)。Google 拉取失败会保留上次数据。已有日程的订阅连续两次成功返回空日历后才清空副本。
- 网页使用安全 Cookie，设备通过 HTTPS Basic 认证。服务端用独立密钥校验密码派生值和设备密码，用 AES-GCM 加密订阅 URL。日程正文存放在 D1，部署管理员可以读取，不提供端到端加密。请定期导出和保护备份。

## 验证

`npm test` 运行 Node 测试和内存 SQLite 回归。GitHub Actions 还会用 Miniflare 在临时 D1 上验证实际 Worker 制品。可在隔离的测试实例中设置 `QILI_URL`、`QILI_USER` 和 `QILI_DEVICE`，执行 `node test/live-dav.mjs`。脚本会创建、更新并删除自己创建的测试日程，检查冲突保护和增量同步。协议回归无法代替特定机型和真实账号的验收。

参考 [Google 日历导出](https://support.google.com/calendar/answer/37111?hl=zh-Hans)、[Google iCal 订阅](https://support.google.com/calendar/answer/37648?hl=zh-Hans)、[CalDAV](https://www.rfc-editor.org/rfc/rfc4791) 与 [WebDAV Sync](https://www.rfc-editor.org/rfc/rfc6578)。
