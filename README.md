# Telegram API 中转站

Mini App 访问链路、Telegram 身份验证、Webhook、当前服务器结构及标准发布/回滚流程，请参阅 [Mini App 访问与服务器部署操作文档](docs/MINI_APP_ACCESS_AND_DEPLOYMENT.md)。私聊 Topics 的启用、数据模型和验证方式见 [Telegram 私聊 Topics 支持说明](docs/TELEGRAM_PRIVATE_TOPICS.md)。

一个基于 Telegram Bot、Telegram Mini App、Node.js 和 PostgreSQL 构建的多模型 API 中转与计费平台。

它把 Telegram 作为用户入口和运营控制面，以 oFox 作为多模型主网关，并为原有 DeepSeek、Claude、OpenAI 三个产品保留直连回退。平台提供用户余额、API Key、用量计费、Telegram Stars 充值、退款、后台管理、受限 Agent 和兼容接口。

> 当前项目已经从演示用 JSON Store 迁移到 PostgreSQL，生产环境使用 Telegram Webhook，不依赖 Long Polling 或临时隧道。

## 主要能力

### Telegram Bot

- `/start`、`/models`、`/balance`、`/topup`、`/console`、`/docs`、`/clear`、`/help`、`/status` 命令。
- 首页以模型目录、控制台、Developer Docs、API Key、余额、新对话和语言入口组织，不再堆叠模型按钮。
- Bot 通过安全 Agent 循环进行文字对话；Agent 只允许日期时间和可注入的网页搜索工具，不具备文件、Shell 或视频工具。
- 对话上下文持久化到 PostgreSQL，服务重启后不会因内存清空而立即丢失。
- 支持 Telegram 私聊 Topics：回复会回到原 Topic，上下文按用户、模型和 Topic 隔离；All Messages 保持兼容。
- 使用 Telegram Stars 创建充值订单，并在收到合法 `successful_payment` 后入账。
- Webhook Secret Token 验证和数据库级 Update 去重。

### Telegram Mini App

- 用户首页、余额、产品选择、API Key、用量与账单视图。
- Telegram Init Data HMAC 身份验证。
- 管理员控制台：运营指标、用户调账、产品开关、模型和零售价设置、供应商连通测试、频道内容发布。
- Mini App 支持英语、简体中文、日语和俄语；首次默认英语，不提供“跟随系统”，可手动选择并同步到用户数据库。
- 支持模型搜索、分类和横向滚动选择；视频与其他 API-only 模型会展示，但不能设为 Bot 聊天模型。
- 字体栈随当前界面语言和设备系统字体自动切换。
- 同一 Mini App 内提供移动端优先的 Developer Docs，覆盖平台真实实现的文字、Agent 与视频接口，并根据启用产品动态展示模型目录。
- 普通浏览器默认进入匿名 Docs，只能读取公开文档；Key、Usage、Account 和付费 Playground 必须通过 Telegram `initData` 验证。
- Telegram 登录用户可在 Docs 内创建 Key、查看 Usage，并通过受保护的 Playground 发起按现有资金规则计费的文字请求。

### API 中转网关

- `GET /v1/models`
- `POST /v1/chat/completions`
- `POST /v1/agent/chat/completions`
- `GET /v1/videos/models`
- `POST /v1/videos`
- `GET /v1/videos/:id`
- `DELETE /v1/videos/:id`
- 使用平台签发的 `relay_...` API Key，通过 `Authorization: Bearer <key>` 认证。
- API Key 明文仅在创建时返回一次，数据库只保存 SHA-256 摘要、前缀和末四位。
- oFox 模型目录会同步到 PostgreSQL，但只启用管理员精选集合；当前包含文字模型和 Seedance/Wan 视频模型。
- 原三个文字产品优先走 oFox，遇到可回退错误时使用原 DeepSeek、Claude、OpenAI Key。
- Seedance 等视频模型仅允许 `relay_...` API Key 调用，不开放 Bot 内调用；任务采用异步创建、查询和取消。
- 视频任务必须提供 1～128 个可见 ASCII 字符的 `Idempotency-Key`，安全重试时复用同一个值。
- 进程内对账器会周期查询未完成任务，即使未配置 oFox Webhook、客户端也不轮询，终态仍会自动结算。

文字 Agent 调用示例：

```bash
curl https://your-domain.example/v1/agent/chat/completions \
  -H "Authorization: Bearer relay_xxx" \
  -H "Content-Type: application/json" \
  -d '{"model":"deepseek-v4-flash","messages":[{"role":"user","content":"What time is it in Shanghai?"}]}'
```

视频创建必须携带幂等键；网络重试时复用同一个值：

```bash
curl https://your-domain.example/v1/videos \
  -H "Authorization: Bearer relay_xxx" \
  -H "Idempotency-Key: my-video-order-001" \
  -H "Content-Type: application/json" \
  -d '{"model":"bytedance/seedance-2.0-mini","prompt":"A blue bird flying over Shanghai","duration":5,"resolution":"720p","aspect_ratio":"16:9"}'
```

