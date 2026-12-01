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

---

# 第二轮深挖（`roster / turns / groups / bot-tasks`）

## 十、四个模块都是 `install(rt)` 闭包

`roster.js`(76KB)、`turns.js`(104KB)、`groups.js`(204KB)、`bot-tasks.js`(186KB) 都只导出一个 `install(rt)`——
所有能力挂在一个运行时对象上，**没有可单测的纯函数边界**（少数工具函数除外）。
这是它能塞进 500KB 编排逻辑的代价：耦合换体积。

我们反过来：`TurnQueue` / `GroupService` / `WorkflowRunner` 都是独立类，纯函数（路由、拓扑、环检测）单独导出。

## 十一、机制一：失控守卫（我们发现的最有价值的一条）

`turns.js:922-983` 维护一个 per-session guard：

```
guard = {
  consecutiveErrorSteps,   // 连续「整步全是错误」的步数
  stepTotal, stepErrors,   // 本步工具调用数 / 失败数
  recentCalls,             // 最近的调用，用来发现「重复相同调用」和「2 步循环」
  pendingArgs,
}
```

判定：某一步的工具调用**全部失败** → `consecutiveErrorSteps += 1`；
达到阈值 → 抛 `TURN_PAUSED_LOOP`，同时告诉模型：

> `Paused after ${count} consecutive tool-error steps. Reply with guidance or click Continue`

还有 `TURN_PAUSED_SWITCH_LIMIT`——**自动切模型次数超限也暂停**。

**我们缺这个。** 我们只有「任务级 attempts ≤ 4」，没有「单回合内的失败步数守卫」，
所以一个 Bot 可能在一个回合里疯狂重试同一个坏工具，烧完额度才停。

## 十二、机制二：群聊里的 `[PASS]`（可以主动闭嘴）

```js
const ROOM_REPLY = 'Reply with your message for the group, no name prefix: '
  + 'in a discussion, one or two short messages. ...'
const ROOM_REPLY_COMPACT = 'Reply for the group (no name prefix; [PASS] to stay silent).'

export const isPass = text => text === '' || /^\s*[[【(（]\s*pass\s*[\]】)）]|^\s*pass\s*[.。!！]?\s*$/i.test(text)
```

也就是说：**群里被点到名的 Bot，可以选择不接话**，用 `[PASS]` 表示。

**我们缺这个。** 我们的兜底规则是「没人被 @ 就交给第一个成员」——它必须说话，
哪怕这句话毫无价值。多人群聊里这会变成噪音。

## 十三、机制三：群回复的提示词契约

```
Reply with your message for the group, no name prefix
in a discussion, one or two short messages
```

三个约束都写进 prompt：**不带名字前缀**（他们有 `stripOwnName` 兜底）、**一两句短消息**、**讨论语气**。

我们的 `hive_group_post` 只把 `[群 名称]` 前缀拼进正文，没有对「怎么回」做任何约束，
所以 Bot 容易写出带自我署名的长段落。

## 十四、其它值得记的细节

| 机制 | 位置 | 说明 |
|---|---|---|
| `stripOwnName(name, text)` | groups.js:132 | 模型爱在开头写「BotA: 」，用正则剥掉 |
| `room.seq` 单调递增 | groups.js:575 | 移动端靠它判断消息是否过期 |
| 链式锚点 | groups.js:840 | 「连续 Bot→Bot 委派轮次」共享一个锚，避免无限接力 |
| `BLOCKING_CODES` | turns.js:20 | 凭据/额度类错误**直接阻塞回合**，不重试（`MISSING_CREDENTIAL`、`ACCOUNT_QUOTA`…） |
| `HANDOFF_ACK` / `LATE_ANSWER` / `isSilentTurnText` | 共享常量 | 有一套「静默回合 / 迟到回答 / 交接确认」的文本约定 |

## 十五、我们该抄的三条（行为层面，不抄代码）

1. **单回合失控守卫**：一步全错 → 计数；连续 N 步 → 暂停并请人介入。比任务级重试更早止损。
2. **群聊 `[PASS]`**：给被点到名的 Bot 一个「不接话」的合法出口，减少噪音。
3. **群回复契约**：把「不带名字前缀 / 一两句话 / 讨论语气」写进注入的提示词，而不是靠模型自觉。

## 十六、我们不跟的

- `install(rt)` 闭包式架构（牺牲可测性换体积）；
- 8 平台 IM 适配、内置浏览器/电脑控制、插件 SDK（见 `docs/BENCHMARK.md` C 段）；
- `BLOCKING_CODES` 那一长串平台特定错误码——我们只需 `unreachable` / `stalled` / `fatal` 三档。
