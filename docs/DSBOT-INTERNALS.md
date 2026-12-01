# DS Bot 内部机制分析（源码级，2026-12-01）

> 只读分析，用于理解**架构选择**；不复制任何代码。本文件只记机制与取舍。

分析对象：`~/.dsh/profiles/desktop/node_modules/ds-bot`（v0.4.3）
方法：关键词普查 → 读 `coordination-db.js` / `dsh-adapter.js` 关键段落

---

## 一、核心发现：它排的不是「消息」，是「工作项」

它的协调层是一个 **SQLite 数据库**（`coordination.sqlite`），五张表：

| 表 | 职责 | 关键列 |
|---|---|---|
| `works` | 一个**工作项**（不是一条消息） | `work_id`、`bot_id`、`room_id`、`session_id`、`kind`、`priority`、`status`、`logical_address`、`root_work_id` |
| `ready` | 派发队列 | `work_id`（PK）、`bot_id`、`priority`、`priority_rank`、`enqueued_at` |
| `calls` | Bot 之间的调用 | `parent_work_id`、`child_work_id`、`delivery_status` |
| `waits` | 等待状态 | `kind`（call/ask/approval/user_question/secret）、`target_id`、`status` |
| `inbox` | 消息流水 | `work_id`、`seq`、`dedup_key`、`kind`（request/revise/ask/answer/result/note） |

**这是和我们最大的结构性差异**：我们的 `TurnQueue` 排的是「投递任务」（一条消息 = 一个任务）；
它排的是「工作项」，一条消息只是工作项 `inbox` 里的一行。

## 二、调度键：优先级 + FIFO，且天然按 Bot 分桶

```sql
CREATE INDEX idx_ready_dispatch
  ON ready (priority_rank ASC, enqueued_at ASC, work_id ASC);
CREATE INDEX idx_ready_bot_dispatch
  ON ready (bot_id, priority_rank ASC, enqueued_at ASC, work_id ASC);
```

- 三档优先级：`foreground / interactive / background`（`priority_rank` 0/1/2）
- 同优先级按 `enqueued_at` 先来先服务
- `idx_ready_bot_dispatch` 就是「**每 Bot 一条队列**」的物理实现——它把分桶交给了数据库索引，而不是内存 `Map<botId, task[]>`

对比我们：内存 Map + 单一 FIFO，**没有优先级**。多 Bot 同时抢活时，前台任务会排在后台任务后面。

## 三、出队是「原子认领」，靠事务而不是锁

```js
claimReady({...})            // 1598 行
  → stmt.deleteReady.run(candidate.work_id)   // DELETE 成功者才算认领到
```

`DELETE ... WHERE work_id = ?` 的返回行数就是认领结果——**数据库的原子性替代了我们的 `locked` 集合**。
我们靠 JS 单线程 + 内存锁；进程内没问题，但多进程/多宿主就失效。

## 四、防死锁：有环检测，不只是限跳

```js
detectWaitCycle(workId, targetWorkId)   // 885 行，BFS
  → openWorkWaitTargets.all(current)     // 沿 waits 边走
  → 发现回到起点即判环
```

我们有 `maxHops = 3`（跳数上限），能防无限循环，但**防不了「A 等 B、B 等 A」这种死锁**。
它的做法是：每次 `call` 之前跑一遍图遍历，有环就拒绝建立等待边。

## 五、幂等靠数据库唯一索引

```sql
CREATE UNIQUE INDEX idx_inbox_work_dedup
  ON inbox (work_id, dedup_key) WHERE dedup_key IS NOT NULL;
```

我们的幂等键是 `messageId:botId`（内存扫描 + 落盘数组），它能挡住重复入队，但**并发写同一 key 时没有数据库级保证**。

## 六、它也在用同一个回合边界钩子

```js
ctx.on('agent/pre-step', async ({ agent, step, messages, signal }, next) => {
  if (step > 1 && fallbackYieldedSessions.has(id)) {
    return { kind: 'enter', messages: [] }   // ← 用「空消息进回合」实现让出
  }
  return next()
})
```

两个信息：

1. `agent/pre-step` 确实是官方钩子，**它和我们用的是同一条路**；
2. 它用 `{ kind: 'enter', messages: [] }` 实现「让出回合」（yield）——不 reject、不报错，只是让这一步没有输入。

这一点我们的实现还没用上：我们只用 pre-step 确认出队，**没有用它来实现「让出/拒批」**。

## 七、它还传了一个我们没用的参数

```js
agent.followup(message, { idempotencyKey: deliveryKey })
```

我们读到的 `Agent.followup` 签名是 `followup(message: UserMessage): void`，只有第一个参数。
**这个第二参数是否被 DSH 采纳，需要单独核实**（若被忽略，则它的幂等全靠自己的 `inbox.dedup_key`）。

---

## 八、对照表与取舍

| 维度 | DS Bot | Hive（当前） | 该不该跟 |
|---|---|---|---|
| 排队粒度 | 工作项 | 投递任务（=消息） | **中期要跟**：一条消息被合并/拆回时，工作项模型更自然 |
| 优先级 | 三档 | 无 | **要跟**：前台/交互/后台是真实需求 |
| 出队原子性 | SQL DELETE | 内存锁 | 单进程够用；多进程再换 |
| 死锁防护 | BFS 环检测 | 跳数上限 3 | **要跟**：环检测才防得住互相等待 |
| 幂等 | 唯一索引 | 内存 + 数组扫描 | 中期跟 |
| 让出回合 | `pre-step` 返回空 messages | 未使用 | **可跟**：需要「中途让出」时才用 |
| 持久化 | SQLite | JSON + 防抖写 | 量大了再换 sqlite |
| 依赖 | better-sqlite3 等 | 零依赖 | 我们更轻，这是优点 |

## 九、结论

它的复杂度不在「队列」，而在**把多 Bot 协作建模成一张可查询的图**（works + calls + waits + 环检测）。
我们现在的 TurnQueue 是一个正确的**单 Bot 投递队列**，但还只是它那套模型的子集。

**下一步优先级建议**（不改代码，先记着）：

1. 加优先级三档（成本低、收益立刻可见）；
2. 加「等待边 + 环检测」（防死锁，这是多 Bot 编排的真问题）；
3. 排队粒度从「消息」升级到「工作项」（改动大，等 UI 之后再评估）。

另：他们把「让出回合」做成 `pre-step → 空 messages`，我们迟早也需要这个能力（比如 Bot 被叫停但不想丢掉已排队的活）。
