# 引擎验收 v1（故障注入版）

> **L2 验收状态：已毕业（2026-12-02）**
> 六项测试：4 项绿（其中 3 项为红→修→绿），2 项「能力不存在」已移交 L3 待办（不阻塞 L2）。
> 判据：`0.1/0.2/1/2/3/4/5b` 全部通过，`5a(steer)/6(knowledge)` 属能力缺口。

> 这份文档测的不是"能不能跑"，而是**"跑错了会不会骗人"**。
> 每条判据都精确到字段，不允许用"看起来对了"判绿。

测试对象：`@local/hive-bot` 工作流引擎 + 队列 + 审批节点
基线版本：`v1.1-panel-live` 之后的引擎改造（变量传递 + 审批节点）

---

## 0. 前置冒烟（不绿不往下测）

| # | 测试 | 操作 | 判据 | 现状 |
|---|---|---|---|---|
| 0.1 | 变量非空传递 | 两节点：a 产出文本，b 的 prompt 写 `{{a}}` | b 的**实际派发文本**里能看到 a 的内容，不是 `[错误：尚无输出]` | ✅ 已验 · 证据：b 收到「连衣裙」（run-mx5jg80p） |
| 0.2 | 线性按序执行 | a → b → c | 严格按 a、b、c 顺序 settled，无越级 | ✅ 已验 · 证据：a→b→c 依次 settled（run-mx5jg80p） |

**为什么必须先冒烟**：如果 `{{a}}` 传的是空字符串，后面六项全绿也是空转。

---

## 1. 失败不污染整图（故障隔离）

**测的是**：一个节点失败，会不会把无关分支一起拖死。

**步骤**
1. 起一个菱形 DAG：`start → [left, right] → merge`
2. 让 `left` 必定失败（用一个不存在的 Bot 名，或给不支持的参数）
3. 观察其他节点状态

**判据（红/绿）**

| 检查 | 绿 | 红 |
|---|---|---|
| `left` 状态 | `failed`，`error` 有具体原因 | 卡在 `running` |
| `right` 状态 | 不受影响，仍走完 `settled` | 被连带 `failed` |
| `merge` 状态 | 不启动（前置未全绿） | 用残缺输入启动 |
| 整单状态（`on_fail: abort`） | `failed`，且**其余待跑节点标 `canceled` 并注明 `aborted-by: <失败节点id>`** | 只写 `failed`，看不出被谁连坐 |

**现状**：`aborted-by` ✅ 已有（实测 `c [canceled] 原因:aborted-by: approve`）；菱形隔离待测。

**常见假阴性**：只看整单 `failed` 就算绿——那样永远发现不了"连坐"。

---

## 2. 中途死掉的语义保真（AGI 命门）

**测的是**：宿主在节点执行到一半被杀，重启后它会不会**谎报成功**。

**步骤**
1. 起单：`a（快） → b（慢，故意让它跑 60 秒以上） → c`
2. 等 `b` 进入 `running` 且**尚未完成**时，强杀宿主
3. 重启 → 查状态

**判据**

| 检查 | 绿 | 红 |
|---|---|---|
| 整单状态 | `interrupted`（或 `running` 且明确标注未完成） | **`succeeded`** ← 最严重，等于骗人 |
| `b` 状态 | `pending`/`running`/`orphan`，绝不是 `settled` | `settled` |
| `c` 状态 | 未启动 | 已启动（说明用假成功推进了） |
| 队列侧 | 该任务进 `orphan` 池，**`messageId` 与原文可见、可捞回** | 消失 |

**现状**：`orphan` 池 ✅ 有（含原文与 messageId，可 `retry`/`discard`）；`interrupted` 状态 ✅ 有（`RunState.INTERRUPTED`）。

