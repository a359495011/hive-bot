# 对标清单（DS Bot → Hive）

状态：2026-12-01 18:10　基线：`v0.1.0-orchestration`（`3c7b5f8`）

用法：**逐项打勾**。勾的条件是「有证据」，不是「我觉得做了」。

---

## A. 16 项能力账

| # | 能力 | 状态 | 证据 / 缺口 |
|---|---|---|---|
| 1 | 多 Bot 常驻会话、Bot 档案 | ✅ | `hive_bot_create`，独立 session + 人格段落；重启后 `botCount=4` |
| 2 | 群聊 @ 路由、兜底、未命中拦截 | ✅ | `mention` / `fallback-main` / `unmatched-mention`（0 投递 + note） |
| 3 | Bot 间互投、转派 | ✅ 单向 | `hive_message` 转派不等回；双向等回见 #12 |
| 4 | 消息幂等（dedup） | ✅ 已核实 | 见下方「核实结论」 |
| 5 | trace 审计、可回放 | ✅ | `traceId` 贯穿 message 与 delivery；`hive_group_log` 可回溯 |
| 6 | 队列：入队 / 边界出队 / 超时 / 合并 / 节流 | ✅ | 见 `docs/ACCEPTANCE.md` 第三轮 |
| 7 | 失败处理：orphan 池 + retry/discard | ✅ | 独立池、分页、retry 回队尾、discard 留痕 |
| 8 | 客户端 UI 面板 | ❌ | v0.2 |
| 9 | 团队资产包导入导出 | ❌ | v0.2（`teams.export/import` 仅签名，返回 `UNSUPPORTED`） |
| 10 | 三档优先级 | 🟡 代码已有 | `PRIORITY_RANK`，提交 `956b5b6`，**未安装** |
| 11 | 工作项粒度（一个工作含多条消息） | ❌ | v0.3 评估 |
| 12 | waits 等待边：call / ask / approval | 🟡 仅 `call` | `hive_call`（`956b5b6`，未安装）；ask/approval v0.3 |
| 13 | 等待环检测 | 🟡 代码已有 | `WaitGraph.reaches` BFS，成环抛 `DEADLOCK`（未安装） |
| 14 | 审批门禁、密钥管理 | ❌ | v0.3 |
| 15 | IM 平台（它 8 个） | ❌ | v0.4，只做飞书 |
| 16 | SQLite 持久化 | ❌（JSON） | v0.3 或按需 |

### 核实结论（A#4）

**一句话**：我们的查重完全落在自己的 store 里（`state.queue` 的 `key = messageId:botId`），
**从来没有依赖 `followup` 的第二参数**——那个参数在 DSH 里根本不存在。

代码两行：

```js
// turn-queue.js:244-250
keyOf(messageId, botId) { return `${messageId}:${botId}` }
hasKey(messageId, botId) { return this.state().queue.some(task => task.key === this.keyOf(messageId, botId)) }
```

```js
// bots.js:227 —— 只传一个参数
handle.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
```

对照组：DS Bot 写的是 `agent.followup(message, { idempotencyKey })`，第二个参数被 DSH 忽略，
它的幂等靠 `inbox.dedup_key` 唯一索引。**我们不欠这笔账。**

---

## B. 明确吸收的 8 条（思维一样，实现自己写）

| # | 它的做法 | 我们怎么落 | 时机 |
|---|---|---|---|
| B1 | 幂等靠存储唯一键 | 已有自有键；补一条「入队即唯一」的约束检查，量大了随 SQL 换唯一索引 | **立刻** |
| B2 | 三档优先级 | 字段与排序已就位（`PRIORITY_RANK`）；**权重先不拍死**，等真实负载分层出现再定 | 已实现，权重待定 |
| B3 | 原子认领（认领即状态迁移） | 出队由一个入口完成 `queued → inflight`，成功即认领；把锁管理收敛进去 | **立刻** |
| B4 | 派发顺序 = Bot + 优先级 + 入队时间 | 已按此排序出队；需落成显式的 dispatch 结构而不是每次 sort | v0.1.x |
| B5 | waits 等待边 | `WaitGraph` + `hive_call`（call）；ask/approval 后续 | call 已写，未装 |
| B6 | 空消息让出回合 | `pre-step` 返回 `{kind:'enter', messages: []}` | **先测代价再上** |
| B7 | 表职责分离 | 队列 / 流水 / 等待拆成三处，一个结构别兼三职 | **立刻**（见下） |
| B8 | 工作项粒度 | 一个工作含多条消息流水 | v0.3 评估 |

