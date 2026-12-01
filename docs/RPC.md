# Hive RPC 契约

**apiVersion: 1**　（类型真源：`src/shared/rpc.ts`，前后端同一份，禁止各写各的）

> 状态说明：本文件定义**契约**。当前传输层尚未实现，Host 侧能力已具备，
> 下面的 `data` 形状与现有 `hive_*` 工具返回一一对应（映射表见文末）。
> UI 面板按本契约开发，传输层补上后无需改前端。

---

## 一、通用约定

### 1. 信封

```ts
{ ok: boolean, data?: T, error?: { code: ErrorCode, message: string } }
```

失败时 `ok: false`、`data` 缺省、`error.code` 必为下面的枚举值。

### 2. 错误码（固定枚举，禁止自由字符串）

| code | 何时用 | 前端建议文案 |
|---|---|---|
| `INVALID_ARG` | 参数缺失/类型错/空串 | 「参数不对」 |
| `NOT_FOUND` | Bot / 群 / 任务 / 成员不存在 | 「找不到了」 |
| `QUEUE_FULL` | 单 Bot 待投超上限（默认 50） | 「它忙不过来，稍后再发」 |
| `TIMEOUT` | 超过约定窗口仍未处理（`agents.send` 等同步等待） | 「超时未处理」 |
| `UNREACHABLE` | Bot 离线、会话起不来（队列里 60 秒判死） | 「Bot 离线」 |
| `STALLED` | 可达但一直没人消费（队列里 600 秒判死） | 「卡住了，没人处理」 |
| `FORBIDDEN` | 无权限（多租户、只读令牌） | 「没有权限」 |
| `DUPLICATE` | `idempotencyKey` 命中，操作未重复执行 | 不提示，按成功处理 |
| `RETRIES_EXHAUSTED` | 重试次数用尽（第 4 次），任务锁 `discarded` | 「重试太多次，已丢弃」 |
| `UNSUPPORTED` | v0.2 预留方法未实现 | 「当前版本不支持」 |
| `INTERNAL` | 其它异常 | 「内部错误」 |

### 3. 幂等

所有**写**操作（`bots.create` / `bots.setOnline` / `queue.retry` / `queue.discard` / `agents.send` / `groups.post` / `teams.import`）都必须带 `idempotencyKey`。
同 key 重复调用返回 `DUPLICATE`，且**不重复执行**。

### 4. 分页

`groups.log` 与 `queue.orphans` **必须**分页：`{ limit?: number, cursor?: string }`，返回 `{ items, nextCursor? }`。
`limit` 默认 20、上限 100；`nextCursor` 缺失表示到底。禁止一次全量返回。

### 5. 副作用一览

| 方法 | 副作用 |
|---|---|
| `bots.create` | 建 Agent 会话、写 `bots.json` |
| `bots.setOnline` | 改 Bot 在线标记；离线期间不消费队列 |
| `queue.retry` | 任务从 orphan 池移回队列，重置超时与 attempts |
| `queue.discard` | 标记 `discarded`，保留审计痕迹，不再重投 |
| `agents.send` | 向 Bot 会话投递一条，等本轮结束返回回复（阻塞至 `timeoutMs`） |
| `groups.post` | 解析 @ → 路由 → 入队 → 触发投递 |
| `teams.import` | 批量建 Bot/群 |

---

## 二、方法清单（11 个）

### 已实现（8）

#### `bots.list`
- 入参：无
- 返回：`{ bots: BotView[] }`
- 错误：`INTERNAL`
- 幂等：只读

#### `bots.create`
- 入参：`{ name, instructions?, provider?, model?, idempotencyKey }`
- 返回：`BotView`
- 错误：`INVALID_ARG`（空名）、`DUPLICATE`（同名 Bot 已存在 / key 命中）
- 副作用：建会话、落盘

#### `bots.setOnline`
- 入参：`{ botId, online, idempotencyKey }`
- 返回：`{ bot, online }`
- 错误：`NOT_FOUND`
- 副作用：离线后该 Bot 不再消费队列，消息留队直到 `TIMEOUT`