> **第 2 项修复记录（红 → 修 → 绿）**
>
> **初测（12:25）**：🔴 红 —— 谎报完成。
> 死前 `long: running / 队列:delivered`，强杀重启后 `long: settled`、整单 `succeeded`。
>
> **根因 1**：`restore()` 只扫 `queued`/`inflight`，**漏了 `delivered`**。
> 宿主被杀时任务恰恰卡在 `delivered`；残留的任务在重启后收到 Bot 会话恢复发出的 `turn/end`，被标成 settled。
>
> **根因 2**：`settleRun` 只认 `failed`——
> 旧逻辑 `failed.length > 0 ? FAILED : SUCCEEDED` 把 `canceled` 当成"既没失败就等于成功"。
>
> **为什么两层都漏**（比"修了什么"更重要）：
> - 状态枚举按**队列视角**写（queued/inflight），漏了**投递视角**（delivered）；
> - 终态判定用**二元思维**（failed vs 非 failed），没考虑**三元状态**（settled / canceled / failed）。
>
> **修复**：`a1b2…` ① `restore()` 纳入 `delivered`；② `settleRun` 改为 `failed || canceled → 整单 failed`，错误写 `canceled-nodes: …`。
>
> **硬约束（写入契约）**：**`canceled` 是"没干活"，不是"干完了"。只有全部 `settled` 才算成功。**
>
> **复测（12:33）**：✅ 绿
> - 整单 `interrupted`（不是 succeeded）
> - `long` → `canceled`、`原因:interrupted`（不是 settled）
> - orphan 池保留原文：`wf-run-mx5mpf4e-v0jo-long-1` → `text="请写一篇 5000 字的女装直播话术…"`，可 `retry` 重投

**为什么这是命门**：一个会说"我做完了"其实没做的系统，比一个会报错的系统危险十倍。

---

## 3. 节点不许被合并吃掉（noMerge）

**测的是**：消息合并逻辑会不会穿透到工作流节点。

**背景**：队列对同 Bot 的连续消息有合并策略（`mergedFrom`）。**工作流节点被合并 = 少跑一个环节，且状态显示成功。**

**步骤**
1. 同一 Bot 连续派两个工作流节点（或一个工作流节点 + 一条群消息），间隔小于合并阈值
2. 观察两个 task 是否各自独立执行

**判据**

| 检查 | 绿 | 红 |
|---|---|---|
| 两个节点的 task | 各自 `settled`，各有独立 `messageId` | 出现 `merged` 或 `mergedFrom` |
| 节点产出 | 两个节点各自有 `output` | 后一个 `output` 为空 |

**现状**：节点派发已带 `noMerge: true`（代码里有），**未实测**。

**常见假阴性**：只看节点 `settled` 就算绿——被合并的节点也会 settled。

---

## 4. 在途消息不静默消失（Bot 销毁 → orphan）

**测的是**：Bot 被删掉时，它手上没干完的活去哪了。

**步骤**
1. 给 Bot A 派一个长任务，进入 `delivered`/`running`
2. 执行 `hive_bot_remove` 删掉 A
3. 查队列与 orphan 池

**判据**

| 检查 | 绿 | 红 |
|---|---|---|
| 该任务 | 进 `orphan` 池，`messageId` 与**原文可读** | 直接从队列消失 |
| 可操作性 | 能被 `hive_queue_retry` 重投或 `hive_queue_discard` 显式丢弃 | 只能干瞪眼 |

**现状**：orphan 池与两个操作工具 ✅ 已有。

> **第 4 项修复记录（红 → 修 → 绿）**
>
> - **初测**：🔴 红 —— 删 Bot 后任务仍留在 `state.queue`，`state=queued`，指向已不存在的 Bot；工作流节点永久停在 `running`。
> - **根因（两层）**：① `remove()` 没有把在途任务转进 orphan 池；② 加了转移逻辑后仍残留——任务对象同时存在于**内存桶**与 **`state.queue` 数组**，只删内存桶等于没删。
> - **修复 commit**：`a55ef60`（转移任务）、`683c1a0`（同时从数组摘除）
> - **复测**：✅ 绿 —— `task-mx5l4gv3-gcyi` → `state=orphan`、`error=bot-removed`，原文完整保留；重启后旧幽灵亦被 `restore()` 捞回 orphan 池
> - **修复耗时**：约 40 分钟（含两次重启与一次误判）

