# Tele API Relay：Mini App 访问与服务器部署操作文档

本文说明 Tele API Relay 从用户点击 Telegram 按钮，到 Mini App 加载、身份认证、后端处理和正式服务器部署的完整技术流程。文档对应当前项目实现，不记录任何真实密码、Bot Token、API Key 或 Webhook Secret。

## 1. 当前生产环境概览

| 项目 | 当前值 |
| --- | --- |
| 公网入口 | `https://47.236.187.190/tele-api/` |
| Developer Docs | `https://47.236.187.190/tele-api/?page=docs` |
| 服务器系统 | Debian Linux |
| 项目目录 | `/opt/tele-api-relay` |
| 发布包目录 | `/opt/tele-api-releases` |
| 应用容器 | `tele-api-relay` |
| 数据库容器 | `tele-api-postgres` |
| 应用内部端口 | `4173` |
| 宿主机监听 | `127.0.0.1:4173`，不直接暴露到公网 |
| 公网转发 | 现有 HTTPS Nginx 将 `/tele-api/` 转发到 `127.0.0.1:4173` |
| Telegram 更新方式 | Webhook，不使用 long polling |
| 生产数据库 | PostgreSQL 16，Docker 持久化卷 |

## 2. 总体架构

```mermaid
flowchart TD
    U["Telegram 用户"] --> B["@tele_api_relay_bot"]
    B -->|"Web App 按钮或 /docs"| W["Telegram 内置 WebView"]
    P["普通浏览器用户"] -->|"访问公开 URL"| N["HTTPS /tele-api/"]
    W -->|"URL + Telegram initData"| N
    N --> X["Nginx 路径反向代理"]
    X --> A["tele-api-relay :4173"]
    A --> D["PostgreSQL"]
    A --> T["Telegram Bot API"]
    A --> O["oFox / 其他模型上游"]

    A -->|"无 initData"| PD["公开 Developer Docs"]
    A -->|"initData 验证通过"| C["Console / Keys / Usage / Playground"]
```

项目只有一个 Node.js 应用和一个 Mini App 前端。首页、模型目录、API Key、Usage、Account、Admin 和 Developer Docs 都属于同一套 `index.html + styles.css + app.js`，没有第二个 Mini App，也没有独立 React/Vue 项目。

## 3. 用户怎样访问 Mini App

### 3.1 从 Telegram Bot 内访问

用户进入 `@tele_api_relay_bot` 后，可以通过以下入口打开 Mini App：

- Bot 主键盘的 **Open console**、**Choose model**、**API keys**、**Developer docs** 按钮。
- Telegram Bot 菜单按钮 **Open console**。
- `/console` 命令返回的 Web App 按钮。
- `/docs` 命令返回的 Developer docs 按钮。

Bot 在按钮中发送 Telegram `web_app` 类型的 URL。例如：

```text
https://47.236.187.190/tele-api/
https://47.236.187.190/tele-api/?page=models
https://47.236.187.190/tele-api/?page=keys
https://47.236.187.190/tele-api/?page=docs
```

页面仍然是同一个 Mini App，`page` 参数只决定首次打开的功能区，不会创建新的应用或新的登录体系。

Telegram 客户端会在内置 WebView 中加载该 HTTPS 地址，并通过 Telegram Mini Apps SDK 提供 `window.Telegram.WebApp.initData`。前端访问账户接口时，把这段数据放在请求头中：

```http
X-Telegram-Init-Data: <Telegram 提供的 initData>
```

后端不会直接信任前端提交的用户 ID，而是使用 Bot Token 对 `initData` 做 HMAC-SHA256 签名校验，同时检查认证时间。验证通过后，后端才会创建或读取对应的 PostgreSQL 用户记录。

### 3.2 从普通浏览器访问

用户也可以直接在 Chrome、Safari 等浏览器打开：

```text
https://47.236.187.190/tele-api/?page=docs
```

普通浏览器没有 Telegram 注入的 `initData`，前端会自动进入匿名 Docs 模式：

- 可以读取公开开发文档与公开模型元数据。
- 不加载真实用户余额、API Key、Usage、Account 或 Admin 数据。
- 不能创建 Key、充值或执行付费 Playground 请求。
- 对 `/api/bootstrap`、`/api/playground/chat` 等账户接口的匿名请求会返回 `401`。

