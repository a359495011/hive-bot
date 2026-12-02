# Hive

在 DeepSeek Harness 上原生长驻的 Bot 团队。不重做内核，只写产品层：Bot 实体、Bot 之间的消息投递、群聊房间、IM 入口。

## 当前状态：M1

Bot 是一个**真的 Agent**：独立会话、独立人格段落、独立模型路由。

```
hive_bot_create  → ctx.agents.create({ sessionId, meta:{cwd}, agentOptions, setup })
                     └─ setup: agentCtx.systemPrompt.section({ name, order, text })
hive_send        → handle.agent.followup(createUserMessage({ content, source }))
                     └─ await agent.whenIdle() → 从 session/event 收集 assistant 文本
hive_bot_list    → 内存 + 磁盘状态，不唤醒会话
hive_bot_remove  → handle.dispose() + 删记录（会话历史文件保留）
```

- 落盘：`$DSH_HOME/hivebot/bots.json`（防抖写，坏文件自动改名留存）
- 工作目录：`$DSH_HOME/hivebot/workspace`
- 懒加载：首次用到某个 Bot 才 `resume`；恢复失败则新开会话并记日志

## 工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `hive_hello` | — | 版本、阶段、Bot 数、数据目录、默认模型 |
| `hive_bot_create` | `name`（必填）、`instructions`、`provider`、`model` | id、name、sessionId、model |
| `hive_bot_list` | — | 全部 Bot 及状态 |
| `hive_send` | `botId`（id 或名字，必填）、`text`（必填）、`timeoutMs` | reply、settled、elapsedMs |
| `hive_bot_remove` | `botId`（必填） | removed、sessionId |

`hive_send` 默认等 180 秒；超时不算失败，只说明这一轮还没跑完（`settled: false`）。

## 限制（M1 明确没有的）

- 没有群聊房间、没有 Bot 之间互投的工具（M2）
- 没有 IM 适配器（M3）
- 没有客户端界面，只有工具（M4）
- 没有记忆、定时任务、审批流

## 配置

```yaml
- id: hive-bot
  name: '@local/hive-bot'
  config:
    enabled: true
    brandName: Hive
    defaultProvider: deepseek-account   # 省略则跟随 DSH 默认模型
    defaultModel: deepseek-flash
```
