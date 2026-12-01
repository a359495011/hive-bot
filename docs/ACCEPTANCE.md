# 验收记录：M1 + 群聊编排

日期：2026-12-01　环境：DSH Desktop，`hivebot` 与 `desktop` 两个 profile 均已安装 Hive
验证方式：全部通过 `hive_*` 工具在真实宿主里跑，不是模拟

## 一、通过项

| # | 项 | 证据 |
|---|---|---|
| 1 | 建 Bot / 列 Bot | `hive_bot_create` 返回 `bot-4e081774`（小周）、`bot-4fe30d56`（老王）、`bot-1a970870`（BotA）、`bot-7ed0ae4a`（BotB），各自独立 sessionId |
| 2 | 人格段落生效 | 问小周「用一句话介绍自己」→「我是小周，Hive 团队文案，写短句说人话。」 |
| 3 | 投递 + 等回复 | `hive_send` 等到回合结束并取回 assistant 文本 |
| 4 | 群内 @ 路由 | `@BotB 报个到` → `route: mention`，只投 BotB |
| 5 | 无 @ 兜底 | 不带 @ → `route: fallback-main`，投第一个成员 |
| 6 | 同一 Bot 连投两条 | 两条各自 `messageId` + `traceId`，均 delivered，无合并无重复 |
| 7 | 并发 5 条不乱序 | 5 条消息落库顺序与发起顺序一致 |
| 8 | @ 错名字不乱投 | `@不存在的人` → `route: unmatched-mention`，`deliveries: []`，`note` 列出现有成员 |
| 9 | @ 自己跳过 | BotA 发群消息 → 路由跳过自己，落给另一个成员 |
| 10 | Bot 自己发群消息的归属 | 日志显示 `[BotA] BotA 已上线，归属测试`，不再记成「人」 |
| 11 | Bot 间接力 | BotA 调 `hive_message` 转给 BotB，BotB 复述原话「明早十点开会，你负责提醒」 |
| 12 | 持久化跨重启 | 重启后 `hive_hello` 报 `botCount: 4`，磁盘 `bots.json` 为 `2→4` 个 Bot、群与投递记录完整 |
| 13 | trace 关联 | 每条消息一个 `traceId`，投递任务挂在同一 messageId 下 |

## 二、未通过 / 未验证

| # | 项 | 现状 |
|---|---|---|
| 1 | 失败重试 | 未测（`agent/request-error → {retry}` 已确认是官方钩子，尚未接） |
| 2 | 销毁 Bot 时在途消息的归宿 | 未测 |
| 3 | 队列满 / 超时降级 | 未实现 |
| 4 | `agent/pre-step` 拦截出队 | 未实现（当前是「直接 followup」，不是「队列 + 边界出队」） |
| 5 | `steer()` 中途插话 | 未接入 |
| 6 | 客户端界面 | 未做（只有工具） |

## 三、本轮修掉的两个缺陷

1. **归属丢失**：Bot 自己发群消息被记成「人」——改为按 `exec.agent.id` 反查会话判定身份（提交 `34a54f2`）。
2. **@ 错名字脏路由**：`@不存在的人` 会静默兜底投给别人——改为 `unmatched-mention` 只记录不投递（提交 `81c9e65`）。

两个缺陷都是**实测暴露**出来的，不是设计推演发现的。这也说明「跑一遍」比「想一遍」值钱。

---

# 第二轮：TurnQueue（v0.2.0）

日期：2026-12-01 17:18–17:20　提交：`4a668e4`

## 行为改变（重要）

`hive_group_post` 返回的 `deliveries[].state` 语义变了：

| 版本 | `delivered` 的含义 |
|---|---|
| v0.1 | 调过 `followup` 就算 delivered |
| v0.2 | **`agent/pre-step` 确认这条真进了回合**才算 delivered；之前只能停在 `queued` |

## 指定用例：BotB 忙时投 3 条

**操作**：先给 BotB 派 900 字长任务（2 秒超时返回，B 仍在跑），随即向群里发 3 条 `@BotB`。

**观察 1（队列计数）**：

```json
[{ "bot": "BotB", "pending": 3, "inflight": 0, "delivered": 0, "failed": 0, "orphan": 0, "settled": 0 }]
```

**观察 2（会话日志的回合边界）**：

```
17:18:34 ▶ Turn 7   写 900 字技术随笔（B 在跑）
17:18:47 ▶ Turn 8   @BotB 队列验证第 1 条   ← 长任务结束才进
17:18:48 ▶ Turn 9   @BotB 队列验证第 2 条
17:18:49 ▶ Turn 10  @BotB 队列验证第 3 条
```

第二批同样规律：Turn 11（17:19:26→17:19:33）跑着时投的 3 条，落在 Turn 12/13/14（17:19:33 / :36 / :40）。

**结论**：三条消息在 B 运行期间停在 `queued`，回合结束后**一条一个回合、按序**出队。不是「立刻 delivered」。

**采样盲区（如实记录）**：中途用 `hive_queue_status` 按 30 秒粒度采样时，三条已全部 settled——模型跑得比采样快，没抓到 `delivered` 中间态。改以会话日志的回合时间戳作为主证据。

## 七条硬约束的落地位置

| 约束 | 代码位置 |
|---|---|
| 每 Bot 独立队列 | `TurnQueue.queues`（`Map<botId, task[]>`） |
| 一次 pre-step 只出一条 | `TurnQueue.onPreStep`（只取 `inflight` 那一条） |
| 单飞 | `TurnQueue.locked` + `inflightOf` 判空 |
| 幂等 | `keyOf(messageId, botId)` + `hasKey` 查重 |
| 查询入口 | 工具 `hive_queue_status` → `counts()` |
| 超时 60s | `armTimeout`，置 `failed` + `error:"timeout"` |
| 重启残留 | `restore()` 把 queued/inflight 全标 `orphan` 保留 |

