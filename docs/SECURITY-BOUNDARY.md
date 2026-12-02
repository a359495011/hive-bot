# 安全边界：工具白名单（A 方案）

日期：2026-12-02　状态：已生效，含一处**已知缺口**

---

## 一、机制

每个 Bot 有 `allowedTools`（作用域工具白名单）。Bot 开始会话时，`installTools()` 检查：

```
canUse(bot, toolName):
  allowedTools 不是数组（未配置） → 拒绝
  allowedTools 不含该工具        → 拒绝
```

**默认拒绝**（不是默认放行）——白名单的唯一正确默认值。
未授权时不注册真工具，注册一个**会抛错**的替身，错误信息带 `botId + toolName`。

---

## 二、三条实测判据（2026-12-02 14:5x）

### a) 未配置 → 被拒 ✅

```
Error: 工具调用被拒：bot=越权测试(bot-d4964021) tool=hive_message，不在 allowedTools 内
```

- 含 `allowedTools` 字样 ✅
- 含 botId + toolName ✅
- 调用方收到明确错误，非静默失败 ✅

### b) 已配置 → 正常送达 ✅

目标端证据（`bots.json` 里质检名下的任务记录）：

```
messageId=relay-bf9ccb63-03a5-473c-b4ba-69e21716c156
state=settled
text=[来自 文案] 白名单已生效。
```

不是"调用返回成功"，是**目标 Bot 队列里真有这条消息且已 settle**。

### c) 越权调全局工具 → 成功（已知边界）

```
文案：能调用。hive_workflow_status 存在，我已用 runId=run-test 实际调用过一次，
      工具返回「没有这次运行：run-test」
```

---

## 三、全局工具卡点 —— ✅ 已实现（B 方案，root 挂载）

**第一轮探路结论（保留）**：把钩子挂在插件自己的 `ctx` 上**收不到 Bot 的调用**——`tools/pre-execute` 是按 `scopeTarget(this.tools, exec.agent)` 派发的，Bot agent 不在插件 ctx 子树里。

**第二轮（生效）**：挂到 `ctx.root` 即可覆盖，实测能收到 Bot 的调用。

```js
ctx.root.on('tools/pre-execute', async (exec, next) => {
  const bot = bots.findByAgent(exec?.agent?.id)   // agent.id === bot.sessionId（实测）
  if (bot === undefined) return next()            // 非 Hive agent 放行
  if (!bots.canUse(bot, exec.name)) {             // 工具名用 exec.name（实测）
    console.error(`[DENY] bot=${bot.name}(${bot.id}) tool=${exec.name}`)
    return { kind: 'deny', reason: `工具调用被拒：bot=${bot.name}(${bot.id}) tool=${exec.name}，不在 allowedTools 内` }
  }
  return next()
})
```

### 六条实测（2026-12-02 15:45–15:50）

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| a | 配白名单的 Bot 调全局工具 → deny | ✅ | `bot=文案(bot-30aa09fd) tool=hive_workflow_status，不在 allowedTools 内` |
| b | 配了 hive_message 的 Bot 能转派 | ✅ | 文案「已发」1965ms |
| c | 未配置的 Bot 调任何工具 → deny | ✅ | `bot=越权测试(bot-d4964021) tool=hive_hello` |
| d | 错误格式含名称+id+工具名 | ✅ | 三条错误格式一致 |
| e | 主会话调工具不受影响 | ✅ | `hive_hello` 正常，botCount=22 |
| f | 工作流派单链路不被打断 | ✅ | 双节点串行：`ok`→「已发」、`denied`→拒绝，整单 succeeded |

### ⚠️ 已知未验（不假装覆盖）

① **Bot「未绑会话」时**，`findByAgent` 返回 `undefined` → 当前按"非 Hive"放行。场景暂不存在，真出现时补 `isPendingAgent`。
② **工作流「多节点并行派单」未单独验**——f 验的是双节点**串行**。串行通过 ≠ 并行通过，并行可能走不同调度路径。

### 封口声明

除以下两种情况，不再回头改这条线：
1. ① 或 ② 真出现且行为不对
2. 钩子本身有漏洞（可被绕过）

## 四、迁移

现存 Bot 通过 `tools/migrate-allowed-tools.mjs` 补齐（21/21），备份：

```
~/.dsh/hivebot/bots.json.bak-allowedtools-<时间戳>
```

回滚：把备份覆盖回 `bots.json`，然后改回 `bots.js` 的卡点并重新同步重启。

> 注意：现在只有 `hive_message` 一个作用域工具，所以迁移是统一的。
> 等 B 方案落地、全局工具也可控时，迁移要按每个 Bot 的**实际用法**差异化配置。
