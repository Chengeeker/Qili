# 栖历部署与维护

[返回项目首页](../README.md) · [Actions 一键安装](#用-github-actions-一键安装) · [Cloudflare 部署按钮](#一键部署的配置) · [手动部署](#手动部署) · [Actions 自动更新](#用-github-actions-更新已有站点) · [自定义域名](#自定义域名) · [部署检查](#部署检查) · [升级与备份](#升级与备份) · [常见问题](#常见问题)

第一次安装只需选一种方式。能使用 Workers Builds 时，直接点击首页的 [Cloudflare 部署按钮](../README.md#一键部署)，无需提前 Fork。想让 GitHub 完成构建和发布时，按下方步骤操作。已经有栖历站点和日历数据？请直接看[升级与备份](#升级与备份)或[启用 Actions 自动更新](#用-github-actions-更新已有站点)。

## 用 GitHub Actions 一键安装

适合尚未部署栖历、无法使用 Workers Builds 的用户。全程只用浏览器。完成授权后，运行一次工作流即可创建 D1、建表、配置密钥并发布到自己的 Cloudflare 账号。无需在电脑上安装工具、手动建库或连接 Workers Builds。

### 第一步 准备自己的仓库

1. [Fork 栖历](https://github.com/Chengeeker/Qili/fork)，选择自己的账号并点击 **Create fork**。进入自己的副本，打开 **Actions**，如有提示，确认启用工作流。
2. 在副本的 **Settings → Environments → New environment** 创建 `qili-install`。在 **Deployment branches and tags** 选 **Selected branches and tags**，只添加一条 **Branch** 规则 `main`。
3. 确认只有你信任的人能修改安装分支和工作流。找不到环境或分支限制时，请检查 [GitHub 方案支持范围](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)。个人免费账号可使用公开 Fork。使用独立私有副本时需确认方案支持环境机密与分支限制。

### 第二步 添加三个环境机密

在 [Cloudflare 控制台](https://dash.cloudflare.com/) 选择安装目标账号，打开 **Manage account → Settings → Account API tokens → Create token → Start from scratch**。按[账户令牌说明](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/)创建一个短期安装令牌。权限范围选 **Entire Account**，只授予 [Workers 产品级 Admin](https://developers.cloudflare.com/workers/authorization/workers/) 和 [D1 Write](https://developers.cloudflare.com/api/d1/methods/create/)。创建新 Worker 需要产品级权限，单个已有 Worker 的 Editor 权限不够。无需授予 DNS 或 Workers Builds 权限。

回到 GitHub 副本的 **Settings → Environments → qili-install**，在 **Environment secrets** 点 **Add environment secret**，逐项填写。机密只放在这里，勿写进仓库、普通变量或运行表单。

| 名称 | 值 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | 在 Cloudflare 账号首页搜索 [Copy account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id)，复制 32 位账号 ID |
| `QILI_INSTALL_TOKEN` | 刚刚创建的短期 Cloudflare 令牌，仅供本次安装 |
| `QILI_SETUP_TOKEN` | 用密码管理器独立生成至少 32 位随机英文字母和数字，**自己保存一份**，稍后用它创建日历账号。请勿复用 Cloudflare 凭据或网页登录密码 |

**以后可能要迁移到新 Worker？** 安装前请另生成至少 32 个随机字符，建议 64 位英文字母和数字，单独备份，并在同一环境添加第四项机密 `QILI_SECRET_KEY`。完整恢复账号和订阅时会用到它。省略这一项会自动生成长期密钥 `SECRET_KEY`，日常升级会保留它，但之后无法查看原值。

### 第三步 运行安装

在自己的副本打开 **Actions → 一键安装栖历 → Run workflow**，选择 `main`。已有可用的 [workers.dev 子域名](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) 且名称空闲时，保留默认值即可。点击 **Run workflow** 开始安装。

| 选项 | 怎么填 |
| --- | --- |
| `worker_name` | 默认 `qili`，自动创建 `qili-data` 数据库。若改成 `my-qili`，数据库名就会是 `my-qili-data`。两者都必须未被占用。Worker 名最多 58 位，以小写字母开头，只含小写字母、数字和连字符，末尾不能是连字符 |
| `new_subdomain` | 仅当账号尚未开通 `workers.dev` 时填写一个 3～63 位的可用前缀，例如 `my-calendar`。不带协议、点号或 `.workers.dev`。不会更改已有子域名 |
| `check_only` | 正式安装保持不勾选。只想演练时勾选，工作流不会访问 Cloudflare，也不会创建站点 |

> [!IMPORTANT]
> 安装令牌能管理该账号的其他 Worker 和 D1。**无论成功还是失败，运行结束后都请立即回到 Cloudflare 撤销安装令牌**，再从 GitHub 的 `qili-install` 移除 `QILI_INSTALL_TOKEN`。重试时使用新令牌。

### 第四步 打开日历

1. 安装成功后，在 Cloudflare 的 **Workers & Pages** 点开刚创建的 Worker，从 **Domains & Routes** 打开 HTTPS 地址。需要自己的域名时可[另行绑定](#自定义域名)。工作流不会在日志或摘要中公布站点网址或数据库 ID，也不会将密钥写入摘要或制品。
2. 在「创建个人账号」页面，把第二步保存的 **`QILI_SETUP_TOKEN`** 填进「初始化密钥」，设置用户名和网页登录密码。完成[部署检查](#部署检查)后即可使用。
3. 自动更新默认关闭。需要自动更新时，保留本次运行 **Summary** 中的迁移摘要，在 Cloudflare **D1** 打开新数据库复制 **Database ID**。然后按[设置生产环境和密钥](#3-设置生产环境和密钥)为这个 Worker 新建单站点 Editor 令牌并启用更新。安装后迁移文件未变时，全程无需运行本地命令。

**安装失败怎么办？** 工作流不会删除已创建的资源，也不会接管同名 Worker 或数据库。先查看失败步骤，并在 Cloudflare 核对资源。确认是全新安装且原名称已占用时，换一个空闲的 `worker_name`。已开启 `QILI_AUTO_DEPLOY=true` 的仓库会拒绝安装新站，更新原站请使用[已有站点流程](#用-github-actions-更新已有站点)。

## 一键部署的配置

[Cloudflare 官方部署按钮](https://developers.cloudflare.com/workers/platform/deploy-buttons/)会把项目复制到你的 GitHub 账号，并连接到 Cloudflare Workers Builds。打开[栖历部署页](https://deploy.workers.cloudflare.com/?url=https://github.com/Chengeeker/Qili)后，按下面的表格核对选项。只需在你自己的账号下操作。

| 配置 | 推荐值 | 说明 |
| --- | --- | --- |
| 仓库 | 新建仓库，可选私有 | 不需要预先 Fork。以后更新自己的副本 |
| Worker | `qili` | 如果名字已占用，可改成 `my-qili` 等新名称 |
| D1 | 新数据库 `qili-data` | 名称可改，绑定名保持 `DB`。请勿选择其他应用的数据库 |
| 项目根目录 | 仓库根目录 | 这里包含 `package.json` 和 `wrangler.jsonc` |
| Build command | `npm run build` | 把 Worker 打包到 `dist/index.js` |
| Deploy command | `npm run deploy` | 先通过 `DB` 绑定执行待应用的 D1 迁移，成功后上传 Worker 和 `public/` |
| 定时任务 | `17 * * * *` | 配置文件已包含。连接 Google 后每小时检查一次，不必再建定时任务 |

一键部署时，Cloudflare 会把新数据库的 ID 写入你的仓库副本。请继续[配置运行时密钥](#配置运行时密钥)，跳过下面的 Fork 步骤。

### 先 Fork 再连接 GitHub

适用于从 Cloudflare 控制台新建 Worker 并选择「连接 GitHub」的用户。公开仓库可供阅读和复制，连接自动部署还需要[相应的 GitHub 仓库授权](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)。

1. 点击 **[Fork 栖历](https://github.com/Chengeeker/Qili/fork)**，在 **Owner** 中选择自己的账号，点击 **Create fork**。已有副本可直接使用。
2. 在自己的 Cloudflare 账号中创建 D1 数据库。在副本的 `wrangler.jsonc` 中把全零的 `database_id` 换成新数据库的 ID，核对 `database_name` 和 Worker 的 `name`，保留绑定名 `DB`。不要把密钥写入仓库。
3. 在 **Workers & Pages** 创建 Worker，选择连接 GitHub。授权 Cloudflare 访问自己的副本，选择 **`你的用户名/Qili`** 和生产分支 `main`。如果 Fork 时改了仓库名，请选择对应的新名称。
4. 按上表填写根目录、构建命令和部署命令。为 Worker [配置运行时密钥](#配置运行时密钥)，部署成功后[创建个人账号](../README.md#3-创建个人账号)。

如果列表里找不到副本，在 GitHub 的 **Settings → Applications** 核对两处设置。

- **Installed GitHub Apps** 决定 Cloudflare 能访问哪些仓库。打开 **Cloudflare Workers and Pages**，确认授权范围包含你的副本。只部署栖历时，选中这一个仓库即可。
- **Authorized GitHub Apps** 显示你本人授权的应用。确认当前 GitHub 账号已授权 Cloudflare，并在 Cloudflare 中选择了副本所属的账号。

如果已安装的应用提示新增仓库管理和代码写入权限，连接已有仓库、部署后续更新可以继续使用原权限。详见 [Cloudflare 的权限变更说明](https://developers.cloudflare.com/workers/platform/changelog/#2024-12-19)。连接后可按需[跳过仅修改 Android 的构建](#跳过仅修改-android-的构建)。

### 已有站点连接 GitHub

本节使用 **Cloudflare Workers Builds**。若选择[用 GitHub Actions 更新已有站点](#用-github-actions-更新已有站点)，跳过本节。已有 Worker 和 D1 时，请先[备份数据和配置](#升级与备份)。无需重新创建站点、替换运行时密钥或点击一键部署按钮。

如果仓库仍使用栖历的全零数据库占位符，可以在现有 Worker 的 **Settings → Build** 连接自己的仓库，选择生产分支 `main`，关闭预览构建。根目录为 `/`，构建命令为 `npm run build`，部署命令为 **`npm run deploy:existing`**。确认仓库中的 Worker 名称、D1 名称和定时任务与现有站点一致。按需设置以下**构建变量**。

| 变量 | 填写内容 |
| --- | --- |
| `QILI_D1_ID` | 必填。现有 `DB` 绑定的 D1 数据库 UUID |
| `QILI_DOMAIN` 和 `QILI_ZONE` | 已有单个自定义域名时一起填写，如 `calendar.example.com` 和 `example.com`。仅用 workers.dev 时都留空 |

部署命令从模板生成临时文件 `wrangler.local.build.jsonc`，保留公开模板。若已有多条路由、其他绑定或不同的配置，请先逐项核对并保留原来的发布流程。不要把 `SECRET_KEY` 或 `SETUP_TOKEN` 复制到构建变量中。

默认每次发布前执行 D1 迁移，构建令牌需有对应权限。已经逐项确认当前提交的迁移在目标数据库全部执行完毕时，可将下方命令的输出填入构建变量 `QILI_MIGRATIONS_SHA256`。仅当迁移文件名和内容全部匹配时才跳过迁移。数据库切换时必须重新核对，禁止直接沿用旧值。迁移文件变化后会重新执行迁移，失败时停止发布。

```sh
node --input-type=module -e "import {migrationDigest} from './scripts/deploy-existing.mjs'; console.log(migrationDigest())"
```

连接后，如果控制台提示推送提交以开始第一次构建，请先[设置构建监视路径](#跳过仅修改-android-的构建)，再向生产分支推送一次会触发构建的改动。在「部署」页核对提交和流量分配，最后用原域名打开日历，确认历史日程仍可查看。如果出现「创建个人账号」，请先检查 D1 绑定，切勿重新建号。

**GitHub 上的绿色对勾能证明已经上线吗？** 使用 Workers Builds 时，展开对应提交的检查列表，查找 [Cloudflare 的构建检查](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)。如果只有 GitHub Actions 的 `package` 任务通过，请核对生产分支、构建开关和本次改动的文件路径。

### 跳过仅修改 Android 的构建

栖历的 Android 工程在 `android/`，由 GitHub Actions 的 **Android** 工作流编译。网页工作流 **Verify and bundle** 会跳过只修改 `android/` 或 `.github/workflows/android.yml` 的推送和拉取请求。包含网页或服务端改动时仍会运行。只有主动[启用 Actions 自动部署](#用-github-actions-更新已有站点)后，网页工作流才会发布到原站点。

通过 Git 连接的 **Cloudflare Workers Builds** 有独立的触发规则，默认会检查整个仓库。想跳过仅更新安卓的提交，可以在 Cloudflare 控制台选择自己的 Worker，打开 **Settings → Build → Build watch paths**。如果仍使用默认配置，保留 **Include paths** 的 `*`，在 **Exclude paths** 中分别添加 `android/*` 和 `.github/workflows/android.yml`。已有自定义规则时，请在原有排除列表中追加。手动上传部署包的用户无需设置。

一次普通推送同时修改 `android/` 和 `src/` 时，服务端仍会构建。空推送、包含至少 20 个提交或至少 3000 个文件改动的推送可能跳过过滤，详见 [Cloudflare 构建监视路径](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/)。无论如何触发，当前部署命令只上传 Worker 与 `public/`，安卓源码和 GitHub Release 的 APK 都不会成为网页资源。

### 配置运行时密钥

用密码管理器生成两串独立、无空格的随机字母数字串。把字段名和对应的值成对保存在密码管理器中。Cloudflare 保存 Secret 后无法再显示原值。

| 字段 | 最低长度 | 建议长度 | 用途 |
| --- | --- | --- | --- |
| `SECRET_KEY` | 32 | 64 | 参与网页登录、设备密码验证和 Google 订阅地址加密。务必保留原值 |
| `SETUP_TOKEN` | 24 | 32 | 仅用于首次创建唯一的个人账号，填入网页的「初始化密钥」 |

如果按钮页面已让你填写这两项，部署后只需检查名称。若未出现输入框或部署后缺少密钥，请在 [Cloudflare 控制台](https://dash.cloudflare.com/) 打开 **Workers & Pages → 你的 Worker → Settings → Variables and Secrets → Add**，类型选 **Secret**，逐项添加并部署。再刷新栖历页面。

请区分 [Worker 运行时密钥和构建变量](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#environment-variables)。只填在 **Build variables and secrets** 里的值，运行中的栖历读不到。仓库里的 `.dev.vars.example` 仅声明字段名，请保持空值。

## 用 GitHub Actions 更新已有站点

已经能登录栖历？可以让 [GitHub Actions 直接发布到 Cloudflare](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)，无需 Workers Builds 或部署挂钩。测试通过后，工作流会校验本次生成的 `qili-deploy` 包，再用 Wrangler 上传其中的 Worker 和网页资源。

### 1. 核对原站点

1. [备份数据和配置](#升级与备份)，记下当前部署版本。在 Cloudflare 打开原 Worker 的 **Settings → Build**。如果已连接 Git，先停用生产分支自动构建，避免一次推送发布两遍。
2. 在自己的仓库启用 **Actions**。还没有仓库可先 [Fork 栖历](https://github.com/Chengeeker/Qili/fork)。确认 `main` 中的 `wrangler.jsonc` 使用原 Worker 名称、D1 名称和绑定名 `DB`。其中 `database_id` 可保留全零占位符，已有实际值时必须和原库一致。通过 Actions 一键安装且自定义了名称时，可在[生产环境](#3-设置生产环境和密钥)指定 Worker 名称，免改仓库文件。
3. 在 Cloudflare 的 **Domains & Routes** 管理已有域名，仓库配置中不要写 `route` 或 `routes`。核对 `workers_dev` 和 `triggers.crons` 与原站一致，发布时会应用仓库配置。默认 `17 * * * *` 每小时第 17 分钟检查 Google 订阅。

### 2. 核对迁移并取得摘要

**刚用 Actions 一键安装？** 若仍使用本次安装的数据库，且仓库的 `migrations/` 没有变化，直接复制成功运行 **Summary** 中的迁移摘要，[跳到第 3 步](#3-设置生产环境和密钥)。其他站点按以下步骤核对。

下载自己仓库的 `main`，在含有 `package.json` 的目录中打开终端，准备 [Node.js 24](https://nodejs.org/)。使用原站点的 `wrangler.local.jsonc`。如果没有这个文件，在本机复制一份 `wrangler.jsonc` 并命名为 `wrangler.local.jsonc`，把副本中 `DB` 的 `database_id` 换成原库的 UUID。保留这份本机配置，勿提交到仓库。

```sh
npm ci
npx wrangler login
npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
```

确认目标库的迁移全部执行成功，再运行下方命令，复制输出的 64 位摘要。如果还有待执行项，先按[迁移变更与回退](#迁移变更与回退)处理。

```sh
node --input-type=module -e "import {migrationDigest} from './scripts/deploy-existing.mjs'; console.log(migrationDigest())"
```

### 3. 设置生产环境和密钥

1. 在 Cloudflare 选择原账号，打开 **Manage account → Account API tokens → Create token**，选择 **Start from scratch**。创建[账户 API 令牌](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/)，只给栖历这一个已有 Worker 授予 [Workers Editor](https://developers.cloudflare.com/workers/authorization/workers/) 权限。无需给整个账号的所有 Worker 授权，也无需 D1 写入或域名路由权限。
2. 在自己的 GitHub 仓库打开 **Settings → Environments → New environment**，名称填 `qili-production`。在 **Deployment branches and tags** 选择 **Selected branches and tags**，添加一条分支规则，只允许分支 `main`。若没有此选项，先确认[仓库可用的环境保护功能](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)。
3. 在这个环境的 **Environment secrets** 中点击 **Add environment secret**，逐项填写下表。原来的 `SECRET_KEY` 和 `SETUP_TOKEN` 留在 Worker 中，无需传给 GitHub。

| 环境密钥 | 填写内容 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账户首页的 Account ID，32 位十六进制字符 |
| `CLOUDFLARE_API_TOKEN` | 上一步新建的账户 API 令牌 |
| `QILI_D1_ID` | 在 Cloudflare 的 D1 页面打开原数据库，复制 Database ID，格式为带连字符的 UUID |
| `QILI_MIGRATIONS_SHA256` | 上一步核实过的迁移摘要 |

一键安装时若把 `worker_name` 改成了 `my-qili`，还需在 `qili-production` 的 **Environment variables → Add environment variable** 中添加 `QILI_WORKER_NAME`，值填 `my-qili`。工作流会配对 `my-qili-data`，仍需填写上表的数据库 ID。使用默认名称可跳过。

### 4. 启用并验证发布

在 GitHub 仓库打开 **Settings → Secrets and variables → Actions → Variables → New repository variable**，新建**仓库变量** `QILI_AUTO_DEPLOY`，值填 `true`。这一步之后，自动发布和手动发布才会生效。

| 如何触发 | 会发生什么 |
| --- | --- |
| 手动运行 | 进入 **Actions → Verify and bundle → Run workflow**，选 `main`，勾选 **Publish the verified main build to the existing Worker** 再运行。不勾选时只测试和打包 |
| 推送到 `main` | `package` 测试和打包成功后自动发布。仅修改 Android 的推送会跳过网页工作流 |
| 提交拉取请求 | 不会发布 |

首次建议手动运行。确认 **Deploy existing Worker** 任务成功且未被跳过，再到 Cloudflare 的 **Deployments** 核对带有 `GitHub Actions` 和本次提交编号的版本及流量。在原域名登录查看历史日程，完成[部署检查](#部署检查)。若看到「创建个人账号」，停止操作并检查原库绑定。

### 迁移变更与回退

Actions 会核对原库绑定、确认 Worker 上存在 `SECRET_KEY`，并将仓库迁移文件的摘要与环境密钥比对。摘要变化时发布会停止，生产库不会自动执行迁移。先[备份原库](#升级与备份)，核对本机配置和待执行的 SQL，再用有 D1 权限的账号在对应版本的本机目录执行。

```sh
npx wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc
npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
```

确认所有变更已在原库生效后，[重新计算摘要](#2-核对迁移并取得摘要)，更新生产环境的 `QILI_MIGRATIONS_SHA256`，手动发布最新 `main`。修改过已经执行的 SQL 文件时，单看待执行列表无法确认改动是否生效。请核实数据库结构，优先用新迁移文件记录变更。

需要暂停发布时，将仓库变量 `QILI_AUTO_DEPLOY` 改为 `false`，检查有无正在发布的任务。需要回退时，确认旧版本兼容当前数据库，在 Worker 的 **Deployments** 中选择已验证版本旁的 **… → Rollback**。[回退 Worker](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) 不会恢复 D1 数据。修复并核对 `main` 后再重新启用发布。

## 手动部署

适用于希望自行管理 D1，或希望用 GitHub Actions 编译再手动发布的用户。只想用浏览器完成安装时，请看 [Actions 一键安装](#用-github-actions-一键安装)。以下步骤用于**全新安装**。电脑上准备 [Node.js 24](https://nodejs.org/) 和 npm。无需另外安装全局 Wrangler。

### 1. 下载完整部署包

1. 登录 GitHub，打开 [Verify and bundle](https://github.com/Chengeeker/Qili/actions/workflows/ci.yml?query=branch%3Amain)，选取主仓库 `main` 分支上通过检查的可信提交。
2. 在该次运行页面底部的 **Artifacts** 中下载 **`qili-deploy`**。解压到一个新目录。`qili-worker` 只含 Worker 和校验文件，单独使用缺少网页及迁移文件。
3. 若制品已过期或旧构建只有 `qili-worker`，可 [Fork 项目](https://github.com/Chengeeker/Qili/fork)，在自己的仓库中启用 Actions，选择 **Verify and bundle → Run workflow → main → Run workflow**，成功后下载新包。项目默认保留制品 14 天。[GitHub 操作说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

打开解压后的目录，在包含 `package.json` 的这一层启动终端。先确认 `dist/index.js`、`dist/SHA256SUMS`、`public/` 和 `migrations/` 都在。可以用下列命令核对 Worker 与随包校验值是否一致，出现 `OK` 后继续。

```sh
node -e "const fs=require('node:fs'),hex=require('node:crypto').createHash('sha256').update(fs.readFileSync('dist/index.js')).digest('hex');require('node:assert/strict').equal(hex,fs.readFileSync('dist/SHA256SUMS','utf8').split(' ')[0]);console.log('OK')"
```

### 2. 登录 Cloudflare，创建 D1

在项目根目录逐条运行，遇到错误先停下检查。Wrangler 会打开浏览器请求授权。如果账号下有多个 Cloudflare 账户，确认后续命令选择的是同一个。

```sh
npm ci
npx wrangler login
npx wrangler whoami
npx wrangler d1 create qili-data --update-config=false
```

从输出复制 **`database_id`**，格式为五段、带连字符的 UUID。`--update-config=false` 让 [Wrangler](https://developers.cloudflare.com/d1/cli-commands/#d1-create) 保留原始模板。如果提示自动把配置写入仓库，请选 No。

### 3. 生成独立配置和密钥

将 `YOUR_D1_UUID` 换成刚才的 UUID。第 2、3 个参数分别是 Worker 名称和 D1 名称。如果默认名称已被占用，请从建库那一步开始选用未占用的名称并保持一致。

```sh
node scripts/init.mjs YOUR_D1_UUID qili qili-data
```

| 生成文件 | 用途 |
| --- | --- |
| `wrangler.local.jsonc` | 当前部署的 Worker 名称、数据库绑定和路由配置 |
| `.local/setup.txt` | 首次建号时要粘贴的初始化密钥 |
| `.local/secrets.json` | 两个 Worker Secret 的原值，务必安全备份 |

脚本拒绝覆盖已有配置。遇到「已有配置」时，先核对是否在更新旧实例。请勿把这些文件上传到 GitHub、群聊或问题反馈。

### 4. 建表并发布

核对 `wrangler.local.jsonc` 的 `name` 和 `database_id` 后执行。第一条命令会列出迁移，首次应包含 `0001_initial.sql` 和 `0002_password_sharing.sql`。确认数据库无误，等待迁移成功，再执行第二条。

```sh
npx wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc
npx wrangler deploy dist/index.js --no-bundle --config wrangler.local.jsonc --secrets-file .local/secrets.json
```

这里使用预先编译好的 Worker。[`--secrets-file`](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code) 在首次发布时上传两个密钥。手动部署请始终指定 `--config wrangler.local.jsonc`。根目录的 `npm run deploy` 供按钮创建的仓库使用，它读取 `wrangler.jsonc`。

打开命令输出的 HTTPS 地址，用文本编辑器打开 `.local/setup.txt`，把里面的一行粘贴到「初始化密钥」。按[首次建号步骤](../README.md#3-创建个人账号)登录，然后[添加日历](../README.md#导入与订阅)。

## 自定义域名

如果手机网络无法访问默认的 `workers.dev`，可选用自己已托管在 Cloudflare 的域名。先确认一个空闲子域名，例如 `calendar.example.com`。栖历需要使用站点根路径，包括 `/.well-known/caldav`、`/dav/` 和 `/api/`。

1. 在 Worker 中进入 **Settings → Domains & Routes → Add → Custom Domain**，输入未被使用的子域名。遇到 DNS 记录冲突时请换一个空闲名称。
2. 等待 HTTPS 可用，用新域名打开网页，再从「手机同步」复制服务器地址。已在手机上添加旧地址的用户需要同步更新服务器设置。
3. **GitHub Actions 直接发布**时，域名由控制台管理，到这里就配置完成了。按钮部署和手动部署可在配置文件顶层保留如下字段，并换成自己的域名。按钮部署使用副本中的 `wrangler.jsonc`，手动部署使用 `wrangler.local.jsonc`。与其他顶层字段之间用逗号分隔。

```jsonc
"routes": [
  { "pattern": "calendar.example.com", "custom_domain": true }
]
```

详见 [Cloudflare 自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。更换域名不会迁移数据库。浏览器需要在新域名重新登录。

## 部署检查

- 用无痕窗口访问自己的 `https://域名/api/session`。新数据库应显示 `"setup":true`，建号后显示 `"setup":false`。首次部署就看到登录页时，确认数据库是否为旧实例。
- 登录后新建一条普通日程，刷新网页检查是否仍可见。再按[手机同步](../README.md#手机同步)添加账号，先用「个人日历」测试双向编辑。
- 需要命令行检查时，以下命令只访问公开页面和未登录接口，不会写入日程。把示例地址换成自己的站点根地址，在与线上版本一致的项目目录运行。

**Windows PowerShell**

```powershell
$env:QILI_URL = "https://calendar.example.com"
node test/site.mjs
```

**macOS 或 Linux**

```sh
QILI_URL=https://calendar.example.com node test/site.mjs
```

全部 9 项显示 `ok` 表示公开页面、自动发现和认证检查符合预期。未登录的 `PROPFIND /dav/` 返回 `401` 属于预期结果。这些检查无法验证特定手机是否能在后台同步。

开发者如需检查实际写入，可在隔离的测试实例中设置环境变量 `QILI_URL`、`QILI_USER` 和 `QILI_DEVICE`，分别填写站点地址、测试用户名和测试设备密码。执行 `node test/live-dav.mjs` 会创建、修改并删除测试日程，验证冲突保护与增量同步。请勿在正式日历上运行，也不要把设备密码写进仓库。

## 升级与备份

**升级前**，在网页打开「导入与订阅 → 导出备份」，逐个下载 ICS。需要完整恢复账号、设备授权和订阅时，还要备份 D1、原始 `SECRET_KEY` 及部署配置。ICS 只含日历数据。D1 导出文件包含私人信息，请保存在仓库之外的受保护位置。

升级到支持密码通用的版本时，请先应用 `0002_password_sharing.sql`，再部署新版 Worker。该迁移保留原有账号、日程和设备密码。密码通用默认关闭，无需重设密码。回退旧版 Worker 前请先关闭通用，保留新增的数据库字段和表。

手动部署可按下面的命令备份，先确认上级目录安全，并把文件名中的日期换成当天日期。按钮部署可在电脑上下载**自己的仓库副本**，核对其中的 D1 ID，依次运行 `npm ci` 和 `npx wrangler login`，再把下面命令的配置文件名改成 `wrangler.jsonc`。导出时数据库会暂停处理其他请求，建议选在空闲时操作。[D1 导出说明](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

```sh
npx wrangler d1 export DB --remote --config wrangler.local.jsonc --output ../qili-backup-YYYYMMDD.sql
```

导出时，终端可能显示能下载整库的临时链接。请勿分享终端截图或日志。同一天再次导出时请换个文件名，避免覆盖之前的备份。

**GitHub Actions 直接发布**

核对上游变更后再合并到自己的 `main`。保留原站的 Worker 名称、D1 绑定与定时设置。涉及数据库变更时，请按[迁移变更与回退](#迁移变更与回退)操作，然后确认 **Deploy existing Worker** 已成功。

**Cloudflare 部署按钮或 Fork 后使用 Workers Builds**

Cloudflare 跟踪你自己仓库的生产分支。上游发布更新时，核对差异并把需要的变更合并到自己的副本，保留自己的 Worker 名称、D1 绑定、域名和密钥。代码推送到生产分支后，Workers Builds 会按配置重新构建、迁移和发布。请检查 Deployments 中对应提交的状态。

**手动部署**

解压新版本的 `qili-deploy` 到新目录，从旧目录带上 `wrangler.local.jsonc`，对照新版配置核对新增字段。保留原密钥备份。在新目录运行以下命令，依次确认成功。已有 Worker 会保留原来的密钥，无需重跑初始化。

```sh
npm ci
npx wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc
npx wrangler deploy dist/index.js --no-bundle --config wrangler.local.jsonc
```

发布完成后重复[部署检查](#部署检查)。若需回退，先核对数据库结构是否兼容。回退 Worker 代码不会自动将 D1 数据恢复到之前的状态。

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| 找不到初始化密钥 | Actions 一键安装使用自己保存的 `QILI_SETUP_TOKEN`，Cloudflare 部署按钮使用自己填写的 `SETUP_TOKEN`。手动部署查看 `.local/setup.txt`。仅在尚未建号且原值遗失时，重设 Worker 运行时密钥 `SETUP_TOKEN` |
| 找不到「一键安装栖历」或 Run workflow | 确认已进入自己的副本并启用 Actions，默认分支已包含安装工作流，且你有仓库写入权限。[GitHub 手动运行说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) |
| 「无法获取登录参数」 | 核对 `SECRET_KEY` 的拼写、长度和生效版本。已有账号请恢复原值，更换它会影响登录、手机授权及订阅解密 |
| 无法打开日历、提示 `no such table` | 检查 `DB` 绑定、数据库 ID 和迁移日志。按钮部署确认 Deploy command 为 `npm run deploy`，手动部署重跑建表命令。无需清空数据库 |
| 构建报 `dist/index.js` 不存在 | 检查 Build command 为 `npm run build`。手动部署确认下载了 `qili-deploy` 并且已进入正确目录 |
| 手机提示密码错误或 `401` | 核对用户名大小写和 HTTPS 地址。系统 CalDAV 默认使用「手机同步」生成的设备密码。如要填网页密码，请先在网页「账号」开启「网页与日历密码通用」。栖历 Android 客户端可直接用网页密码登录 |
| 浏览器可用，手机无法自动发现 | 尝试在域名后加 `/dav/`。检查客户端是否支持 CalDAV，以及 `PROPFIND`、`REPORT` 是否收到重定向或网页验证。不要为排错关闭全站防护 |
| Google 链接无效或返回 `403`、`404` | 复制[非公开 iCal 网址](https://support.google.com/calendar/answer/37648?hl=zh-Hans)，以 `/basic.ics` 结尾。`/calendar/embed` 是展示页面。公开 iCal 地址仅适用于已公开的日历 |
| Google 已修改，手机上还没变 | 先在栖历点「立即同步」，检查最近同步时间和错误提示，再让手机刷新对应日历。手机与 Google 各自有同步间隔 |
| 同一日程出现两次 | 检查是否同时导入文件并订阅了同一来源，先在日历列表隐藏其中一个副本核对 |
| 一键部署按钮提示「无法获取存储库内容」或「提取 GitHub 用户或组织详细信息时出错」 | 改用 Cloudflare 控制台 **Workers & Pages → 连接 GitHub** 直接导入自己的仓库（不要选 Pages），构建命令填 `npm run build`，部署命令填 `npm run deploy:existing` |
| Workers Builds 部署报 `The database ... could not be found [code: 7404]` | 核对构建变量 `QILI_D1_ID` 是否为同一 Cloudflare 账号下已创建的 D1 **Database ID**（UUID，无引号和多余空格） |
| 部署成功但仍提示缺少 Worker 密钥 | `SECRET_KEY` 和 `SETUP_TOKEN` 必须填在 **Worker → Settings → Variables and Secrets**（类型选 **Secret**），不要填在 Build variables 里 |

## 免费额度

Cloudflare Workers Free 下的 D1 每个账号每天可读 500 万行、写 10 万行，合计存储 5 GB，单库最多 500 MB。每日用量在 UTC 00:00 重置。一次同步可能读写多行，实际用量受日程数量、客户端请求方式和其他项目影响。可在 D1 的 **Metrics** 中查看。

配额可能变化，请以 [D1 定价](https://developers.cloudflare.com/d1/platform/pricing/)、[D1 限制](https://developers.cloudflare.com/d1/platform/limits/) 和 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) 为准。大文件或复杂重复日程也可能触及单次请求的 CPU 或内存限制。