### B7 自查：我们现在混了没有

**混了。** `state.queue` 同时装着：

- 活的排队任务（`queued/inflight`）
- 终态记录（`settled/failed/merged/discarded`，靠 `prune()` 裁到 100 条）
- 节流时间戳在 `state.throttle`（这个分开了，算对）

**该拆**：活队列一个结构，终态流水一个追加日志（只增不裁），`state.orphans` 已经独立（对）。

---

## C. 明确不跟的 6 条

| # | 它的做法 | 为什么不跟 |
|---|---|---|
| C1 | 一次上 8 个 IM 平台 | 适配器维护成本压死进度；先飞书 |
| C2 | SQLite 五表 + 备份/损坏恢复 | 现阶段 JSON 够用；量到了再换，别提前背复杂度 |
| C3 | OpenAI 兼容 API + MCP server 对外 | 先把「人↔Bot」跑顺，对外协议是另一个产品面 |
| C4 | 内置浏览器 / 电脑控制 | DSH 已有现成工具，交给宿主 |
| C5 | 第三方插件 SDK | 没有生态前，SDK 是负债 |
| C6 | 4.9 MB 自建前端 | 用 DSH 的 Slots，不重复造 UI 基建 |

---

## D. 每版本验收口径

### v0.1（已完成，`v0.1.0-orchestration`）

| 项 | 验收方式 |
|---|---|
| 队列全链路 | `docs/ACCEPTANCE.md` 第三轮：超时/合并/拆回/节流/orphan 五项全绿 |
| @ 路由 | mention / fallback / unmatched 三种路由各有原始返回 |
| 持久化 | 重启后 `botCount` 与群/消息完整 |

### v0.1.x（收尾，当前进行中）

1. 安装 `956b5b6`（优先级 + 环检测 + `hive_call`）；
2. 队列五项验收：①节流积压 8 条 2 分钟 0 timeout（**须同时报告 stalled 是否被触发**）②长任务中间排 3 条 90 秒仍 queued ③offline 60s → `unreachable` ④retry 4 次 → `discarded` ⑤注入 pump 故障 → 600s → `stalled`；
3. 新能力验收（八项）：
   - ⑥ 优先级：同 Bot 灌 `background` 5 条 + `foreground` 1 条 → foreground 必须先出队；
   - ⑦ 环检测：A 调 B、B 调 A → 必须 `DEADLOCK`，且**两边都不建边**；
   - ⑧ 环检测收尾：正常 A 调 B 完成后，`waits` 图必须为空（`finally` 拆边生效）；
   - ⑨ **饿死测试**：持续灌 `foreground` 5 分钟，`background` 那条必须最终出队。

   > ⑨ 是新增门槛。原来的严格优先级会让低优先级任务无限饿死，
   > 已加**老化（aging）**：每等 60 秒有效优先级提升一档，最高到 `foreground`，
   > 于是被压久的任务会自动浮到队首。⑨ 不过就说明老化没生效。
4. B1/B3/B7 落到代码：唯一约束入口、认领单入口、终态流水独立。

### v0.2

- UI 面板：Bot 列表 + 队列指示灯 + 群聊窗口 + orphan 操作；
- 资产包：`teams.export/import` 从 `UNSUPPORTED` 变成可用，含 schema 校验与迁移。

**验收**：面板里能建 Bot、发消息、看到 `pending/inflight` 变化；导出的包再导入能复原同一套 Bot 与群。

### v0.3

- 工作项粒度、ask/approval 等待边、审批门禁 + 密钥、SQLite 持久化。

**验收**：一个工作项跨多条消息仍能正确 settle；A ask B 的等待边可查询可解除；密钥不出现在任何日志与导出的包里。

### v0.4

- 飞书长连接接入。

**验收**：手机飞书发一句，本机 Bot 在 3 秒内回；断网重连自动恢复；同一 appId 不与其他宿主互踢。

---

## E. 本轮实测结果（2026-12-01 18:24–19:00）