创建返回 `202` 和本地任务 ID。客户端随后调用 `GET /v1/videos/:id`；平台会查询上游状态并在终态完成一次性结算。

### 资金与计费安全

- 面向用户的余额与价格统一显示为平台 `Service credits`，不再把余额描述成人民币或美元；`1 credit = 1,000,000` 个内部微单位。
- 现有数据库金额保持不变。公开 API 新字段使用 `unit: "credits"`、`cost_micros`、`balance_micros` 和每百万 Token 的通用价格字段；旧的 `*_cny` 字段暂时保留为兼容别名。
- PostgreSQL 行锁和事务保证支付、扣费、调账与退款的一致性。
- 同一 Telegram 交易 ID 并发提交只会入账一次。
- 支付会验证用户、套餐、币种、Stars 金额、订单载荷和非空交易 ID。
- 文字与 Agent 请求会按输入上界、最大输出和 Agent 费用上限足额预授权；余额不足时在调用上游前拒绝。
- 成功后按实际 Token 结算并退回未使用预留；上游失败若已返回用量则按实际用量记为失败消费，否则全额释放。
- 结算不会把用户余额扣成负数；预授权、结算和释放都写入可审计账本并保持幂等。
- Telegram Stars 退款具有 `pending / failed / completed` 状态、幂等保护和独立退款流水。
- 余额可通过账本不变量审计：用户余额必须等于全部余额流水之和。
- 视频任务按目录价格预留 120%，成功时按 oFox 实际美元成本结算，失败、取消或过期会幂等释放预留。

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
      ┌─────┴────────────────────┐
      ▼                          ▼
 PostgreSQL 16              oFox 多模型网关
 业务数据与资金账本          ├── 文字 / Agent
 视频任务与模型目录          ├── Seedance / Wan 视频
                             └── 原三供应商直连回退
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
│   ├── docs-content.mjs               # 四语 Developer Docs 与实际接口示例
│   ├── ofox-client.mjs                # oFox 文字、Responses、视频客户端
│   ├── agent-runner.mjs               # 限步、限费和安全工具循环
│   ├── catalog.mjs                    # 精选目录与零售价格换算
│   ├── video-service.mjs              # 视频预留、轮询、回调与结算
│   ├── providers.mjs                  # oFox 优先与原三模型回退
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

只查看 Mini App 外壳、不连接 Telegram 或真实上游时：

```bash
npm run preview
```

预览默认位于 `http://127.0.0.1:4199`，使用模拟产品与用量数据，不读取真实 API Key。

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

核心 oFox 配置：

```dotenv
OFOX_API_KEY=replace_with_ofox_key
OFOX_BASE_URL=https://api.ofox.ai/v1
OFOX_USD_CNY=7.2
TEXT_PRICE_MARKUP=1.25
MEDIA_PRICE_MARKUP=1.30
VIDEO_RESERVE_MULTIPLIER=1.20
VIDEO_RECONCILE_INTERVAL_MS=30000
VIDEO_RECONCILE_STALE_MS=15000
VIDEO_RECONCILE_BATCH_SIZE=50
VIDEO_RECONCILE_REQUEST_GAP_MS=250
AGENT_MAX_STEPS=6
AGENT_MAX_COST_USD=0.25
```

`OFOX_WEBHOOK_SECRET` 只有在相同 Secret 已配置到 oFox 控制台时才启用。无论是否配置 Webhook，进程内对账器都会周期查询数据库中的 pending/processing 任务；请求间隔默认 250ms，避免超过 oFox 的查询速率限制。将 `VIDEO_RECONCILE_INTERVAL_MS` 设为 `0` 可关闭内置对账器，但只应在已有外部对账任务时使用。

视频创建若发生超时、网络中断、上游 5xx 或成功响应缺少任务 ID，平台无法安全判断上游是否已经受理。此时接口返回 `VIDEO_RECONCILIATION_PENDING` 和本地 `video_id`，保留资金预留并等待人工核查，不会自动退款或重复提交；确定性的 4xx 创建失败仍会立即释放预留。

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
- 视频重复创建幂等、预留、成功结算、失败释放和终态重复回调。

此外，离线测试还覆盖 Agent 最大步数与最大费用、工具白名单、幻觉工具拒绝、oFox 请求字段白名单、Secret 脱敏、完整请求超时及 Seedance 参数校验。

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
- 视频文件不由平台代理下载；完成响应返回 oFox 提供的结果 URL。
- 视频 Webhook Secret 需要同时在 oFox 控制台配置；未配置时由进程内对账器使用鉴权查询接口刷新状态。
- 无 upstream ID 的 `VIDEO_RECONCILIATION_PENDING` 任务无法自动定位上游任务，必须人工核查后再结算或退款。
- JSON Store 仅作为本地开发后端，不提供生产级并发保证。
- 退款接口已具备后端能力，实际生产操作应继续通过管理员鉴权和审计流程发起。
- 计费单价是平台零售价，接入新供应商前需要根据其真实价格更新产品配置并重新进行连通测试。
