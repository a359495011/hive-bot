# ds-bot 0.4.3 底层拆解（深度）

> 采样：2026-12-03 18:10 · 只读静态分析，未运行、未联网、未改配置。
> 方法：五个方向并行读源码（存储 / 回合 / 群聊 / 上下文 / 通道），每条结论带文件行号。
> 修正：**外部 API 实际端口是 `127.0.0.1:17830`，不是 8788**（README 已过时；`8788` 在包内 0 命中）。

---

## 一、全局架构

```
                        ┌────────────── DSH 宿主进程 ──────────────┐
 浏览器 (client.js) ──► │ ctx.connection.fetch  /api/bot (单端点 RPC)│
                        │                      /api/bot/feed (SSE)  │
 外部客户端 ──────────► │ 127.0.0.1:17830  /v1 + /mcp + /compat     │
                        │                                          │
                        │  turns ─ delivery ─ dsh-adapter ─ agents   │
                        │    │        │            │               │
                        │  groups ─ ledger ─ goals ─ tasks          │
                        │    │                                      │
                        │  parts ─ steward ─ chat-index(FTS5)       │
                        │  memory ─ memory-review ─ memory-tidy     │
                        │  store(state.json) ─ home-lock            │
                        └──────────────────────────────────────────┘
```

一句话：**它不是一个新内核，而是把 DSH 的 Session/Agent 编排成团队**。所有 Bot 回合最终仍落在 `agent.followup / steer` 上。

---

## 二、数据层：一个 JSON + 一本账

### 2.1 state.json（唯一写者）

`store.js:40` 顶层键（持久化）：

```
version · lastSeenVersion · workspaceId · mainBotIds[]
bots{} · rooms{} · agents{} · sections[] · privateArchives[]
capabilities.items{} · plugins{slots,enabled,offFor,custom,snapshots,sources,knownPrefixes}
exchanges[] · exchangeTurns{} · works{} · closedWorks{} · pairLoops{} · workSeq
requests{} · questions{} · views{} · closedCards{} · closedCardSeqs{}
prefs{} · switching{} · contextParts{} · revision
```

- 可重建（不持久）：questions / views / closedCards / contextParts / switching / roomBatches / roomReports。
- 遗留只迁移：exchanges（转 ledger）、works / closedWorks / pairLoops（handoffs 已不写）。

**写入**：各模块改内存 → `rt.save()` → store 单槽合并 → 取快照 → `revision+1` → temp → flush → `replaceFile`（`store.js:905-963`）。Windows 改名 EPERM 重试 6×40ms；先 flush 再换名，否则掉电后是空文件（=空团队）。

**锁**：`state.lock` JSON `{pid,host,token,since}`，15s 心跳、60s 过期、token 定归属；3 次抢占，内容未变才删旧锁（`home-lock.js:36-100`）。第二个宿主**只读**；锁建不出时 `lockBroken` 反而 fail-open 可写（`store.js:247-253`）。

### 2.2 实体

`bots[id]`：name/role/instructions/color/avatar/model/effort/agentPreset/workDir/extraDirs/sectionId/permission/private/hidden/pinned/capabilities/packs/sessionId/segments[]/tasks[]/cacheAffinitySessionId…

`rooms[id]`：name/avatar/sectionId/members[]/admin/mode(admin|everyone)/notice/workDir/memberDirs{}/sessions{botId:sid}/segments{}/parts[]/log[60]/todos[]/goal/seen{}/permission。

**身份映射**：`bot.id = 首段 Session id` 永不变；`bot.sessionId = 当前段`；`room.id = 首群 Session`；群成员隐藏 Session 存在 `room.sessions[botId]`（`store.js:996-1012`，`roster.js:1002`）。逻辑地址 `foreground:/task:/room:/api:`，失效即 fail-closed，不回退私聊（`threads.js:162-194,217-281`）。

### 2.3 群账本

`ledger/group-<id>.jsonl`，一行一 JSON，只追加；state 只留末 **60** 行、单行只留 **2000** 字；缓存 32 本/32MB 逐出；写失败回滚内存并置 torn，下条前补 `\n`（`ledger.js:20-27,243-267,585`）。删群连带删文件与缓存。

---

## 三、回合：四路入口，一条串行

### 3.1 消息进来

