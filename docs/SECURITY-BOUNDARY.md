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

## 三、⚠️ 已知缺口：全局工具未被卡

| 项 | 说明 |
|---|---|
| 受管控 | **作用域工具**（每 Bot 单独注册，当前只有 `hive_message`） |
| 未受管控 | **全局工具 36 个**（`hive_bot_*`、`hive_workflow_*`、`hive_knowledge_*` …） |

**原因**：全局工具在插件初始化时注册到工具表，对所有 Agent 可见；`canUse` 只在**作用域工具注册处**有卡点，管不到全局注册。

**这不是 bug，是 A 方案的设计边界**——已实测确认，不是推测。

### B 方案（待探）

要卡全局工具，先回答一个问题：

```
DSH 的工具调用入口是 agent.tools[name](args) 直取，还是 callTool(name, args) 走中间件？
  前者 → 要改宿主，成本高
  后者 → 加一层过滤即可
```

**状态**：未探。探完再决定做不做。

---

## 四、迁移

现存 Bot 通过 `tools/migrate-allowed-tools.mjs` 补齐（21/21），备份：

```
~/.dsh/hivebot/bots.json.bak-allowedtools-<时间戳>
```

回滚：把备份覆盖回 `bots.json`，然后改回 `bots.js` 的卡点并重新同步重启。

> 注意：现在只有 `hive_message` 一个作用域工具，所以迁移是统一的。
> 等 B 方案落地、全局工具也可控时，迁移要按每个 Bot 的**实际用法**差异化配置。
