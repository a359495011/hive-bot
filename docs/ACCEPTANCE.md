# 验收记录：M1 + 群聊编排

日期：2026-12-01　环境：DSH Desktop，`hivebot` 与 `desktop` 两个 profile 均已安装 Hive
验证方式：全部通过 `hive_*` 工具在真实宿主里跑，不是模拟

## 一、通过项

| # | 项 | 证据 |
|---|---|---|
| 1 | 建 Bot / 列 Bot | `hive_bot_create` 返回 `bot-4e081774`（小周）、`bot-4fe30d56`（老王）、`bot-1a970870`（BotA）、`bot-7ed0ae4a`（BotB），各自独立 sessionId |
| 2 | 人格段落生效 | 问小周「用一句话介绍自己」→「我是小周，Hive 团队文案，写短句说人话。」 |
| 3 | 投递 + 等回复 | `hive_send` 等到回合结束并取回 assistant 文本 |
| 4 | 群内 @ 路由 | `@BotB 报个到` → `route: mention`，只投 BotB |
| 5 | 无 @ 兜底 | 不带 @ → `route: fallback-main`，投第一个成员 |
| 6 | 同一 Bot 连投两条 | 两条各自 `messageId` + `traceId`，均 delivered，无合并无重复 |
| 7 | 并发 5 条不乱序 | 5 条消息落库顺序与发起顺序一致 |
| 8 | @ 错名字不乱投 | `@不存在的人` → `route: unmatched-mention`，`deliveries: []`，`note` 列出现有成员 |
| 9 | @ 自己跳过 | BotA 发群消息 → 路由跳过自己，落给另一个成员 |
| 10 | Bot 自己发群消息的归属 | 日志显示 `[BotA] BotA 已上线，归属测试`，不再记成「人」 |
| 11 | Bot 间接力 | BotA 调 `hive_message` 转给 BotB，BotB 复述原话「明早十点开会，你负责提醒」 |
| 12 | 持久化跨重启 | 重启后 `hive_hello` 报 `botCount: 4`，磁盘 `bots.json` 为 `2→4` 个 Bot、群与投递记录完整 |
| 13 | trace 关联 | 每条消息一个 `traceId`，投递任务挂在同一 messageId 下 |

## 二、未通过 / 未验证

| # | 项 | 现状 |
|---|---|---|
| 1 | 失败重试 | 未测（`agent/request-error → {retry}` 已确认是官方钩子，尚未接） |
| 2 | 销毁 Bot 时在途消息的归宿 | 未测 |
| 3 | 队列满 / 超时降级 | 未实现 |
| 4 | `agent/pre-step` 拦截出队 | 未实现（当前是「直接 followup」，不是「队列 + 边界出队」） |
| 5 | `steer()` 中途插话 | 未接入 |
| 6 | 客户端界面 | 未做（只有工具） |

## 三、本轮修掉的两个缺陷

1. **归属丢失**：Bot 自己发群消息被记成「人」——改为按 `exec.agent.id` 反查会话判定身份（提交 `34a54f2`）。
2. **@ 错名字脏路由**：`@不存在的人` 会静默兜底投给别人——改为 `unmatched-mention` 只记录不投递（提交 `81c9e65`）。

两个缺陷都是**实测暴露**出来的，不是设计推演发现的。这也说明「跑一遍」比「想一遍」值钱。