因此，“可以访问网页”和“已登录用户账户”是两件不同的事。公开 URL 可以被分享或置顶，但只有从 Telegram Bot 的 Web App 按钮打开并通过签名校验，才会获得真实账户权限。

### 3.3 页面路由方式

当前前端是原生单页界面，通过 URL 查询参数保存首次页面：

| 参数 | 功能区 |
| --- | --- |
| 无参数 | Console 首页 |
| `?page=models` | 模型目录 |
| `?page=keys` | API Key 管理 |
| `?page=usage` | Usage |
| `?page=account` | Account |
| `?page=docs` | Developer Docs |
| `?page=language` | 语言选择 |

语言默认是英语，用户可在同一 Mini App 内选择 English、简体中文、日本語或 Русский。切换语言不会丢失当前 Docs 路由。

### 3.4 Mini App 与开发者 API 的认证区别

项目存在两套用途不同的凭证：

1. **Telegram `initData`**：用于登录 Mini App 控制台，只能由 Telegram 客户端产生，后端用 Bot Token 验签。
2. **Tele API Relay API Key**：用户在登录后的 Mini App 中创建，用于外部程序请求 `/v1/...` 接口，使用 `Authorization: Bearer <key>`。

API Key 不应放入 Mini App URL、Telegram 消息或前端静态文件。它只在创建时完整显示一次，后续界面显示掩码。

## 4. 从点击按钮到返回页面的请求流程

### 4.1 Telegram 登录态

```mermaid
sequenceDiagram
    participant User as 用户
    participant TG as Telegram 客户端
    participant Nginx as HTTPS/Nginx
    participant App as Node.js 应用
    participant DB as PostgreSQL

    User->>TG: 点击 Open console / Developer docs
    TG->>Nginx: GET /tele-api/?page=...
    Nginx->>App: GET /?page=...
    App-->>TG: index.html、CSS、JavaScript
    TG->>TG: 注入 Telegram WebApp initData
    TG->>Nginx: GET /tele-api/api/bootstrap + X-Telegram-Init-Data
    Nginx->>App: GET /api/bootstrap
    App->>App: 校验签名与有效期
    App->>DB: ensureUser + 查询 Dashboard
    DB-->>App: 用户、余额、Key、Usage、模型
    App-->>TG: JSON 数据
    TG-->>User: 渲染登录后的 Mini App
```

### 4.2 普通浏览器匿名态

```mermaid
sequenceDiagram
    participant User as 浏览器用户
    participant Nginx as HTTPS/Nginx
    participant App as Node.js 应用

    User->>Nginx: GET /tele-api/?page=docs
    Nginx->>App: GET /?page=docs
    App-->>User: 同一套 Mini App 静态资源
    User->>App: GET /api/public/docs
    App-->>User: 公开接口说明与模型元数据
    User->>App: GET /api/bootstrap（无 initData）
    App-->>User: 401 Unauthorized
```

## 5. Telegram Bot 消息怎样到达服务器

生产环境使用 Webhook：

```text
Telegram Bot API
  -> https://47.236.187.190/tele-api/<随机 Webhook 路径>
  -> Nginx
  -> http://127.0.0.1:4173/<Webhook 路径>
  -> BotService.receiveUpdate()
```

应用启动时会执行以下配置动作：

- 调用 `getMe` 验证 Bot Token。
- 注册 Bot 命令，包括 `/console`、`/docs`、`/keys`、`/usage` 等。
- 设置 Telegram 菜单按钮为 Mini App URL。
- 调用 `setWebhook`，设置 HTTPS 地址和 `secret_token`。

服务器收到 Webhook 时，不仅校验路径，还校验 Telegram 请求头中的 Webhook Secret。生产环境应保持：

```dotenv
PUBLIC_BASE_URL=https://47.236.187.190/tele-api
TELEGRAM_UPDATE_MODE=webhook
TELEGRAM_WEBHOOK_PATH=/telegram/webhook/<随机且不可预测的路径>
TELEGRAM_WEBHOOK_SECRET=<至少 32 位的随机字符串>
```

不要在生产环境重新启用 long polling，否则可能与 Webhook 争抢更新或造成运行状态混乱。

## 6. 当前服务器部署结构

### 6.1 目录

