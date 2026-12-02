# Hive 架构与契约 v0

> 目的：把「官方 API 会变」这个风险关进一层适配器里，同时把地基验收标准从「能投递一次」升级为「最小双 Bot 群聊闭环可重复通过」。
> 依据：`dsh-agent 0.2.2-rc.5` / `dsh-agent-loop` 的源码（本机安装包实测，非记忆）。

---

## 一、事实基线：DSH 到底给了什么

| 能力 | 官方机制 | 结论 |
|---|---|---|
| 回合边界投递 | `Agent.followup(msg)` → inbox `next-turn` + 唤醒 | ✅ 现成 |
| **回合中途插话** | `Agent.steer(msg)` → inbox `next-step` + 唤醒 | ✅ **现成，不是做不到** |
| 静默注入上下文 | `Agent.inject(msg)` → `next-step`，**不唤醒** | ✅ 现成 |
| 回合边界拦截/改写 | `agent/pre-step` 是 **waterfall 事件**，可返回 `{kind:'reject'}` 或 `{kind:'enter', messages}` | ✅ 官方钩子，不是自造 |
| 失败重试钩子 | `agent/request-error` → 返回 `{kind:'retry'}` | ✅ 官方 |
| 错误回调 | `agent/error` 事件（turn/step/error） | ✅ 官方 |
| 生命周期事件 | `agent/created` / `agent/disposed` / `agent/status` / `agent/inbox/inserted` / `agent/inbox/claimed` | ✅ 官方 |
| 取消 | `Agent.cancel(cause, {keepInbox})` | ✅ 官方 |
| 隔离拆解 | `AgentHandle.dispose()` | ✅ 官方 |
| Token 用量 | `request/header` 会话事件 + `dsh-session-stats` / telemetry 行 | ✅ 可从事件取，无需自造 |
| 群消息/房间/@路由/幂等/限流 | — | ❌ **全部要自建** |

**所以评审里第 7、8 条的前提是错的**：不需要「赌」pre-step 能不能拦截，它本来就是官方 waterfall；「中途插话」也不是远期探索项，`steer()` 今天就可用（插到下一个 step 边界，不是打断当前模型请求）。

---

## 二、四层结构

```
业务层（群聊路由、任务交接、记忆、审计）
   ↑ 只依赖下面四个接口
Adapter 层（唯一接触 @deepseek-ai/* 的地方）
   ├─ DshAgentAdapter   create / resume / dispose / followup / steer / inject / cancel / whenIdle
   ├─ HookAdapter       agent/pre-step、agent/error、agent/request-error、lifecycle 事件的注册与解析
   ├─ RpcAdapter        对外 RPC 契约（UI 只调这一层）
   └─ SlotAdapter       React Slots 注册（v0.2）
Domain 层（纯数据 + 纯函数，不 import 任何 @deepseek-ai/*）
Storage 层（v0.1 内存 + JSON；v0.3 换 sqlite，接口不变）
```

**硬规矩**：`src/domain/**` 与 `src/storage/**` 里出现 `@deepseek-ai/` 即为 architectural violation，加一条 lint 规则挡住。

---

## 三、Adapter 接口草案

```ts
/** 唯一允许调用 ctx.agents 的地方。 */
export interface DshAgentAdapter {
  create(input: {
    sessionId: SessionId
    cwd: string
    model: { provider: string; model: string; reasoningEffort?: string }
    persona: string
    tools?: ScopedToolSpec[]        // 作用域工具（转派、检索等）
  }): Promise<AgentRef>

  resume(input: { sessionId: SessionId, model, persona, tools? }): Promise<AgentRef>

  /** 回合边界投递：返回 void，失败不抛，走 onError。 */
  followup(ref: AgentRef, message: HiveMessage): DeliveryReceipt

  /** step 边界插话（中途）。 */
  steer(ref: AgentRef, message: HiveMessage): DeliveryReceipt

  /** 静默注入，不唤醒。 */
  inject(ref: AgentRef, message: HiveMessage): void

  cancel(ref: AgentRef, cause: 'user' | 'timeout' | 'shutdown', keepInbox?: boolean): void

  /** 等到彻底空闲（含子任务）。 */
  whenIdle(ref: AgentRef, timeoutMs: number): Promise<'idle' | 'timeout'>

  dispose(ref: AgentRef): Promise<void>

  onStatus(listener: (ref: AgentRef, status: 'idle' | 'running') => void): () => void
  onError(listener: (ref: AgentRef, error: unknown, at: { turn: number, step: number }) => void): () => void
}

/** 回合边界钩子：把「出队→投递」放进官方 waterfall 里，而不是靠计时器。 */
export interface HookAdapter {
  /** 在 pre-step 里把队列里的一条消息并入本轮；返回 undefined 表示不改。 */
  onPreStep(agentId: string, handler: (ctx: {
    messages: HiveMessage[]
    turn: number
    step: number
    signal: AbortSignal
  }) => { action: 'enter', messages: HiveMessage[] } | { action: 'reject' } | undefined): () => void

  onRequestError(agentId: string, handler: (failure: unknown) => 'retry' | undefined): () => void
}
```

`DshAgentAdapter` 的实现里只出现这三种调用：`ctx.agents.create/resume`、`ref.agent.*`、`ctx.on(...)`。
其他任何 `@deepseek-ai/*` 的 import 都集中在这一层，升级时只改这里。