#### `queue.status`
- 入参：无
- 返回：`{ counts: QueueCounts[] }`（每 Bot：pending/inflight/delivered/failed/orphan/settled/merged）
- 幂等：只读

#### `queue.orphans`
- 入参：`{ limit?, cursor? }`
- 返回：`Paged<QueueTaskView>`
- 说明：**独立存储**（`state.orphans`），不受 `prune` 的 100 条池子裁剪，重启多少次都留着

#### `queue.retry`
- 入参：`{ taskId, idempotencyKey }`
- 返回：`{ taskId, state: 'queued' }`
- 错误：`NOT_FOUND`（任务或对应 Bot 不存在）
- 副作用：移出 orphan 池 → **回队列队尾**；`attempts` 归零、超时窗口重置。
- **不在这里投递**：出队由正常调度决定（空闲时的 pump / 回合边界），
  `retry` 自己不发消息——否则会绕过单飞与节流。

#### `queue.discard`
- 入参：`{ taskId, reason?, idempotencyKey }`
- 返回：`{ taskId, state: 'discarded' }`
- 错误：`NOT_FOUND`
- 副作用：保留原文与时间，状态置 `discarded`，不再重投

#### `agents.send`
- 入参：`{ botId, text, timeoutMs?, idempotencyKey }`
- 返回：`{ botId, name, reply, settled, elapsedMs }`
- 错误：`NOT_FOUND`、`UNREACHABLE`（离线/会话起不来）、`TIMEOUT`（未在 `timeoutMs` 内跑完，`settled:false`）
- 说明：单聊通道；`reply` 为本轮可见文本，可能为空串

#### `groups.post`
- 入参：`{ group, text, fromBot?, idempotencyKey }`
- 返回：`SendResult`：`{ messageId, route, traceId, deliveries[], note? }`
- 错误：`NOT_FOUND`（群/Bot）、`INVALID_ARG`（空消息）、`QUEUE_FULL`
- 路由：`@名字` → `mention`；无 @ → `fallback-main`；@ 到不存在的人 → `unmatched-mention`（**0 投递**，`note` 说明）；只 @ 自己 → `self-mention`

#### `groups.log`
- 入参：`{ group, limit?, cursor? }`
- 返回：`Paged<MessageView>`
- 说明：每条消息带 `deliveries[]`（实时状态从队列取）

### 预留（2，v0.2 给签名不给实现）

#### `teams.export`
- 入参：`{ group? }`
- 返回：`{ schemaVersion: 0, json: string }`
- 当前行为：返回 `UNSUPPORTED`

#### `teams.import`
- 入参：`{ json, dryRun?, idempotencyKey }`
- 返回：`{ created, skipped, errors[] }`
- 当前行为：返回 `UNSUPPORTED`

---

## 三、变更记录（禁止静默改返回结构）

| 版本 | 日期 | 变更 |
|---|---|---|
| 1 | 2026-12-01 | 初版：11 方法、信封、错误码枚举、分页、幂等约定 |

---

## 四、工具 ↔ RPC 映射（当前传输）

| RPC 方法 | 现有工具 | 备注 |
|---|---|---|
| `bots.list` | `hive_bot_list` | 返回包在 `{bots}` 里 |
| `bots.create` | `hive_bot_create` | |
| `bots.setOnline` | `hive_bot_set_online` | |
| `queue.status` | `hive_queue_status` | |
| `queue.orphans` | `hive_queue_orphans` | 已支持 `limit`/`cursor` |
| `queue.retry` | `hive_queue_retry` | 新增 |
| `queue.discard` | `hive_queue_discard` | 新增 |
| `agents.send` | `hive_send` | |
| `groups.post` | `hive_group_post` | |
| `groups.log` | `hive_group_log` | |
| `teams.export/import` | 无 | 预留 |

工具返回的是 `data`；信封由传输层统一包。工具层抛 `Error` 时，传输层按消息映射到上表错误码。