| 来源 | 路径 |
|---|---|
| 人（DSH UI） | `sessionController.prompt` → `user/message`（`turns.js:1070`） |
| Bot 对 Bot | team tool → `rt.deliver` → 账本 → coordDb inbox（`delivery.js:230`） |
| 群 | 群 Session `user/message` → `roomInbox` → `group_relay`（`turns.js:1354`，`groups.js:3311`） |
| 外部 API | `/v1` → auth → 限流 → runs（`api/index.js:93-108`） |

### 3.2 回合状态机

```
idle → turn/start → running → turn/end(reason)
reason: completed | yielded | aborted | error | max-tokens   (turns.js:1601-1642)
```

回合内：`agent/pre-step` 准入包装（失控守卫 / 预算）→ `assistant/message` 累积文本 → `turn/end` 分类失败 → 结算/回信（`turns.js:1197,1523,1538,1746`）。

### 3.3 并发：一个 Session 严格串行

- 每 Session 单 active claim（`dsh-adapter.js:818-820`）；一个 Bot 可多 Session 并行（私聊 / 群席位 / 任务）。
- **双队列**：`followup` 进 next-turn（排队）；`steer` 进 next-step（下一步放行）；用户私聊插话可升级为「中止当前模型调用 → 插到队首」（`steer.js:135-167`）。
- 投递状态：`queued → running → completed|failed|aborted|not_found`，`consumed` 区分是否真进历史；`delivery_attempt` 每次 +1（`dsh-adapter.js:66-117`，`coordination-db.js:1681`）。
- 去重键：`exchangeId/idempotencyKey → deliveryKey`（`delivery.js:283`）。
- 失败分类：阻塞码 12 种、暂停码 2 种（`turns.js:20-23`）；「状态未知」显式建模为 `needs_verification`，不盲跑。

### 3.4 交接（handoffs）

结构 `work / call / wait`，支持 `ask_back`。包 = childWork + call + wait + inbox 首消息 + 图像/文件（`handoffs.js:487-522`）。预算 = `窗口 − 原生占用 − 当前轮 − 附件 − 工作预留`，预留 16KB 起、不超半窗，**当前轮永不裁**（`handoff-budget:132-269`）。结果落库，超 2000 字外置 `handoff-results/<id>.txt`。

### 3.5 重启恢复

`adoptLiveWork` 接管运行中的 Agent，`queryDeliveryStatus` 逐单对账；Session 丢失的非前台 work → failed；孤儿 approval wait 取消防死锁（`resume.js:171-352`）。

---

## 四、群聊：说话与叫人是两套协议

### 4.1 三路协议（`room-message.js`）

- `visible`：正文，只显示，**不唤醒任何人**。
- `call`：显式唤醒，建等待边前做有向环检测（`room-message.js:118`）。
- `result`：把结果回投给调用者。

正文里的 `@` **只显示不委派**；委派必须用显式 `call` 信封（`room-message.js:7-9`，`groups.js:173`）。这是防回声风暴的关键。

### 4.2 路由

```
用户消息 → @名 → 只这些人并行
           @all → admin 先，其余 ordered 串行
           admin 模式无 @ → 仅 admin
           everyone 模式 → 依次发言
Bot 消息 → 只有显式 call/result 才叫人
```

`[PASS]` 不写正文；240s 超时发 missed 通知但不中止回合（`groups.js:133,2739`）。成员上限 12，notice ≤2000。

### 4.3 隐藏 Session

每个成员在群里一份隐藏 Session：`createSession("{bot} · {room}")`，写 `room.sessions` 与 `groupOwners`；重启由 `store.js:1124` 重建。与私聊 owner 分离，私聊读不到群发言，群也不读私聊（`groups.js:794,3431`）。

### 4.4 群目标（goals）

```
drafting → active ⇄(pause/resume) → complete | stopped → pastGoals[5]
阶：pending → active → passed
```

- start 必须有 objective / acceptance / stages（≤20 阶、每阶 ≤12 任务、任务绑现成员）。
- **passed 必须带 evidence**；complete 必须全阶 passed + evidence + summary（`goals.js:300,359-366`）。
- 同阶 rework 4 次自动 paused(system)（`GOAL_STAGE_REWORK_LIMIT`）。
- 只有 admin/Main 推进，成员只读；回合后空闲才唤醒 admin，连 2 次无进展转 idle 等用户。

---