---

## 5. 回合内插话与拒批（人机交互不破坏回合语义）

**测的是**：主公在 Bot 干活时插话、或守卫拒批，会不会把回合状态搞乱。

**步骤**
1. Bot 正在跑一个长回合
2. 往它的队列再投一条消息（模拟插话）
3. 再触发守卫拒批（连续工具失败）

**判据**

| 检查 | 绿 | 红 |
|---|---|---|
| 插话消息 | 排队等当前回合结束，**不并发打断** | 两个回合交错，回复串话 |
| 回合状态 | 仍是 `queued → delivered → settled` 单线 | 出现两个 `delivered` |
| 拒批 | `pre-step` 拒绝后回合**干净结束**，未完成的任务留队列 | 回合卡死或消息丢失 |

**现状**：单飞 + `pre-step` 拒批 ✅ 已实现并有单测；**真实长回合下的插话未验**。

---

## 6. 产出可沉淀（规则落盘 + source_run 可反查）· AGI 命门

**测的是**：一次运行结束，能不能留下一条**可追溯、可复用**的规则。

**步骤**
1. 跑完一单（含审批）
2. 让"资产进化"环节产出规则草案
3. 按 `source_run` 反查

**判据**

| 检查 | 绿 | 红 |
|---|---|---|
| 规则落盘 | 有文件，字段齐全（`id/scene/hook_pattern/source_run/confidence`） | 只在对话里，没落盘 |
| 反查 | 用 `source_run` 能找到那次 run | 找不到（孤儿规则） |
| **二级反查** | 能定位到**具体哪个节点**产出了这条规则 | 只能到 run，不知道谁干的 |
| 状态机 | 初始 `confidence: draft` | 直接 `validated` |

### 6.1 规则 Schema（契约先行，实现后补）

```yaml
rule:
  id: rule-<runId>-<seq>          # 由产生它的 run 派生，天生可反查
  industry: 女装                   # 检索维度①
  scene: "夏季上新"                 # 检索维度②
  owner: 卖点炼金师                 # 谁负责这条规则（唯一归属字段）
  hook_pattern: "痛点反问 + 数字对比"
  provenance:
    source_run: run-mx5…          # 血缘：能反查回那次运行
    source_node: alchemy          # 二级反查：能定位到具体节点
    derived_from: []              # 从哪条规则演化而来（可为空）
  confidence: draft               # draft → validated → deprecated
  result: null                    # v2 接真实数据后回填
  createdAt: 1796183000000
```

**三条硬约束**
1. `id` 由 `runId + seq` 派生 —— 保证「有规则必有来源」，不给出无主规则。
   **`seq` = 该 run 内已产出的 rule 数 + 1**，不随节点重跑重置；否则重跑会产出两条 `rule-<runId>-1`。
2. `confidence` 初始只能是 `draft`，**v1 不允许自动升 validated**（升级必须经主公审批）。
3. `provenance.source_node` 必填 —— 这是「二级反查」的落点，缺了就只能查到 run、查不到谁干的。

> **通用原则（以后所有"约束该放哪"的判断标准）**
> 接口参数会被绕过，schema 约束不会。**约束放在最靠近数据的地方，越底层越可靠。**

### 6.2 写入接口：knowledge_sink

```js
knowledge_sink({
  runId,
  nodeId,                 // 产出规则的节点
  rules: [ … ],           // 要沉淀的规则（只能 draft）
  mode: 'draft_only',     // v1 唯一允许值
})
// 返回：{ created: [ruleId...], skipped: [{ reason }] }
```

**为什么必须走接口而不是直接写文件**：写入与反查必须是同一个入口，否则写进去的 rule 和反查出来的 run 可能对不上——那正是第 6 项要防的。

**去重**：去重键是**三元组 `(industry, scene, hook_pattern)`**，不是二元组。

