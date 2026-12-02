# Hive 运行架构（实测版）

> 这份描述**代码实际怎么跑**，不是设计意图。设计契约在 `ARCH.md`，接口在 `RPC.md`。
> 依据：`index.js`（42KB）+ 5 个 host 模块，与 2026-12-01 的十项验收实测。

---

## 一、三层结构

```
┌─────────────────────────────────────────────────────────────┐
│ DSH 宿主（Electron 主进程 / cordis 插件树）                   │
│  ├─ @deepseek-ai/dsh-agent-loop   agents.create / resume / cancel
│  ├─ @deepseek-ai/dsh-session      会话持久化 + 事件流
│  ├─ @deepseek-ai/dsh-tools        工具注册表
│  └─ @deepseek-ai/dsh-system-prompt 人格段落
└────────────────────────┬────────────────────────────────────┘
                         │ 只通过上面四个公开服务
┌────────────────────────▼────────────────────────────────────┐
│ Hive 插件（一行 bundle：id=hive-bot）                        │
│                                                              │
│  BotManager ─── 建/恢复 Agent、接管人格与作用域工具            │
│  TurnQueue ──── 每 Bot 一条队列：认领/合并/节流/优先级/超时     │
│  GroupService ─ 群与 @ 路由：决定这条消息该给谁                │
│  WaitGraph ──── 等待边 + 环检测（BFS）                         │
│  WorkflowRunner 工作流：DAG 校验、节点推进、失败策略            │
│  BotStore ───── 单文件 JSON 持久化（防抖写）                   │
└────────────────────────┬────────────────────────────────────┘
                         │
                   ~/.dsh/hivebot/bots.json
```

**关键边界**：Hive 不直接碰模型、不直接碰会话文件。所有"让 Bot 干活"的动作最终都是一句
`handle.agent.followup(createUserMessage(...))`。

---

## 二、一条消息怎么走（群聊路径）

```
人发 @BotA 消息
   │
   ▼
GroupService.post
   ├─ 解析 @ → routeDecision: mention / fallback-main / unmatched-mention / self-mention
   ├─ 未命中成员 → 记 route=unmatched-mention，0 投递，直接返回（不猜人）
   └─ 命中 → 生成 messageId + traceId
        │
        ▼
TurnQueue.enqueue(bot, {text, messageId, priority})
   ├─ 幂等：key = messageId:botId，已存在则 DUPLICATE
   ├─ 队列满（50）→ QUEUE_FULL
   └─ 入 state.queue，deadline = now + stalledMs
        │
        ▼
TurnQueue.pump(bot)          ← 由入队、sweep(5s)、回合结束三处触发
   ├─ 单飞：已有 inflight 就返回
   ├─ Bot 忙 → 留队
   ├─ 节流（6 条/分钟）→ 留队；**foreground 例外，可绕过**
   └─ claimNext()：queued → inflight（认领即状态迁移）
        │
        ▼
BotManager.deliver → agent.followup(UserMessage)
        │
        ▼
DSH Agent Loop
   ├─ agent/pre-step（scope=该 Agent）→ TurnQueue.onPreStep：inflight → delivered
   ├─ 模型调用
   └─ turn/end → agent/status=idle → TurnQueue.onStatus：delivered → settled，并 pump 下一条
```

**出队顺序**（`pickNext`）：

```
1. 若 dequeueCount % quotaEvery === 0 且存在非 foreground → 选它（配额轮，防饿死）
2. 否则按 (effectiveRank, enqueuedAt, seq) 取最小
   effectiveRank = max( max(0, base - floor(等待/agingStep)), min(base,1) )
   → foreground 恒 0；interactive 恒 1；background 由 2 老化到 1 为止（封顶，永不越级）
```

---

## 三、四条其它入口

| 入口 | 路径 | 与队列的关系 |
|---|---|---|
| `hive_send`（单聊） | `BotManager.send` → followup → `whenIdle` → 取回复 | **绕过队列**，直接投；无优先级、无幂等 |
| `hive_message`（Bot 转派） | Bot 作用域工具 → `relay` → 目标 Bot 入队 | 走队列 |
| `hive_call`（Bot 互调等结果） | 建等待边 → `send` 等回复 → finally 拆边 | 不走队列（同步阻塞） |
| `hive_workflow_run` | `WorkflowRunner.tick`（2s）→ 就绪节点入队 | 走队列 |

> **⚠️ 红字条款（新人接手最容易踩的坑）**
> 单聊走**旁路（`bypass: true`）**：**同时绕过节流与单飞**，这是为了让人工实时指令不被队列挡住。
> 代价是——**回复对齐完全依赖 `replyQueue` 的回合 FIFO**：
> 一次 send 登记一个等待者，一次 `turn/end` 只交付给队首一个。
> 任何改动只要破坏了「入队顺序 == 回合顺序 == 等待者顺序」，就会出现**串话**（问 A 返回 B）。
> 改这里之前先看 `bots.js` 的 `awaitReply` / `onTurnEnd` / `dropReplyWaiter` 三个函数。