---

## 四、领域模型

```ts
interface BotProfile {
  id: string            // 'bot-xxxxxxxx'
  tenantId: string      // v0.1 固定 'local'，字段先留
  name: string
  persona: string
  model: { provider, model, reasoningEffort? }
  sessionId: string
  status: 'cold' | 'idle' | 'running'
  createdAt: number
  updatedAt: number
}

interface GroupChat {
  id: string
  tenantId: string
  name: string
  members: string[]      // botId[]
  humans: string[]       // 预留：真人成员
  createdAt: number
}

type GroupMessage = {
  id: string             // 消息幂等键，入队前生成
  chatId: string
  from: { kind: 'human' } | { kind: 'bot', botId: string }
  text: string
  mentions: string[]     // 解析后的 botId[]
  createdAt: number
  traceId: string
}

interface DeliveryTask {
  id: string
  messageId: string      // 幂等：同一 messageId + botId 只投一次
  targetBotId: string
  state: 'queued' | 'delivered' | 'running' | 'settled' | 'failed' | 'dropped'
  attempts: number
  hops: number           // 防 Bot 循环 @
  createdAt: number
  settledAt?: number
  error?: string
  tokenUsage?: { input: number, output: number }   // v0.1 就写，v0.4 再展示
}

interface RouteDecision {
  messageId: string
  targets: string[]      // 空 = 无人被 @
  reason: 'mention' | 'all' | 'fallback-main' | 'ignored'
  rule: string           // 命中的规则名，便于回溯
}
```

### TurnQueue 状态机（v0.1 核心）

```
收到群消息
  → 解析 @（重名/多人/@全体/别名）
  → 路由决策 RouteDecision（无人 @ → 主干 Bot 兜底）
  → 生成 DeliveryTask(queued) + 幂等键
  → 等目标 Bot 的 pre-step 边界（HookAdapter.onPreStep）
      ├─ 成功投递 → delivered → running
      └─ 超时未出队 → dropped（记审计）
  → settle（turn/end）→ settled，落 tokenUsage
  → 失败（agent/error）→ failed + attempts++ → 重试（上限 2 次，指数退避）
```

**防风暴**：单条消息 `hops` 上限 3；同一 chat 每分钟最多 20 次 Bot→Bot 投递；超过降级为「记录但只读一条提示」。

---

## 五、`.hive-team.json` v0 契约

```jsonc
{
  "schemaVersion": 0,
  "meta": { "name": "销售团队", "description": "", "exportedAt": 0, "exportedBy": "" },
  "bots": [
    {
      "key": "main",                    // 包内稳定引用名，导出/导入的关联键
      "name": "总管",
      "persona": "……",
      "model": { "provider": "deepseek-account", "model": "deepseek-flash" }
    }
  ],
  "groups": [
    { "key": "sales", "name": "销售群", "members": ["main"] }
  ],
  "routes": [
    { "group": "sales", "mention": "main", "action": "deliver" }
  ],
  "limits": { "maxHops": 3, "perChatPerMinute": 20 }
}
```

规则：
- **绝不包含密钥**：模型路由只写 provider/model 名，凭证留在 DSH 密钥库。
- 导入必须过 schema 校验；`limits` 只能收紧不能放宽；未知字段拒绝（v0 严格，v1 再谈兼容）。
- 自有 schema，不声称兼容任何第三方格式。

---

## 六、地基验收清单（替代「投递一次就算过」）

| # | 验收项 | 依赖 | 判定依据 |
|---|---|---|---|
| 1 | 两个 Bot 可建、可识别、可清理 | 现有 | `hive_bot_create/list/remove` |
| 2 | A 投 B 成功，B 能回投 A | 现有 | 双向 followup + `hive_message` |
| 3 | 连续多条消息顺序稳定 | 现有 | 同 session `agent/inbox/inserted` 顺序 = 投递顺序 |
| 4 | 并发投递不乱序、不重复 | 需自建幂等键 | 同 messageId 只产生一个 DeliveryTask |
| 5 | 失败有错误回调、能重试 | `agent/error` + `agent/request-error` | 事件可观测 + retry 返回 `{kind:'retry'}` |
| 6 | Bot 销毁/异常时在途消息有归宿 | 需自建 | `agent/disposed` 时把 queued/running 标记 failed 并记审计 |
| 7 | 回合边界能拦截、解析、排队 | `agent/pre-step` waterfall | 返回 `{kind:'reject'}` 时本轮不开 step |
| 8 | 中途插话语义 | `steer()` | 插到下一个 step 边界，**不是**中断当前请求 |
| 9 | trace 关联 | 需自建 traceId + DSH 事件携带 seq | 一条群消息 → 多个 DeliveryTask 同 traceId |

**通过定义**：1–9 全部可重复跑通（脚本化，不是手点一次），才算地基完成。

---

## 七、版本与风险

- DSH 版本矩阵：`dsh-agent 0.2.2-rc.5` 起支持 `steer` / `pre-step` waterfall / `whenIdle`；升级前跑一遍地基脚本。
- 许可证：本项目 Apache-2.0；依赖全是 `@deepseek-ai/*`（同样 Apache-2.0）+ Node 标准库，无传染性依赖。
- 不合并任何第三方源码；`NOTICE` 持续声明。