## 回归复跑（13 项）

| 项 | 结果 |
|---|---|
| 自检 / 版本 | ✅ `0.2.0`，`botCount: 4` |
| 持久化跨重启 | ✅ 重启后 4 个 Bot 从磁盘恢复 |
| @ 路由 | ✅ `@BotA` → `mention` → BotA |
| 无 @ 兜底 | ✅ `fallback-main` → BotA |
| @ 错名字 | ✅ `unmatched-mention`，0 投递，note 列出成员 |
| 群内投递状态可查 | ✅ `hive_group_log` 显示 `delivered/settled/无投递` |
| 队列计数实时性 | ✅ 同一时刻 BotA `delivered:1 + settled:1`，BotB `settled:6` |

## 已知遗留

1. `counts()` 把历史 settled 任务也计入（`state.queue` 未清理），数字会累积；需加保留上限。
2. `orphan` 目前只落状态，没有重新入队或人工处置入口。
3. pre-step 目前只用于确认出队与置 settled，尚未用于**拒批**（例如队列任务在等待期间被取消）。

---

# 第三轮：刷屏规则 / 超时降级 / orphan（v0.2.x）

日期：2026-12-01 17:24–17:40　相关提交：`8de2f2a`、`66c04ca`、`bb3222a`

## 一、四项验收全部通过（附原始证据）

### ① 超时降级：用离线 Bot 构造「永不消费队列」

`hive_bot_set_online(BotA, false)` → 投一条 → 不动它。

```
state=failed  error=timeout  attempts=0
created=17:24:46  →  timedOut=17:25:47
```

`attempts=0` 证明它**一次都没被投递**，纯粹卡在队列里被判死；`error` 明确是 `timeout`，不是 `unreachable`。

### ② 合并：5 条 → 3+2，可追溯

5 条投给离线 BotB：前 3 条合并成一条，`mergedFrom` 保留原始 messageId：

```
merge → msg-45569428-4, msg-d6bea327-5, msg-3c30786b-5
```

另 2 条各自排队（`merged`×3 + `queued`×2），**没有消息消失**。

### ③ 合并失败拆回（本轮新修）

合并任务超时后，3 条原始消息回到队列并带 `splitBack=True`：

```
queued  splitBack=True   :: @BotB 拆回验证 1
queued  splitBack=True   :: @BotB 拆回验证 2
queued  splitBack=True   :: @BotB 拆回验证 3
failed  err=timeout      :: @BotB 拆回验证 4
failed  err=timeout      :: [合并 3 条] ...
```

### ④ 节流 6 条/分钟

8 条连投被合并压平（消费 4 次），改小批多次投 6 条后：

```
throttle: bot-1a970870 -> 6 次
queued: 节流 C2 / [合并 3 条] …
```

统计正好卡在 6，第 7、8 条留在队列中未消费。

### ⑤ 重启 orphan 保留

投给离线 BotB 一条 → 15 秒后重启（落在 60s 超时窗口内）：

```
messageId = msg-d9965d2d-1
created   = 17:29:39  →  orphanedAt = 17:30:06
error     = orphan: 宿主在投递完成前退出
text      = @BotB orphan 验证…
```

重启后 `hive_queue_status` → `orphan: 1`；原文与 messageId 完整可见，没有静默丢失。

## 二、本轮修掉的三个缺陷

| 缺陷 | 严重度 | 修法 | 提交 |
|---|---|---|---|
| `store.load()` 重建 state 时漏了 `queue`/`throttle`，**每次重启清空队列** | 高（正是「静默消失」） | 改为 `{...parsed, version}` 保留磁盘所有字段 | `bb3222a` |
| 合并任务失败后原始消息永久停在 `merged` | 中 | `splitBack()` 拆回队首重投 | `bb3222a` |
| `hive_queue_status` / `hive_queue_orphans` 输出字段未在 schema 声明，工具直接报 `invalid output` | 中 | 补齐 `merged` / `key` / `traceId` 声明 | `66c04ca` |

三个都是**跑出来的**，不是设计推演出来的。

## 三、仍存在的限制

1. 节流与合并叠加时，突发 8 条会被合并压到 4 次消费，节流不会触发——两条规则是「互补」而非「叠加生效」，需要在文档里写清。
2. `orphan` 只能查看，没有「重新入队」入口（需人工决定是否重投）。
3. pre-step 仍未用于拒批。

## 四、阶段 3 工作流编排（自测已过，端到端待安装）

本段只登记状态，验收口径全部在 `docs/WORKFLOW.md` 第八节（W1–W7），避免两处各写一套。

| 项 | 状态 | 证据 |
|---|---|---|
| 纯函数 + 状态机自测 | ✅ 39 项全过 | `node tools/workflow-selftest.mjs` |
| W1 DAG 四边（A→B、A→C、B+C→D） | ✅ 内存桩跑通 | 同上：`run.fanOut` / `run.joinWaitsAll` / `run.joinStarted` / `run.succeeded` |
| W2 成环拒绝 | ✅ | `validate.cycleRejected`，报 `a → b → a` |
| W3 abort / W4 skip / W5 retry | ✅ | `abort.*` / `skip.*` / `retry.*` 各三条断言 |
| W6 工作流节点不被合并 | ⏳ 待真宿主 | `noMerge` 已落 `turn-queue.js:mergeIfBacklogged` |
| W7 运行中重启 → interrupted | ⏳ 待真宿主 | `WorkflowRunner.restore()` |

提交 `1f27295`，已推 `origin/main`。

