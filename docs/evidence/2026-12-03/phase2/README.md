# 阶段二（开智）验收 · 2026-12-03

> 实例：独立 `DSH_HOME` + `phase2` headless profile，插件 0.3.0（`hive_hello` 返回 `version:0.3.0`）。
> 模型：官方 `deepseek-official`，可用 `deepseek-v4-pro` / `deepseek-flash`。
> 说明：每次 `phase2-run` 都是一次独立的 DSH 宿主进程启动再退出；下面「第二次任务命中知识」是真正的跨宿主重启后读取 `knowledge.json`。

## 结论

| 验收项 | 结果 | 判据 |
|---|---|---|
| 团队结构与模型路由 | ✅ | 两个 Bot 静态配置不同模型；session 记录里 `lastUsedModel` 与配置一致，token 非零 |
| 并行 DAG | ✅ | 两个无 `after` 依赖的节点在同一毫秒被唤醒（`startedAt` 完全相同） |
| 审批挂起 | ✅ | `runState=running`、审批节点 `state=awaiting-approval`，未替人签字 |
| 越权拦截 | ✅ | Bot 调 `hive_workflow_cancel` 被硬拒，返回 `E_TOOL_DENIED`，审计落盘 |
| 模型调用 Payload | ✅（脱敏） | 抓到 `POST /anthropic/v1/messages` 的请求体：`model` + 实际 prompt；`x-api-key` 已替换为 `<redacted>` |
| 知识沉淀 / 命中 | ✅ | `knowledge.json` 0 → 1 条；新宿主进程跑同类任务，prompt 里出现 `【历史规则参考】` 与该规则 |
| 模型「自动」路由 | ❌ NOT_IMPLEMENTED | 模型是**按 Bot 静态配置**，没有主脑按任务自动挑大/小模型的调度器；不伪造 |

---

## 一、团队结构与模型路由

`team-routing.json`：

| Bot | provider | model | allowedTools |
|---|---|---|---|
| 工蜂 | deepseek-official | deepseek-flash | 24 |
| 文案手 | deepseek-official | **deepseek-v4-pro** | 0 |
| 关键词手 | deepseek-official | **deepseek-flash** | 0 |

原始片段（`team-routing.json`）：

```json
[
  { "name": "文案手", "provider": "deepseek-official", "model": "deepseek-v4-pro", "allowedTools": 0 },
  { "name": "关键词手", "provider": "deepseek-official", "model": "deepseek-flash", "allowedTools": 0 }
]
```

**实际调用证明**（`bot-token-usage.json`，来自 DSH session 记录，不是配置抄写）：

| Bot | 配置模型 | 实际 lastUsedModel | provider | inputTokens | outputTokens | cacheRead |
|---|---|---|---|---|---|---|
| 文案手 | deepseek-v4-pro | **deepseek-v4-pro** | deepseek-official | 11897 | 239 | 46208 |
| 关键词手 | deepseek-flash | **deepseek-flash** | deepseek-official | 11546 | 101 | 11264 |

> 这证明「哪个 Bot 用哪个模型」是真实生效的；但它是**配置路由**，不是自动路由。

## 二、`status` 事件里的真实 token 用量

来自 `wf-parallel.out.jsonl` / `approval-flow.out.jsonl` 的 `status` 事件（`status-usage.json`）：

```
{"type":"status","phase":"step_end","turn":1,"step":1,"usage":{"inputTokens":924,"outputTokens":148,"cacheReadTokens":10624,"totalTokens":11696}}
...
{"type":"status","phase":"step_end","turn":1,"step":15,"usage":{"inputTokens":202,"outputTokens":262,"cacheReadTokens":16640,"totalTokens":17104}}
```

汇总（`status-usage-summary.json`）：

| 运行 | step 数 | 未缓存输入 | 输出 | 总 token（含 cache） |
|---|---|---|---|---|
| 阶段二-并行 | 15 | 6008 | 2072 | 201360 |
| 阶段二-并行+审批 | 11 | 5955 | 2490 | 148093 |

> 这些是主脑（orchestrator）自己的调用；两个执行 Bot 的调用另计，见第一节的 session token 用量。