| # | 用例 | 结果 | 关键数字 |
|---|---|---|---|
| ① | 节流积压 8 条 / 2 分钟 / 0 timeout | ✅ | 0 条 timeout；**`stalled` 未触发**（2 分钟窗口内本来就触发不了，阈值 600 秒） |
| ② | 长任务 + 中途 3 条 / 90 秒仍 queued | ✅（改造后） | 98 秒、115 秒两次采样均为 `queued` |
| ③ | offline → 60 秒 → unreachable | ✅ | `error=unreachable`，≈60 秒 |
| ④ | retry 4 次 → discarded | ✅ | 前 3 次 `UNREACHABLE`，第 4 次 `discarded`（`小周 discarded:1`） |
| ⑤ | 注入 pump → 600 秒 → stalled | ⏳ 进行中 | 采样 257 秒仍 `queued` |
| ⑥ | foreground 先出队 | ✅ | FG 18:37:23；BG 24/25/26/26/27 |
| ⑥补 | 同档 FIFO | ✅ | BG 按 `seq` 1→5 严格递增 |
| ⑦ | A↔B 环检测 | ✅ | 报 `bot-7ed0ae4a → bot-1a970870 → bot-7ed0ae4a`，建边前拒绝 |
| ⑧ | 完成后 waits 空 | ✅ | `[]` |
| ⑨ | BG 出队耗时 | ⚠️ 0.6 秒（口径待重测） | 老化步长当时是 1 秒，BG 一秒即升档，**达标但原因不对**；已回落到 15 秒，需重测 |
| ⑩ | FG ≤10 秒 | ✅ | 0.88 秒 |

### 测试方法上的两条修正

1. **② 不能靠「让模型写长文」构造长回合**：3000 字任务 15 秒就跑完了，三次采样全落在 settled 之后。
   改用 `hive_debug_pump` 注入 pump 故障把队列钉住，才稳定复现「90 秒仍在排队」。
   > 代价：它证明的是「队列不会提前超时」，不完全等价于「长任务期间的排队行为」。真长回合用例待补。

2. **⑨ 的达标要看原因**：0.6 秒说明低档几乎没被压制，不是配额调度得好。
   老化步长回调到 15 秒后，⑨ 的合理预期是 **15–30 秒**。

### 本轮修掉的问题

| 问题 | 修法 |
|---|---|
| ⑩ foreground 被 6 条/分钟节流挡住 | foreground 绕过节流 |
| ④ `discarded` 永不可达 | retry 先计次再校验可达性 |
| `retry/discard` 返回 `not lossless JSON` | 返回值显式 `String()` |
| 老化 1 秒/档让低档失去压制力 | 回调 15 秒/档 |
| 合并会混档、合并后的任务丢优先级 | 只在同档内合并，合并任务继承该档 |
| 队列与终态历史混在一个数组 | 拆成 `state.queue`（活）+ `state.history`（只增，上限 500） |
| 认领逻辑散落在 pump 里 | 抽出 `claimNext()`：认领即状态迁移（对齐 DS Bot `claimReady`） |
| 终止信号丢状态 | `SIGTERM`/`SIGINT` 先落盘 |

---

## F. 最终验收：入口统一 + FIFO 回复对齐（2026-12-01 21:04）

背景：改造前单聊（`hive_send`）与转派（`hive_message`）绕过队列，
「优先级 / 幂等 / 超时 / 死信 / 追踪」只覆盖群聊与工作流。本轮把它们统一进队列，
并为单聊加了**旁路**（绕过节流与单飞）与**回合 FIFO 等待者**（严格 1:1 回复对齐）。

### 五条用例（同一轮实测）

| # | 用例 | taskId | 耗时 | 回复 |
|---|---|---|---|---|
| ① | 单聊 · 一词回答 | `task-mx4pkzh5-r5hx` | **0.93s** | 连衣裙 |
| ⑤-a | 并发 · AAA | `task-mx4pl28s-fmcg` | **0.54s** | AAA |
| ⑤-b | 并发 · BBB | `task-mx4pl2nv-a85e` | **0.97s** | BBB |
| ⑤-c | 并发 · CCC | `task-mx4pl3f0-wmqd` | **0.92s** | CCC |
| ② | 多步 · 转派给美工 | `task-mx4pl6hy-2os1` | **2.78s** | 已转 |
| ②-b | 下游接活 | `task-mx4pl84s-7a52` | 6.34s | settled |
| ③ | 群聊 · @质检 | `task-mx4pl8nb-ahdd` | **5.25s** | settled |
| ③-b | 质检主动回群 | `task-mx4plc4s-mob7` | 6.69s | 「最该盯的是功效宣称…」 |
| ④ | 工作流 pick | `task-mx4pl9uh-s9qu` | **0.34s** | settled |
| ④-b | 工作流 copy | `task-mx4plbnx-ahr2` | **1.74s** | settled |

### 极端用例（AAA / BBB / CCC 并发 3 条）

