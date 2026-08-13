# Telegram API 中转站

一个基于 Telegram Bot、Telegram Mini App、Node.js 和 PostgreSQL 构建的多模型 API 中转与计费平台。

它把 Telegram 作为用户入口和运营控制面，将 DeepSeek、Claude、OpenAI 等外部模型统一包装为可选择的产品，并提供用户余额、API Key、用量计费、Telegram Stars 充值、退款、后台管理和 OpenAI Chat Completions 兼容接口。

> 当前项目已经从演示用 JSON Store 迁移到 PostgreSQL，生产环境使用 Telegram Webhook，不依赖 Long Polling 或临时隧道。

## 主要能力

### Telegram Bot

- `/start`、`/models`、`/balance`、`/topup`、`/console`、`/clear`、`/status` 命令。
- 在 Bot 内选择 DeepSeek、Claude 或 OpenAI 产品并连续对话。
- 对话上下文持久化到 PostgreSQL，服务重启后不会因内存清空而立即丢失。
- 使用 Telegram Stars 创建充值订单，并在收到合法 `successful_payment` 后入账。
- Webhook Secret Token 验证和数据库级 Update 去重。

### Telegram Mini App

- 用户首页、余额、产品选择、API Key、用量与账单视图。
- Telegram Init Data HMAC 身份验证。
- 管理员控制台：运营指标、用户调账、产品开关、模型和零售价设置、供应商连通测试、频道内容发布。
- Mini App 支持简体中文、英语、日语和俄语；默认遵循 Telegram 用户语言与设备语言，也可在顶部手动选择并在本机持久保存。
- 字体栈随当前界面语言和设备系统字体自动切换。

### API 中转网关

- `GET /v1/models`
- `POST /v1/chat/completions`
- 使用平台签发的 `relay_...` API Key，通过 `Authorization: Bearer <key>` 认证。
- API Key 明文仅在创建时返回一次，数据库只保存 SHA-256 摘要、前缀和末四位。
- 支持 DeepSeek Chat Completions、Claude Messages，以及 OpenAI Responses / Chat Completions 两种上游协议。

### 资金与计费安全

- PostgreSQL 行锁和事务保证支付、扣费、调账与退款的一致性。
- 同一 Telegram 交易 ID 并发提交只会入账一次。
- 支付会验证用户、套餐、币种、Stars 金额、订单载荷和非空交易 ID。
- 扣费采用“最低费用预留 → 上游请求 → 实际费用结算”。
- 上游失败释放预留，不产生净扣款。
- 实际费用超过余额时保留完整成本并形成可审计负余额，后续充值先填平欠款。
- Telegram Stars 退款具有 `pending / failed / completed` 状态、幂等保护和独立退款流水。
- 余额可通过账本不变量审计：用户余额必须等于全部余额流水之和。

## 架构

```text
Telegram 用户
   │
   ├── Bot 对话 / Stars 支付
   └── Mini App 控制台
            │ HTTPS + Webhook
            ▼
       Nginx 反向代理
            │ 127.0.0.1:4173
            ▼
   Node.js 平台服务
   ├── Telegram Bot
   ├── Mini App 静态站点与业务 API
   ├── OpenAI 兼容中转接口
   ├── 鉴权、产品、计费与退款服务
   └── Provider Gateway
            │
      ┌─────┴─────────────┐
      ▼                   ▼
 PostgreSQL 16       外部模型 API
 业务数据与账本      DeepSeek / Claude / OpenAI
```

生产环境由 Docker Compose 管理应用和独立 PostgreSQL 16 容器。数据库端口不映射到公网；应用只监听服务器回环地址，由现有 Nginx 提供 HTTPS 入口。

## 技术栈

- Node.js 20，原生 ES Modules。
- PostgreSQL 16、`pg` 连接池和参数化 SQL。
- Docker Compose、Nginx、systemd timer。
- Telegram Bot API、Telegram Mini Apps、Telegram Stars。
- 原生 HTML、CSS、JavaScript，无前端框架依赖。
- Node.js 内置测试运行器 `node --test`。

## 项目结构