```text
/opt/tele-api-relay/
├── server.mjs
├── bot.mjs
├── index.html
├── app.js
├── styles.css
├── src/
├── migrations/
├── scripts/
├── compose.yaml
├── Dockerfile
├── .env                 # 生产密钥，不进入 Git
├── .runtime.env         # 服务器运行配置，不进入 Git
├── Confidential.env     # 兼容的上游密钥文件，不进入 Git
├── data/                # 迁移前 JSON 数据/兼容数据
└── backups/postgres/    # PostgreSQL 备份

/opt/tele-api-releases/
├── <commit>.tar.gz      # Git 提交生成的发布包
├── <commit>/            # 解压后的候选构建目录
└── pre-<commit>.tar.gz  # 上线前服务器文件备份
```

### 6.2 Docker Compose

`compose.yaml` 管理两个容器：

- `tele-api-postgres`：PostgreSQL 16，数据存放在 Docker volume `tele_api_postgres_data`。
- `tele-api-relay`：Node.js 20 应用，通过 Docker 网络连接数据库，只映射到宿主机 `127.0.0.1:4173`。

数据库密码和 API 密钥通过 `.env`、`.runtime.env` 与只读 Secret 文件注入，不写入 Dockerfile 或 Git 仓库。

### 6.3 Nginx 路径代理

服务器的 80/443 已由现有 HTTPS 服务使用，因此本项目不直接绑定 80/443，而是在现有 HTTPS `server` 块中加入 [deploy/nginx-tele-api.conf](../deploy/nginx-tele-api.conf) 的 location：

```nginx
location = /tele-api {
    return 308 /tele-api/;
}

location ^~ /tele-api/ {
    proxy_pass http://127.0.0.1:4173/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

`proxy_pass` 末尾的 `/` 很重要：它会把公网路径前缀 `/tele-api/` 去掉，再把内部路径交给 Node.js。例如：

```text
/tele-api/api/health  -> http://127.0.0.1:4173/api/health
/tele-api/v1/models   -> http://127.0.0.1:4173/v1/models
```

前端使用 `document.baseURI` 生成 API 地址，所以在 `/tele-api/` 子路径下仍能正确请求资源。

## 7. 配置文件职责

| 文件 | 用途 | 是否提交 Git |
| --- | --- | --- |
| `.env.example` | 配置模板，只能放占位值 | 是 |
| `.env` | Bot Token、数据库密码、上游 API Key 等生产密钥 | 否 |
| `.runtime.env` | 当前服务器 URL、Webhook 模式等部署参数 | 否 |
| `Confidential.env` | 兼容的上游 Secret 文件 | 否 |
| `compose.yaml` | 容器、网络、端口、卷和健康检查 | 是 |
| `deploy/nginx-tele-api.conf` | Nginx 路径转发片段 | 是 |

生产配置至少应确认以下项目，但运维文档和提交记录中不得填写真实值：

```dotenv
TELEGRAM_BOT_TOKEN=<secret>
OWNER_TELEGRAM_ID=<numeric-id>
PUBLIC_BASE_URL=https://47.236.187.190/tele-api
TELEGRAM_UPDATE_MODE=webhook
TELEGRAM_WEBHOOK_PATH=<secret-path>
TELEGRAM_WEBHOOK_SECRET=<secret>

POSTGRES_DB=tele_api
POSTGRES_USER=tele_api
POSTGRES_PASSWORD=<secret>
DATABASE_POOL_MAX=10

OFOX_API_KEY=<secret>
OFOX_BASE_URL=https://api.ofox.ai/v1
```

## 8. 标准发布流程

以下流程对应当前服务器的实际部署方式：本地 Git 是版本源，服务器 `/opt/tele-api-relay` 是运行目录，不要求它本身是 Git 仓库。

### 8.1 本地发布前检查

```bash
npm ci
npm run test:syntax
npm test
git status
```

确认：

- 测试没有失败。
- 没有把 `.env`、密钥、数据库备份或临时输出加入提交。
- 当前提交已经推送到远端 Git 仓库。

### 8.2 生成发布包

使用 Git 提交生成干净的归档，而不是直接打包整个工作目录：

```bash
git archive --format=tar.gz --output=tele-api-<commit>.tar.gz <commit>
```

计算 SHA-256，并上传到服务器：

```bash
sha256sum tele-api-<commit>.tar.gz
scp tele-api-<commit>.tar.gz root@47.236.187.190:/opt/tele-api-releases/
```

上传后在服务器再次计算 SHA-256；两端必须一致。

### 8.3 上线前备份

先备份 PostgreSQL：

```bash
cd /opt/tele-api-relay
sh scripts/backup-postgres.sh
```

再备份当前服务器运行目录，并限制备份文件权限。生产 `.env` 只保留在服务器，不复制回聊天、GitHub 或普通日志。

同时记录当前应用镜像 ID并打回滚标签：

```bash
docker inspect tele-api-relay --format '{{.Image}}'
docker tag <当前镜像ID> tele-api-relay-rollback:pre-<commit>
```

### 8.4 构建并测试候选镜像

```bash
mkdir -p /opt/tele-api-releases/<commit>
tar -xzf /opt/tele-api-releases/tele-api-<commit>.tar.gz \
  -C /opt/tele-api-releases/<commit>