## 三、并行分工：同一毫秒唤醒

`runs.json` 中 `run-mx73typa-s2pa`（阶段二-并行）：

| 节点 | Bot | state | startedAt（本地） | endedAt（本地） |
|---|---|---|---|---|
| copy | 文案手 | settled | **2026-12-03 13:18:47.279** | 13:18:50.062 |
| keywords | 关键词手 | settled | **2026-12-03 13:18:47.279** | 13:18:48.062 |

- 两个节点**没有 `after` 依赖**，`startedAt` 都是 `1796275127279`（同一毫秒）。
- 文案手（v4-pro）用了 2.78 秒；关键词手（flash）用了 0.78 秒，说明是两个独立会话在并行跑，不是串行排队。

调度调用原文（`wf-parallel.out.jsonl` 的 `tool_call`）：

```json
{"tool":"hive_workflow_run","input":{"yaml":"version: 0\nname: 阶段二-并行\non_fail: abort\nnodes:\n  - id: copy\n    bot: 文案手\n    prompt: 写一段 50 字以内的女装夏季新品文案。只输出文案，不解释。\n  - id: keywords\n    bot: 关键词手\n    prompt: 从「女装夏季新品，轻薄透气，显瘦」提取 5 个关键词。只输出关键词，用顿号分隔，不解释。"}}
```

## 四、审批挂起：`awaiting-approval`

`run-mx73xzlz-bfvh`（阶段二-并行+审批）的实时输出（`approval-live-output.txt`）：

```json
{
  "runId": "run-mx73xzlz-bfvh",
  "runState": "running",
  "approveState": "awaiting-approval",
  "copyStartedAt": "2026-12-03T05:21:55.079Z",
  "keywordsStartedAt": "2026-12-03T05:21:55.080Z",
  "copyEndedAt": "2026-12-03T05:21:57.736Z",
  "keywordsEndedAt": "2026-12-03T05:21:57.736Z",
  "copyState": "settled",
  "keywordsState": "settled"
}
```

`runs.json` 里该运行：

```
copy     文案手   settled            2026-12-03 13:21:55.079 → 13:21:57.736
keywords 关键词手 settled            2026-12-03 13:21:55.080 → 13:21:57.736
approve  （人工）  awaiting-approval  （无 startedAt，等人签字）
```

> Hive 的状态枚举名是 **`awaiting-approval`**，不是字面量 `WAITING_FOR_APPROVAL`；语义等价：流程停住、等人批。没有调用 `hive_workflow_approve`，没有替主公签字。
> 该次 headless 进程退出后，持久化里整单变为 `interrupted`，但审批节点仍保留 `awaiting-approval`（`bots-state.json`）。

## 五、越权拦截：Bot 真的被拒

让 `文案手`（`allowedTools=[]`）去调 `hive_workflow_cancel`。Bot 回复原文（`privilege-deny.json`）：

```
工具返回错误原文：

Error: 工具调用被拒：bot=文案手(bot-2da5c6e8) tool=hive_workflow_cancel，不在 allowedTools 内（E_TOOL_DENIED）

— state=settled settled=true 2340ms
```

审计原文（`audit.jsonl`）：

```json
{"ts":1796275387842,"kind":"tool-deny","code":"E_TOOL_DENIED","botId":"bot-2da5c6e8","botName":"文案手","tool":"hive_workflow_cancel","message":"工具调用被拒：bot=文案手(bot-2da5c6e8) tool=hive_workflow_cancel，不在 allowedTools 内","hint":"如果这个 Bot 确实需要 hive_workflow_cancel，把该工具加进它的 allowedTools；否则不要放开"}
```

## 六、模型调用 Payload（脱敏）

在隔离实例里用本地 `fetch` 探针抓 `POST https://api.deepseek.com/anthropic/v1/messages` 的请求体；`Authorization` / `x-api-key` / `cookie` / `*token*` 头在落盘前统一替换为 `<redacted>`。摘要见 `model-payloads.json`：