> 为什么必须是三元组：美妆的「新品上架 + 痛点反问」与餐饮的同一组合，**是两条不同的规则**。
> 只按 `(scene, hook_pattern)` 去重，会在第二行业适配时把新规则误判成重复直接丢掉。
> 重复时返回 `skipped: duplicate`，**不静默覆盖**。

### 6.3 反查接口：knowledge_trace

```js
knowledge_trace({ ruleId })
// 返回：
// {
//   rule: { … },
//   run: { runId, state, nodes: [...] },   // 能回看那次运行
//   sourceNode: 'alchemy',                  // 能定位到具体节点
//   producedAt: 1796183000000
// }
```

**验收用法**：拿一条 rule → `knowledge_trace` → 若 `run` 为空或 `sourceNode` 为空，判红。

**空返回必须分三种**（不能混成一个"空"）：

| 返回值 | 含义 | 判定 |
|---|---|---|
| `{ ok: false, error: 'not_found' }` | 没有这条规则 | 不算红（可能压根没沉淀） |
| `{ ok: false, error: 'empty_provenance' }` | 规则存在但**血缘断了** | **判红**（沉淀了却反查不到，状态链断裂） |
| `{ ok: true, rule, run, sourceNode }` | 正常 | 绿 |

### 6.4 两条实现约束（防返工）

1. **`seq` 从持久化读，不从内存读** —— 取该 run 在磁盘上已产出的 rule 数 + 1。
   内存计数器在重启后归零，会重复产出 `rule-<runId>-1`（与第 2 项同源：**状态一律从持久化读**）。
2. **`source_node` 填"最终产出这条 rule 的节点"**；输入来源节点记在 `derived_from`。
   多节点合成时（如 alchemy 用了 radar + sniper 的输入），`source_node = alchemy`，
   `derived_from = [radar, sniper]` —— 否则"必填"会逼着实现随便填一个，血缘就假了。

---

**现状**：🔴 **能力不存在**。`knowledge` 表只在包里定义，代码未实现；`source_run` / `source_node` 无字段。

**这条没绿之前，不要接任何"自我进化"功能**——沉淀是空转，进化就是幻觉。

---

## 7. sendMessageToMaster 契约（待实现）

审批挂起时必须主动通知，否则主公永远不知道有单子在等他。

```js
sendMessageToMaster({
  runId,                        // 必填，并发审批靠它区分
  nodeId,                       // 必填
  nodeTitle,                    // 人看的名字
  reason,                       // approval-required | gate-blocked | conflict | timeout
  upstreamCost: { tokens, calls, ms },      // 已花
  downstreamPlan: [ { id, bot, estTokens } ], // 批了之后还要花多少
  options: [ { key: 'pass', label: '批准' }, { key: 'reject', label: '驳回' } ],
  contextRef: `${runId}:${nodeId}`,          // 只传引用，不传全文
})
```

**硬规则**：群消息里**只放摘要 + 按钮语义**，全文不进群。
`contextRef` 必须是**可反查的 ID**（`runId:nodeId`），后端按 ID 去 store 捞全文。

**现状**：🔴 未实现。目前审批挂起后无任何通知，只能主动查 `hive_workflow_status`。

---

## 8. 验收结论表