docker build \
  -t tele-api-relay-candidate:<commit> \
  /opt/tele-api-releases/<commit>

docker run --rm tele-api-relay-candidate:<commit> npm run test:syntax
docker run --rm tele-api-relay-candidate:<commit> npm test
```

候选镜像测试不应连接或修改生产 PostgreSQL。需要运行 PostgreSQL 集成测试时，应使用独立的测试数据库。

### 8.5 切换应用容器

候选镜像通过后，将发布包解压到运行目录。归档中不包含 `.env`、`.runtime.env`、`Confidential.env`、数据库 volume 或备份目录，因此服务器密钥和数据保持不变。

```bash
tar -xzf /opt/tele-api-releases/tele-api-<commit>.tar.gz \
  -C /opt/tele-api-relay

docker tag \
  tele-api-relay-candidate:<commit> \
  tele-api-relay-tele-api-relay:latest

docker compose -f /opt/tele-api-relay/compose.yaml \
  up -d --no-deps --force-recreate tele-api-relay
```

这里使用 `--no-deps`，只重建应用容器，不重启 PostgreSQL。

### 8.6 上线验证

先检查容器：

```bash
docker compose -f /opt/tele-api-relay/compose.yaml ps
docker inspect tele-api-relay --format '{{json .State.Health}}'
docker logs --tail 100 tele-api-relay
```

再检查服务器内部接口：

```bash
curl -fsS http://127.0.0.1:4173/api/health
curl -fsS http://127.0.0.1:4173/api/public/docs
```

最后检查公网接口：

```text
GET https://47.236.187.190/tele-api/api/health          -> 200
GET https://47.236.187.190/tele-api/api/public/docs     -> 200
GET https://47.236.187.190/tele-api/?page=docs          -> 200
GET https://47.236.187.190/tele-api/api/bootstrap       -> 401（匿名时正确）
POST https://47.236.187.190/tele-api/api/playground/chat -> 401（匿名时正确）
```

还应通过 Telegram `getWebhookInfo` 确认：

- `ok` 为 `true`。
- URL 指向当前 HTTPS `/tele-api/` 地址。
- `pending_update_count` 没有持续增长。
- `last_error_message` 为空。

不要在检查命令或日志中打印完整 Bot Token。

## 9. 回滚流程

如果新容器健康检查失败，优先回滚应用镜像，不操作数据库：

```bash
docker tag \
  tele-api-relay-rollback:pre-<commit> \
  tele-api-relay-tele-api-relay:latest

docker compose -f /opt/tele-api-relay/compose.yaml \
  up -d --no-deps --force-recreate tele-api-relay
