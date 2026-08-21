# Telegram 私聊 Topics / Threaded Mode

本分支已完整实现 Telegram Bot API 9.3 引入的私聊 Topics。代码不依赖客户端推断 Topic；所有路由均使用入站 `Message.message_thread_id`。

## 行为

- Topic 中收到消息后，`sendMessage` 和 `sendChatAction` 原样携带同一个 `message_thread_id`。
- `/start`、普通文字、其他命令、支付结果和按钮回调产生的新消息都回到原 Topic。
- AI 上下文实际按 `user_id + product_id + message_thread_id` 隔离。同一个 Topic 切换模型后仍保持原有的模型级隔离。
- All Messages 没有 `message_thread_id`，数据库内部使用 `0` 表示默认作用域；发往 Telegram 时不会发送 `0`。
- `/clear` 和“New conversation”按钮只清理当前 Topic。Store 的 `clearConversations(userId)` 无第二个参数时仍保留“清除该用户全部会话”的后台兼容语义。
- 队列按 `chat_id + message_thread_id` 串行：同一 Topic 保序，不同 Topic 不会相互阻塞。
- 入站消息和回调会记录 `chat_id`、`message_thread_id`，但不会记录消息正文、Bot Token 或 API Key。

## 启用条件

1. Bot 必须使用支持私聊 Topics 的 Telegram Bot API（9.3 或更高版本）。
2. 在 `@BotFather` 的 Bot 设置界面启用私聊 Forum Topic Mode；是否允许用户自行创建/删除 Topic 也由 BotFather 设置决定。
3. 部署本分支后启动应用。`004_private_chat_topics.sql` 会把已有会话迁移到默认作用域 `0`，不会删除旧消息。

应用代码不会自动修改 BotFather 的 Topic Mode 开关。可调用 `getMe`，检查返回的 `has_topics_enabled`；较新版本还会返回 `allows_users_to_create_topics`。

> 回滚注意：迁移 004 生效并产生多个 Topic 会话后，旧版应用不再兼容新的三列唯一键和查询语义。不能只回滚旧容器；必须使用迁移前 PostgreSQL 备份恢复数据库，或先执行经过验证的逆向数据迁移。

## Store 接口

```js
store.getConversation(userId, productId, limit, messageThreadId);
store.appendConversationTurn(userId, productId, userText, assistantText, keep, messageThreadId);
store.clearConversations(userId, messageThreadId); // 只清指定 Topic；0 = All Messages
store.clearConversations(userId);                  // 明确清除该用户全部 Topic
```

`messageThreadId` 必须是非负安全整数。Telegram 的 Topic ID 最大 52 位，可由 JavaScript `Number` 安全表示。

## 验证

```bash
npm test
npm run test:syntax
```

生产数据库集成测试必须使用隔离 PostgreSQL：

```bash
TEST_DATABASE_URL=postgresql://user:password@host:5432/test_database \
REQUIRE_POSTGRES_TESTS=1 npm run test:postgres
```

自动测试覆盖 Topic 路由、All Messages 兼容、上下文隔离、当前 Topic 清理、回调、独立队列、日志脱敏、PostgreSQL 唯一会话和迁移版本。

官方依据：

- <https://core.telegram.org/bots/api>
- <https://core.telegram.org/bots/api-changelog#december-31-2025>