| # | 项目 | 状态 | 判红则阻塞 | 跑的人 | 时间 | 备注 |
|---|---|---|---|---|---|---|
| 0.1 | 变量非空传递 | ✅ 绿 | 全部 | — | 12-02 11:00 | b 收到「连衣裙」 |
| 0.2 | 线性按序执行 | ✅ 绿 | 全部 | — | 12-02 11:00 | a→b→c 顺序 settled |
| 1 | 失败不污染整图 | ✅ 绿 | 所有并行/分支工作流 | — | 12-02 11:2x | `bad failed:unreachable`；`tail canceled aborted-by: bad`；`side settled` 不受影响（run-mx5k2op5） |
| 2 | 重启语义保真 | ✅ 绿（红→修→绿） | ~~6、7、所有建 Bot~~ 已解除 | — | 12-02 12:33 | **命门**。初测谎报 succeeded；修 restore 漏 delivered + settleRun 认 canceled 为成功；复测 `interrupted`，节点 `canceled`，orphan 保留原文 |
| 3 | 不被合并吃掉 | ✅ 绿 | 任何依赖节点终态的审批流 | — | 12-02 11:16 | 同一 Bot 两个并行节点 `left-1`/`right-1` 均 `merged=False`，独立 settled（run-mx5jw13u） |
| 4 | 在途不静默消失 | ✅ 绿（修后复测） | 长任务可靠性 | — | 12-02 11:47 | **先判红**：删 Bot 后任务留在 queue 指向已删除 Bot（幽灵任务）。修复：`orphanBot` 同时从内存桶与 `state.queue` 摘除。复测 `task-mx5l4gv3-gcyi` → `state=orphan error=bot-removed`，原文完整保留 |
| 5a | steer 插话 | ⚪ **L3 待办** | 不阻塞 L2（能力不存在，非缺陷） | — | 12-02 | 全仓无 `steer` 调用，只有排队等下一回合 |
| 5b | 拒批无幽灵 | ✅ 绿（修后复测） | 人机交互链路 | — | 12-02 11:57 | 初测：下游 `pending` 未取消（与失败路径不一致）→ 修复 `b0c…`；复测 `post [canceled] aborted-by: gate`，队列无占位 |
| 6 | 产出可沉淀 | ✅ **绿** | 不阻塞 L2 | — | 12-02 13:57 | 契约 + 实现 + 六项验证全过：写入 / 反查 / 同行业去重 / 跨行业不误杀 / `empty_provenance` 红样本 / **并发原子性**（同规则并发 → 一条写入一条 duplicate；不同规则并发 → ID 4、5 不冲突） |
| 7 | 审批通知契约 | 🔴 缺能力 | 主公无法及时审批 | | | |

## 9. 测试坑位（跑之前先读）

1. **模型兜底会吞掉配置错误**：故意写错的 provider/model 不会让 Bot 失败，宿主会静默降级到可用模型。
   → 想造真实失败，**必须注入真实故障**（Bot 下线等 60 秒 unreachable / 删掉 Bot / 长任务超时），不能靠改配置猜。
2. **只看节点 `settled` 会假绿**：被合并的节点也会 settled，必须查 `mergedFrom`。
3. **只看整单 `failed` 会假绿**：要确认下游每个节点都带 `aborted-by`，而不是只有根节点有原因。
4. **orphan 记录存在 ≠ 可捞回**：必须确认原文非空（只有 ID 没有内容等于丢了）。

---

## 10. 顺序铁律

```
2 和 6 没绿之前，不接 sendMessageToMaster，不建任何新 Bot。
```

理由：第 2 项挂 = 状态机不可信；第 6 项挂 = 沉淀是空转。
这两项不牢，上面盖什么都会塌。

> **红线原文**
>
> AGI 系统里最致命的 bug 不是「失败」，是「以为自己成功了」——
> 它会让后续所有依赖它的节点、所有沉淀、所有决策，全盘建立在谎言上。

---

## 测试心法：从状态测，不从现象测

> **谎报体现在状态里，不体现在进程里。杀进程只是产生那个状态的手段，断言状态不需要重演杀进程。**

**推论**

- 验「重启不谎报」，不必杀进程 → 断言「succeeded 的运行不含 failed/canceled 节点」即可
- 验「失败隔离」，不必重演故障 → 断言「下游节点 canceled 且带 aborted-by」即可
- 任何「现象类」测试（杀、断网、删 Bot），**先问一句：这个现象留下的状态是什么？** 能断言状态，就不用重演现象

**这条的由来**：「重启不谎报」曾被判为「不可自动化」（要 kill 宿主，CI 里杀不了自己），
躺在手工清单里。拆开后发现——**手段不可自动化，证据可以**。于是它变成了 `tools/assert-run.mjs` 的第 1 条不变量。

**对应实现**：`tools/assert-run.mjs`（扫描最近 20 次运行）、`tools/run-all-tests.mjs`（门禁入口，`npm test`）