```

随后重新检查容器健康状态、`/api/health` 和 Telegram Webhook。

只有当本次发布包含数据库迁移且确认数据库数据也需要回退时，才考虑恢复 PostgreSQL 备份。数据库恢复是高风险操作，必须先停止写入、确认目标备份、额外保存当前数据库，并在维护窗口执行。普通前端、Docs 或 Node.js 代码发布不应恢复数据库。

## 10. PostgreSQL 备份

项目提供 [scripts/backup-postgres.sh](../scripts/backup-postgres.sh)，它会：

- 使用 PostgreSQL custom 格式执行 `pg_dump`。
- 先写入 `.partial`，成功后再原子重命名。
- 将文件权限限制为仅服务器管理员可读。
- 保存到 `/opt/tele-api-relay/backups/postgres/`。
- 自动删除 14 天以前的匹配备份。

服务器还提供 systemd 定时配置：

- [deploy/tele-api-postgres-backup.service](../deploy/tele-api-postgres-backup.service)
- [deploy/tele-api-postgres-backup.timer](../deploy/tele-api-postgres-backup.timer)

检查定时器：

```bash
systemctl status tele-api-postgres-backup.timer
systemctl list-timers tele-api-postgres-backup.timer
```

备份只有经过定期恢复演练才算可靠。恢复演练应使用独立数据库或测试环境，不能直接覆盖生产库。

## 11. 常见故障定位

### Mini App 显示空白或旧页面

1. 检查公网 HTML 是否返回 200。
2. 检查 `app.js`、`styles.css` 是否能通过 `/tele-api/` 前缀加载。
3. 检查 Nginx `proxy_pass` 末尾是否保留 `/`。
4. 检查前端资源版本参数是否已经更新，避免 Telegram WebView 缓存旧资源。
5. 查看浏览器控制台和 `docker logs tele-api-relay`。

### 普通浏览器只能看到 Docs

这是预期行为。普通浏览器没有 Telegram `initData`，不能访问真实用户数据。请从 `@tele_api_relay_bot` 的 Web App 按钮打开。

### Telegram 内也返回 401

1. 确认入口是 `web_app` 按钮，而不是复制链接后在外部浏览器打开。
2. 关闭 Mini App 后重新打开，避免 `initData` 超时。
3. 确认服务器 `TELEGRAM_BOT_TOKEN` 与创建该 Bot 的 Token 一致。
4. 确认请求头 `X-Telegram-Init-Data` 到达 Node.js。
5. 检查服务器时间是否准确。

### Bot 不回复消息

1. 查看 `getWebhookInfo`。
2. 确认 Nginx 可以转发 Webhook 路径。
3. 确认 `TELEGRAM_UPDATE_MODE=webhook`。
4. 检查 Webhook Secret 是否一致。
5. 查看应用日志和容器健康状态。
6. 不要同时启动另一个 long polling 实例。

### 页面正常但模型请求失败

1. 查看 `/api/health` 的 provider 配置状态。
2. 检查上游 API Key 是否仍有效，但不要将 Key 输出到日志。
3. 检查模型目录同步结果。
4. 检查用户余额、资金预留和 Usage 记录。
5. 对视频任务检查 reconciler、任务状态和上游任务 ID，避免不确定状态下重复提交。

## 12. 安全边界与运维原则

- 服务器密码、Bot Token、Webhook Secret、数据库密码和上游 API Key 不进入 Git。
- 不把 `.env` 内容复制到聊天、Issue、日志或截图。
- Mini App 用户身份只信任经过服务器验签的 Telegram `initData`。
- 用户 API Key 只通过 HTTPS Bearer Header 使用。
- Node.js 端口只监听 `127.0.0.1`，公网统一经过 HTTPS 反向代理。
- PostgreSQL 不映射公网端口，只允许 Compose 内部网络访问。
- 发布前先备份，先构建和测试候选镜像，再只切换应用容器。
- 资金和支付相关改动必须运行并发、幂等、回滚和账本一致性测试。
- 日志、错误响应和运维脚本不得泄露任何完整 Secret。

## 13. 一页式操作检查表

### 发布前

- [ ] `npm run test:syntax` 通过。
- [ ] `npm test` 无失败。
- [ ] Git 工作区明确，提交已推送。
- [ ] 发布包 SHA-256 两端一致。
- [ ] PostgreSQL 备份成功。
- [ ] 当前应用镜像已添加回滚标签。

### 发布中

- [ ] 候选镜像构建成功。
- [ ] 候选镜像内测试通过。
- [ ] 只重建 `tele-api-relay`，不重启 `tele-api-postgres`。

### 发布后

- [ ] 两个容器均为 `healthy`。
- [ ] 内部 `/api/health` 返回 200。
- [ ] 公网 `/tele-api/api/health` 返回 200。
- [ ] 公开 Docs 与模型元数据返回 200。
- [ ] 匿名账户接口返回 401。
- [ ] Telegram 内 Mini App 能进入真实账户态。
- [ ] Webhook URL 正确、无错误、无更新积压。
- [ ] Bot 的 Open console 和 Developer docs 按钮可用。