```
AAA → task-mx4pl28s-fmcg   538ms   reply: AAA
BBB → task-mx4pl2nv-a85e   972ms   reply: BBB
CCC → task-mx4pl3f0-wmqd   918ms   reply: CCC
```

**断言结果：严格 1:1，零串话。** 三条几乎同时入队、各自等自己的回合，
由 `replyQueue` 的 FIFO 等待者逐回合交付，不依赖「sessionId + 最后一段文本」这种近似。

### 指标（同一时刻）

```
hive_guard_status:
  当前暂停 0 个会话；累计暂停记录 0 条
  阈值：连续全错步 3 / 步内连续失败 4 / 重复调用 3

queue.status（9 个 Bot 合计）：
  pending 0 | inflight 0 | cancelled 0
  failed: BotA 1、BotB 5、小周 2   ← 全部是 21:00 之前的历史遗留
  discarded: 小周 1                ← 上轮 retry 验证留下
```

**本轮零误杀**：`pauses = 0`，本轮新任务 `failed/discarded` 均为 0。

### 一个真实链路里的意外收获

群聊第 ③ 条里，**质检 自己调用 `hive_group_post` 把结论发回了群**（`task-mx4plc4s-mob7`），
归属正确记为 `质检`。说明「Bot 主动发言 + 归属判定」在真实使用中自洽生效，不是只在测试里成立。

### 本轮修掉的问题

| 问题 | 修法 |
|---|---|
| 返回值含 `error: undefined` → 工具输出校验失败 | 条件展开，仅在定义时带该字段 |
| `hive_send` 输出 schema 未声明 `state`/`error` | 补齐声明并把 `state` + 耗时放进 render |
| orphan 池无限增长 | 启动 GC，保留最近 200 条并记日志 |

---

## G. 结项记录：监控与交接（2026-12-01 21:11）

### 监控（两道防线）

| 层 | 频率 | 内容 | 出口 |
|---|---|---|---|
| 插件内看门狗 | **60 秒** | `guard-paused`（回合被守卫拒批）、`inflight-stuck`（发出 2 分钟未进回合）、`queue-backlog`（单 Bot 待投 >20） | `hive_alerts`（同类 5 分钟去重，最多留 50 条） |
| DSH 定时任务 | **5 分钟** | 调 `hive_alerts`，无告警只回「巡检正常」，有告警逐条列出 | 推送到主会话 |

定时任务 id：`schedule-2b1bcb02-d922-418b-891d-948ed201c141`（只读，不改队列/Bot）。

### 交接必读（红字）

> 单聊走**旁路 bypass**：同时绕过节流与单飞。回复对齐**完全依赖 `replyQueue` 的回合 FIFO**。
> 任何改动只要破坏「入队顺序 == 回合顺序 == 等待者顺序」，就会出现串话（问 A 返回 B）。
> 相关函数：`bots.js` 的 `awaitReply` / `onTurnEnd` / `dropReplyWaiter`。

### v1.0 基线清单

| 层 | 内容 |
|---|---|
| 调度内核 | 三级优先级 + 老化 15s + 配额 + 单飞 + 合并 + 节流 + 两档超时（60s/600s）+ 死信 + orphan GC + 取消 |
| 统一入口 | 单聊 / 群聊 / 转派 / 工作流节点全部入队（`hive_call` 例外：天然同步阻塞） |
| 编排 | 群聊 @ 路由 / `[PASS]` / Bot 互投 / `hive_call` 环检测 / 工作流 DAG |
| 守卫 | 步边界（连续 3 步全错）+ 步内（连续 4 次失败 / 重复 3 次），零误杀 |
| 接口 | RPC 契约 v1（11 方法 / 固定错误码 / 分页 / 幂等）+ 31 个工具 |
| 交付 | 角色管理（含热替换人格）+ 资产包导入导出（幂等）+ 统计基线清零 |
| 文档 | ARCHITECTURE / BENCHMARK / RPC / ARCH / ACCEPTANCE / STRATEGY / DSBOT-ANALYSIS / DSBOT-INTERNALS |
| 标签 | `v0.1.0-orchestration`、`v1.0-queue-bypass` |

### 仍然已知的短板

1. `hive_call` 未入队（同步阻塞语义所需，暂时保留）；
2. 群消息表 `messages`/`deliveries` 无界增长（未裁）；
3. 进程强杀仍会产生 orphan（有 GC，但没有优雅交接）；
4. 客户端面板未做 —— 一切交互仍靠工具调用。