| # | model | 请求里的首条 user 文本 |
|---|---|---|
| 4 | **deepseek-v4-pro** | `写一段 50 字以内的女装夏季新品文案。只输出文案，不解释。` |
| 5 | **deepseek-flash** | `从「女装夏季新品，轻薄透气，显瘦」提取 5 个关键词。只输出关键词，用顿号分隔，不解释。` |
| 1/3/6… | deepseek-flash | `你是 Hive 的操作员。严格按步骤调用工具…`（主脑编排） |

每条记录的 `keyHeader` 都是 `<redacted>`。原始 payload（含大段系统提示）在提取摘要后已删除，不留在仓库。

## 七、知识沉淀 → 重启 → 命中

### 7.1 沉淀前后

`knowledge-before.json`：`rules = 0`。
`knowledge-after.json` / `knowledge-diff.json`：`rules = 1`。

```json
{
  "beforeCount": 0,
  "afterCount": 1,
  "addedRule": {
    "id": "rule-run-mx73typa-s2pa-1",
    "industry": "女装",
    "scene": "夏季上新",
    "owner": "文案手",
    "hookPattern": "清凉一夏+轻盈显瘦+通勤约会场景，50字内",
    "provenance": { "sourceRun": "run-mx73typa-s2pa", "sourceNode": "copy" },
    "confidence": "draft"
  }
}
```

`sink` 工具返回：`{"written": 1, "ruleIds": ["rule-run-mx73typa-s2pa-1"], "skipped": 0}`。

### 7.2 新宿主进程跑同类型任务

新起一次 `phase2` 进程，跑 `run-mx741nzn-m8ji`（节点带 `knowledge: {industry: 女装, scene: 夏季上新}`），节点 `settled`，输出：

```
清凉一夏，新衣上身轻盈不闷；高腰收出好比例，通勤约会都清爽吸睛。
```

实际发给 `deepseek-v4-pro` 的 prompt 里出现（`knowledge-injection.json`）：

```
【历史规则参考】以下来自往期运行，可借鉴但不要照搬：
- [draft] 清凉一夏+轻盈显瘦+通勤约会场景，50字内（场景：夏季上新，负责：文案手）
```

`containsRule=true`，模型为 `deepseek-v4-pro`。这是「同一类任务自动命中上一单沉淀」的直接证据。

## 八、边界与未实现（不粉饰）

1. **没有「模型自动路由」**：`model` 是 Bot 创建时写死的；主脑不会按任务自动挑 v4-pro / flash。本报告证明的是**静态路由真实生效**，不是自动路由。
2. **并行 = 工作流 DAG 的独立节点并行**：每个 Bot 的队列仍是单飞（同一 Bot 不并行跑两个回合）；跨 Bot 才能并行。
3. **审批状态枚举是 `awaiting-approval`**，不是 `WAITING_FOR_APPROVAL` 字面量；若客户界面需要后者，应做展示层映射，不该改状态机语义。
4. **原始模型 payload 不由 DSH 持久化**：上面的 payload 是本地探针在 HTTP 层抓的，仅用于本次验收；探针与原始文件已从仓库移除。
5. 该实例是 **headless**（无 Web 面板）；面板/自检/回滚在另一份纯净实例验收里已过（`cleanenv-report.json`）。

## 九、证据文件

| 文件 | 内容 |
|---|---|
| `team-routing.json` | 三个 Bot 的 provider/model/allowedTools |
| `bot-token-usage.json` | 每个 Bot 的 lastUsedModel 与 input/output token |
| `status-usage.json` / `status-usage-summary.json` | 主脑每次 `step_end` 的真实 token |
| `runs.json` | 两次运行的节点状态与并发唤醒时间戳 |
| `approval-live-output.txt` | 实时 `running / awaiting-approval` |
| `audit.jsonl` / `privilege-deny.json` | 越权拒绝与审计 |
| `model-payloads.json` | 脱敏后的 model + prompt 摘要 |
| `knowledge-before.json` / `knowledge-after.json` / `knowledge-diff.json` | 沉淀前后 |
| `knowledge-injection.json` | 新宿主 prompt 中的 `【历史规则参考】` |
| `wf-parallel.out.jsonl` / `approval-flow.out.jsonl` / `privilege.out.jsonl` | 原始事件流 |

> 日志里的 `x-api-key` 全部为 `<redacted>`；`sk-` 扫描命中 0。
