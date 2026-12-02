# Hive 方案 v1（对标 DS Bot 底座能力）

日期：2026-12-01　当前版本：`19c5d08`（orchestration 已跑通 9/10 项验收）

> 一句话定位：**做 DS Bot 那套底座能力，但用我们自己的实现、自己的数据格式、自己的许可。**
> 行为对齐，代码原创；不复制、不兼容其私有格式、不复制其前端资产。

---

## 一、目标基线（对标清单 8 项）

| # | 能力 | 我们的现状 | 差距 |
|---|---|---|---|
| 1 | Agent 角色管理（新建/编辑/导入导出/分组） | 只有新建、删除、列出、上下线 | **缺编辑 / 导入导出 / 分组** |
| 2 | 工作流编排（YAML 依赖图） | **代码已实现**（`src/host/workflow.js` + 6 个 `hive_workflow_*` 工具，见 `docs/WORKFLOW.md`） | 待安装 + 端到端验收 |
| 3 | 三级优先级调度 | 有（`foreground/interactive/background` + 老化 15s/档） | — |
| 4 | 配额防饿死 | 有（每 2 次出队服务一次非前台） | — |
| 5 | 死锁检测（等待环） | 有（BFS，命中 `DEADLOCK` 不建边） | — |
| 6 | 重试 + 死信 | 有（指数退避 1→2→4s，封顶 30s；4 次锁 `discarded`） | 缺**显式**「可重试/不可重试」分类 |
| 7 | 全链路状态追踪 | 有（`queued/inflight/delivered/settled/failed/stalled/discarded/orphan`） | 口径差异：清单的 `running`=`inflight`，`deadlock` 是错误码不是状态 |
| 8 | 知识沉淀支线 | 无 | **完全空白** |

**已拿到的实测**（`docs/BENCHMARK.md` E 段）：优先级、配额、死锁、重试、超时两档（`unreachable` 60s / `stalled` 600s）、重启 orphan 均可复现。

---

## 二、口径先统一（避免返工）

| 清单写法 | 我们的实现 | 处理 |
|---|---|---|
| `running` | `inflight` | **RPC 层映射**：对外 `running`，内部 `inflight`。不改内核 |
| `deadlock` | 错误码 `DEADLOCK` | 保持错误码；UI 上把「因死锁被拒」标红，不作为任务状态 |
| `stalled` / `discarded` | 同名 | 一致 |
| `settled` / `queued` | 同名 | 一致 |

> 原则：**改映射不改内核**。内核已通过 9/10 项验收，动它是负收益。

---

## 三、分期方案

### 阶段 0：收尾（0.5 天）

| 事项 | 交付物 |
|---|---|
| 安装已提交的两批优化（老化 15s、同档合并、retries 落盘、等待类型校验） | 已写入 profile，待重测 |
| 重测 ⑨（老化 15s → 预期 15–30 秒） | `BENCHMARK.md` E 段补数 |
| 回归 ⑥⑩ | 同上 |
| 把 ⑤ `stalled` 从 ⏳ 改 ✅ | 同上 |

**闸门**：十项全绿 + 文档更新完 → 打 tag `v0.1.1-orchestration`。

### 阶段 1：角色管理补全（2–3 天）—— 先做，因为它同时解决 #1 和 v0.2 的资产包

| 交付 | 说明 |
|---|---|
| `hive_bot_update` | 改名字 / 改人格指令 / 改模型路由；改完**重建或热更** Agent 的人格段落（需确认 `systemPrompt.section` 可否原地替换） |
| `hive_bot_group_create` / `list`：分组 | 轻量标签，落在 `bots.json` 的 `groups` 字段 |
| `teams.export` / `teams.import` | 自有 `.hive-team.json` v0 schema（已在 `docs/RPC.md` 定好），**导入必须校验、不含密钥** |
| 幂等 | 导入带 `idempotencyKey`，重复导入不重复建 Bot |

**验收**：建 3 个 Bot + 1 个分组 → 导出 → 删光 → 导入 → 完全复原（含分组与模型路由）。

### 阶段 2：显式错误分类 + 死信可见（1 天）

| 交付 | 说明 |
|---|---|
| `ErrorKind` 分类表 | `retryable`（unreachable/stalled/timeout）/ `fatal`（invalid-arg/forbidden/not-found） |
| 死信视图 | `queue.discarded` 列表 + 原因（`retries-exhausted` / `stalled` / `manual`） |
| 重试策略可配 | `maxAttempts`、退避基数进 Config |

**验收**：构造一个参数错误 → 直接 `discarded`（不进重试）；构造离线 → 走满 4 次 → `discarded(retries-exhausted)`；两者在死信列表里都能查到原因。