> 2026-12-01 起：单聊 / 群聊 / 转派 / 工作流节点**已统一入队**（`hive_call` 除外，它天然同步阻塞）。

---

## 四、状态机

### 任务（TurnQueue）

```
queued ──claimNext──► inflight ──pre-step──► delivered ──turn/end──► settled
  │                     │
  │                     ├── 投递失败 → queued（退避）→ 超 4 次 → discarded
  │                     └── 无进展 600s → failed(stalled) / 离线 60s → failed(unreachable)
  ├── 取消 → cancelled
  ├── 合并 → merged（原始条目保留，可 splitBack 拆回）
  └── 重启残留 → orphan（独立池，不裁剪）
```

### 工作流

```
节点: pending → running → settled
        └→ failed → (abort: 整单 fail / skip: 下游 skipped / retry: 再派一次)
运行: running → succeeded / failed / canceled / interrupted(重启)
```

### Bot

```
cold（没起会话）→ idle ⇄ running；offline 是人工标记（不消费队列）
```

---

## 五、持久化模型（一个文件，六张表）

`~/.dsh/hivebot/bots.json`

| 键 | 内容 | 裁剪策略 |
|---|---|---|
| `bots` | 身份、人格、模型、tags、offline | 不裁 |
| `groups` / `messages` / `deliveries` | 群、群消息、投递记录 | 不裁（会一直长） |
| `queue` | 活任务 | 终态搬到 history |
| `queue.history` | 终态流水 | 上限 500 |
| `orphans` | 重启残留 | 不裁 |
| `throttle` | 每分钟消费时间戳 | 滑动清理 |
| `waits` | 等待边 | 用完即删 |
| `workflows` | 定义 + 运行记录 | 未定 |

**写策略**：防抖 120ms 落盘 + 关键节点（认领/终态/取消）立即落盘。

---

## 六、并发模型（这是最容易被误解的部分）

- **单线程事件循环**：没有线程池，没有锁竞争。`locked` 集合只防「同一 Bot 两条 pump 并发」。
- **单飞是语义不是性能**：一个 Bot 同一时刻只跑一个回合——这是产品语义（它就是一个"人"）。
- **两个定时器**：`sweep` 5s（超时判定 + 推进）、`workflow.tick` 2s（DAG 推进）。
- **DDL 由 DSH 决定**：一次回合 = 一次模型调用，**中途不可切**。
  → 所以"抢占"只能做到「出队优先」，做不到「打断正在生成的那一次调用」。

---

## 七、故障域

| 故障 | 观测 | 恢复 |
|---|---|---|
| Bot 离线 | `failed:unreachable`（60s） | 上线后消息已在 orphan/死信 |
| 可达但无人消费 | `failed:stalled`（600s，需 gate：不忙+不禁流+连续 3 sweep 无出队） | 同上 |
| 宿主被杀 | 活任务 → `orphan` | 可 `retry` 回队尾 / `discard` |
| 模型报错 | 投递失败 → 退避重试（1s→2s→4s，封顶 30s） | 4 次后 `discarded` |
| 环依赖（运行时） | `DEADLOCK`，不建边 | 调用方拿到错误 |

---

## 八、已知薄弱点（按优先级）

1. ~~**路径不统一**：`hive_send` / `hive_call` 绕过队列~~ → **已闭环（2026-12-01）**：
   单聊 / 群聊 / 转派 / 工作流节点**统一入队**；单聊走**旁路**（`bypass` 同时绕过节流与单飞），
   回复用**回合 FIFO 等待者**严格 1:1 交付（`replyQueue`）。
   剩余差异只有 `hive_call`——它天然要同步阻塞等结果，走的是「建等待边 + send + 拆边」。
2. **Agent 状态与任务状态混用**：`unreachable`/`stalled` 是任务的 error，不是 Bot 的状态。
   → RPC 层要分开暴露，否则前端分不清"Bot 挂了"和"这条卡住了"。
3. **群消息表无界**：`messages`/`deliveries` 永不裁剪，长期会拖慢加载。
4. **重启即孤儿**：任何重启都会让在途任务变 orphan，没有"优雅交接"。
   → 已补 SIGTERM 落盘，但强杀仍靠 orphan 兜底。
5. **工作流与队列是两套计时**：2s tick + 5s sweep，节点就绪到实际入队最多差 2 秒。

---

## 九、一句话总结

**Hive = 一个把「多 Bot 协作」翻译成「DSH 的 followup + 回合边界」的适配层**，
复杂的地方不在调度算法，而在「谁有权代表哪个 Bot 说话、说了之后怎么确认它真的做了」。