```text
.
├── app.js / index.html / styles.css   # Mini App 前端
├── bot.mjs                            # Telegram Bot 与支付消息处理
├── server.mjs                         # HTTP 服务、Webhook、管理 API、兼容网关
├── src/
│   ├── billing.mjs                    # 预留与结算编排
│   ├── config.mjs                     # 配置加载
│   ├── payments.mjs                   # Stars 退款编排
│   ├── postgres-store.mjs             # 正式 PostgreSQL 数据层
│   ├── store.mjs                      # 本地 JSON 开发后端
│   ├── i18n.mjs                       # 语言检测、用户偏好与日语/俄语资源
│   ├── providers.mjs                  # 外部模型协议适配
│   ├── telegram-auth.mjs              # Mini App 签名验证
│   └── telegram-client.mjs            # Bot API 客户端
├── migrations/                        # PostgreSQL 迁移
├── test/                              # 单元、HTTP 和 PostgreSQL 资金测试
├── scripts/                           # JSON 迁移、备份、冒烟与模型发现
├── deploy/                            # Nginx 与 systemd 配置
├── compose.yaml
└── Dockerfile
```

## 本地启动

要求：Node.js 18 以上，推荐 Node.js 20。

```bash
npm ci
cp .env.example .env
npm start
```

默认监听 `http://127.0.0.1:4173`。未配置 `DATABASE_URL` 时会使用 JSON Store，这只适合本地开发和基础回归。

需要至少配置：

```dotenv
TELEGRAM_BOT_TOKEN=replace_with_botfather_token
OWNER_TELEGRAM_ID=replace_with_numeric_telegram_id
PUBLIC_BASE_URL=https://your-domain.example/tele-api
TELEGRAM_UPDATE_MODE=webhook
TELEGRAM_WEBHOOK_PATH=/telegram/webhook/replace_with_random_path
TELEGRAM_WEBHOOK_SECRET=replace_with_long_random_secret
```

外部模型配置示例见 [.env.example](.env.example)。不要把真实密钥写进该示例文件。

## Docker 与 PostgreSQL 部署

在 `.env` 中设置 PostgreSQL 参数：

```dotenv
POSTGRES_DB=tele_api
POSTGRES_USER=tele_api
POSTGRES_PASSWORD=replace_with_a_long_random_password
DATABASE_POOL_MAX=10
```

启动：

```bash
docker compose build
docker compose up -d
docker compose ps
```

如果需要从旧 JSON 数据导入：

```bash
docker compose up -d database
docker compose run --rm --no-deps tele-api-relay \
  node scripts/import-json-to-postgres.mjs /app/data/store.json
docker compose up -d tele-api-relay
```

导入程序在单个事务中写入数据，并核对用户、产品、API Key、用量、支付、账本、供应商检查和余额总数。目标数据库已经存在业务数据时会拒绝重复导入。

## 测试

基础测试：

```bash
npm test
npm run test:syntax
```

PostgreSQL 资金集成测试：

```bash
TEST_DATABASE_URL=postgresql://user:password@host:5432/database \
  npm run test:postgres
```

每个 PostgreSQL 测试都会创建随机隔离 schema，并在结束后清理，不写业务 schema。在 CI 或 `REQUIRE_POSTGRES_TESTS=true` 模式下缺少数据库连接会直接失败，防止资金测试被静默跳过。

当前资金测试覆盖：

- 50 路同交易并发支付。
- 支付用户、币种、金额、套餐、交易 ID 和载荷攻击。
- 仅预结账、伪造成功支付不得入账。
- 最低费、零余额、超额成本与上游失败边界。
- 10 个独立应用实例并发扣费。
- 数据库写入中途失败的整体事务回滚。
- 20 路并发退款、失败重试、重复退款与负余额规则。
- 用户余额与余额账本总和一致。

供应商真实请求测试会产生少量费用，必须确认密钥和授权后再运行：

```bash
npm run smoke:deepseek
npm run smoke:claude
npm run smoke:openai
```

## 备份

`scripts/backup-postgres.sh` 使用 PostgreSQL Custom Format 创建备份。配合 `deploy/tele-api-postgres-backup.timer` 可每天自动执行，并默认保留 14 天。

建议定期执行实际恢复演练，不能只检查备份文件是否存在。

## 安全说明

以下内容不得提交到仓库：

- `.env`、`.runtime.env`、`Confidential.env`。
- Telegram Bot Token、Webhook Secret、供应商 API Key。
- SSH 密码、私钥和 TLS 私钥。
- `data/store.json`、PostgreSQL 数据卷和数据库备份。
- Playwright 录制、截图、临时隧道程序和部署压缩包。

如果凭据曾出现在聊天、日志或历史提交中，应立即轮换；仅从 Git 历史删除文件不足以使已经泄露的凭据失效。

## 当前边界

- `/v1/chat/completions` 当前只支持非流式响应。
- JSON Store 仅作为本地开发后端，不提供生产级并发保证。
- 退款接口已具备后端能力，实际生产操作应继续通过管理员鉴权和审计流程发起。
- 计费单价是平台零售价，接入新供应商前需要根据其真实价格更新产品配置并重新进行连通测试。