### 阶段 3：工作流编排（5–7 天）—— 最大的空白

> **状态（2026-12-01）：代码已写完，自测 39 项断言全过，等安装与端到端验收。**
> 契约与限制见 `docs/WORKFLOW.md`；纯函数自测 `node tools/workflow-selftest.mjs`。

| 交付 | 说明 |
|---|---|
| `.hive-workflow.yml` v0 | `nodes`（bot + 指令 + 优先级）、`edges`（`after` 依赖）、`on_fail` |
| 依赖调度 | 节点就绪条件 = 所有前置 `settled`；`failed`/`discarded` 触发 `on_fail`（中止 / 跳过 / 重试） |
| 图校验 | 建图时查环（复用 `WaitGraph.reaches` 的 BFS），并查孤立节点 |
| 运行态 | `hive_workflow_run` 返回运行 id，`hive_workflow_status` 返回每个节点状态 |

**验收**：A→B、A→C、B+C→D 四条边的 DAG，跑通；故意造 A↔B 环，建图时就拒绝；某节点 `failed` 时按 `on_fail` 正确中止。

### 阶段 4：客户端面板（7–10 天）

| 交付 | 说明 |
|---|---|
| Client 插件（DSH Slots） | Bot 列表 + 队列指示灯 + 群聊窗口 + 死信面板 + 工作流运行视图 |
| 数据来源 | 只走 `docs/RPC.md` 定义的方法，不直连内核 |

**验收**：面板里能建 Bot、发消息、看到 `pending/inflight` 实时变化、能重试/丢弃死信。

### 阶段 5：知识沉淀（与上面并行，3–5 天）

| 交付 | 说明 |
|---|---|
| 会话摘要落库 | 每个 Bot 的回合结束后，把「结论 + 引用」写入 `knowledge/` |
| 检索 | 群聊/工作流开始前按关键词召回相关条目，注入上下文 |
| 人工确认 | 默认只归档不注入；注入需 `hive_knowledge_approve` |

**验收**：跑完一个工作流后，能在 `knowledge/` 看到摘要；新建群聊时能召回并注入（需人工批准）。

---

## 四、鱼鱼市场参考（待并入）

用户将提供「鱼鱼市场」文档，预设并入点：

| 可能的形状 | 并入哪一层 |
|---|---|
| 团队/角色模板市场 | 阶段 1 的 `.hive-team.json` 直接作为模板格式 |
| 工作流模板市场 | 阶段 3 的 `.hive-workflow.yml` 作为模板格式 |
| 技能/插件市场 | 独立于本方案的 v0.5，需要插件 SDK（当前明确不做） |

**待确认**：它是否包含**计费/分成/审核**这类"市场运营"功能——如果是，那属于另一个产品面，本轮不做。

---

## 五、原创与所有权边界（不可退让）

1. **零复制**：不搬 DS Bot 任何源码；参考只到「它提供了这个能力」这一层。
2. **自有格式**：`.hive-team.json` / `.hive-workflow.yml` 都是我们自己的 schema，不声称兼容任何第三方格式。
3. **零私有依赖**：运行时只依赖 `@deepseek-ai/*`（DSH 自带）+ Node 标准库。
4. **许可**：Apache-2.0，著作权归本项目作者；`NOTICE` 持续声明。
5. **仓库**：`github.com/a359495011/hive-bot`，公开。

---

## 六、风险与不做的事

| 风险/边界 | 处理 |
|---|---|
| **回合内抢占做不到** | DSH 一次回合 = 一次模型调用，无法中途切走再恢复。只做「出队优先」与「整回合取消（`agent.cancel`，代价大）」 |
| 线程池隔离不适用 | 每个 Bot 一个 Agent、单飞是产品语义 |
| DSH 仍是 rc 版本 | 锁版本；API 变动只改 Adapter 层 |
| 客户端成本高 | 用 DSH Slots，不自建前端 |
| 明确不做 | 8 个 IM 平台一次上、OpenAI 兼容 API、MCP server、内置浏览器/电脑控制、第三方插件 SDK、SQLite（量到了再说） |

---

## 七、建议的开工顺序

```
阶段 0（收尾，今天）
   ↓
阶段 1（角色管理 + 导入导出）  ← 同时吃掉 v0.2 的资产包
   ↓
阶段 3（工作流 YAML）          ← 最大的能力空白
   ↓
阶段 2（错误分类/死信可见）    ← 可以插在 1 和 3 之间，1 天
   ↓
阶段 4（面板） / 阶段 5（知识沉淀，可并行）
```

理由：阶段 1 最小且立刻能验收；阶段 3 是「对标清单里我们最缺的一块」，也是最能形成差异的编排能力；面板放后面，因为它只消费 RPC。