## 五、上下文：先压，后换

### 5.1 阈值

```
usable = max(win − reserve, win/2)
check  = min(usable × 0.8, hard)
hard   = 0.95 × usable            (默认窗 500k)
grow   = base + check/4           (滞回，防抖动)
```

### 5.2 决策

```
turn/end → 未过 check → 退出
         → 结构化信号（跑任务/子 agent/待答/目标）→ 直接 compact（不误杀）
         → steward 小模型（≤40 行，6k tokens 预算）→ switch | compact
```

- **compact**：原 Session 内压前段，保留「发给 Bot 的消息逐字」，标 `[Checkpoint N]`，epoch+1，重写记忆快照（`parts.js:2042-2055`）。
- **switch**：写交接 note（同前缀吃缓存）→ 新 Session → `[Handoff · part N]` → 旧段归档（`parts.js:3485-3490`）。
- 触发新 part 的时机：stop point、hard 线 mid-turn、overflow、folder/engine/preset/cutoff/runtimeLost。
- note 失败且未过 hard → 原地等，不拆活动回合。

### 5.3 压缩后原文

FTS5 索引是日志的派生：`messages` + `lines(content='messages', trigram)` + `tool_outputs` + `marks`。被 compaction 阴影掉的消息仍在日志里，**仍可搜**；只隐藏当前轮（`chat-index.js:203-217,411-478`）。≥3 字走 MATCH/BM25，短词 LIKE，CJK 零命中退二字组。

---

## 六、记忆：规则进提示，内容进快照

- 三作用域：`bots/<id>/`、`groups/<roomId>/`、`team/`，各 `MEMORY.md + <topic>.md`。
- 条目：`- 文本 [id: ab12; source: …; added: …]`；`## Index` 放 `[[topic]]`。
- 限额：entry 300、bot 8k、group 12k、team 4k、topic 16k、topics 40。**超限不拒写**：最老非 pinned 条目移入 `earlier`，topic 满续 `<name>-2`。
- 注入：系统提示只放静态规则；常驻内容作 part 开头的**快照消息**，压缩后 epoch 变化重生；之后变化发 memory-update 消息。自动召回每 part ≤5 条/3k 字。
- 自动 review：回合后，16k 文本、≤8 变更、≤4 轮、重试 30/120/600s×3。**只信 owner**：`im:`/`api:` 来源整簇外部化，防经 review 洗白注入。
- tidy：30min tick、每日、≥8 条才动、一次 ≤1/5、预算 24k、退避 15m/1h/4h/12h；撤销只对最近一批，文件被动过就整体拒绝。

---

## 七、前后端通道

### 7.1 浏览器侧：单端点 RPC

- `POST /api/bot`，body `{endpoint,payload}`，**205 个 case** + 9 个前缀族；响应恒 HTTP 200，错误在 body（`channel.js:666-1568,135-136`）。
- `GET /api/bot/feed`：SSE，服务端每 **6s 强制轮换**（躲桌面 10s 锁），重放环 512 条/4MB，游标 `boot:seq`。
- 但**浏览器实际走轮询** `state`（可见 1.5s / 隐藏 10s / 无变化翻倍封顶 5s），SSE 的消费代码在 bundle 里是死代码（`client.js:30128` 无调用点）。两套实时机制并存。
- 增量：`revision`（持久）+ `liveKey`（易变），命中返回 `unchanged`。
- 只读宿主只放行 `READS` 白名单。

### 7.2 外部 API：`127.0.0.1:17830`

- `Authorization: Bearer dsb_live_<keyId>_<secret>`，scrypt 校验、30s 缓存、同 IP 10 次失败/分 → 429。
- 路由族：`/v1/bots|groups|team/memory|runs|uploads|events`，`/mcp`（10 工具），`/compat/openai/v1`。
- 安全：非回环要 `confirmLan`；Host 头必须回环（防 DNS rebinding）；**任何 Origin 头直接 403**；URL 带 token 直接 401；`private` Bot 未确认一律 404。
- 权限：per-token `targetScope/botIds/roomIds`；远程面走白名单分类表，`unclassified` 默认拒绝。

### 7.3 插件 SDK

`mount(host)` 拿到整个 `rt`、`defineTool`、`addSystemPrompt`、`pluginDataDir`。**没有进程级沙箱**，一律 `trusted-worker`；补偿是 consent 指纹 + 内容哈希 + 离线 kill-list。

---

## 八、阈值总表

| 项 | 值 |
|---|---|
| 锁心跳 / 过期 | 15s / 60s |
| 群成员上限 / notice | 12 / 2000 字 |
| 群回复超时 | 240s |
| state 群日志保留 | 60 行，单行 2000 字 |
| exchanges 上限 | 600 |
| 上下文 check / hard | 0.8×usable / 0.95×usable |
| 记忆上限 | entry 300；bot 8k；group 12k；team 4k；topic 16k |
| 记忆占窗 | 2% |
| review | 16k 文本 / 8 变更 / 4 轮 |
| SSE 轮换 / 重放环 | 6s / 512 条 |
| 浏览器轮询 | 1.5s 可见 / 10s 隐藏 |
| 外部 API 端口 | **17830** |

---

## 九、坑（代码注释明说的）

1. 群 `call` 绝不能走裸 dispatch（`dsh-adapter:773`）。
2. 未提交历史前 `cut` 会吞消息（`steer.js:754-756`）。
3. flush 抛错但已入队须当已投，不能重投（`dsh-adapter:954-961`）。
4. 403 可能是内容审计而非密钥（`turns.js:30-34`）。
5. 状态未知一律 `needs_verification`，不盲跑。
6. 正文 `@` 不是委派，模型容易误判，prompt 必须明说。
7. 整文件重写逼长文本外置；坏 JSON 备份后转只读，不自动清空。
8. pid 会复用，所以锁必须心跳 + token。
9. 新增 channel endpoint 必须在分类表登记，否则手机/浏览器一律拒绝。
10. `/api/bot` 恒 200，只判 `response.ok` 会漏错。

---

## 十、可借鉴（按对我们的价值排序）

1. **正文与委派分离**：`visible / call / result` 三路 + 环检测。我们的群现在只要 `@` 就投递，回声风暴只靠 maxHops 挡。
2. **append-only 账本 + 60 行热视图**：state 不膨胀，UI 只读最近。我们的消息全在 bots.json。
3. **单端点 RPC + READS 白名单 + revision/liveKey 双游标**：只读副本也能服务，增量便宜。
4. **检查线 → 结构化信号短路 → 小模型二选一**：先避免误杀，再问 steward。
5. **记忆规则进提示、内容进快照**：前缀缓存稳定 + 内容可更新。
6. **逻辑地址 fail-closed**：失效 task/room 地址绝不回退私聊。
7. **幂等键贯穿账本→inbox→回执**，崩溃可对账。
8. **写者租约 + 读端跟随**：我们两个宿主同开正缺这道闸。

---

## 十一、不可借鉴

- 205 个 case 的单端点 RPC、75 模块一次性安装：维护成本高。
- 8 IM、4.1MB 美术资产、邮箱/OAuth 连接器、电脑控制：面太宽。
- 无沙箱的插件 SDK（trusted-worker）：我们用不上，也不该开。
- 第三方模型聚合：红线。

---

## 十二、对我们 v1.1 / v1.2 的落点

| 我们现状 | ds-bot 做法 | 建议 |
|---|---|---|
| 记忆（刚做：两作用域、手动） | 三作用域 + 自动 review + tidy | v1.1 补 review（回合后小模型提炼），tidy 先不做 |
| 消息全在 bots.json | ledger jsonl + 60 行热视图 | v1.2 迁移，先双写 |
| 群 @ 即投递 | visible/call 分离 + 环检测 | v1.2 改协议，兼容旧 `@` |
| 无上下文压缩 | steward 二选一 + checkpoint | v1.1 做 steward-lite（只 compact，不 switch） |
| 无租约 | state.lock 心跳 | v1.2 补，防止双宿主互踩 |
| 无外部 API | 17830 单端口三形态 | v1.3 再做 |

---

## 十三、未核（NOT_RUN）

- 未运行 ds-bot；所有状态机来自代码结构与注释，不是实测。
- DSH asar 内的 `dsh.client` 加载器、`/api/bot` 会话鉴权实现未核。
- 磁盘上的真实 state.json / state.lock 未读（避免碰用户数据）。
- `engine.compactNow / compactIfNeeded`、`session.surface` 的 DSH 侧语义未核。
- IM、手机推送、密钥加密细节未核。
