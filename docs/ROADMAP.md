# Hive 路线图（对标 DS Bot）

状态：2026-12-01　基线：`v0.1.0-orchestration`

| # | DS Bot 的能力 | 我们现在 | 计划 |
|---|---|---|---|
| 1 | 多 Bot 常驻会话、Bot 档案 | 有 | ✅ v0.1 |
| 2 | 群聊 @ 路由、兜底、未命中拦截 | 有 | ✅ v0.1 |
| 3 | Bot 间互投、转派 | 有，单向（转派不等回） | ✅ v0.1 |
| 4 | 消息幂等（dedup） | 有，`messageId:botId` 键 | ✅ v0.1（核实结论见下） |
| 5 | trace 审计、可回放 | 有（`traceId` 贯穿消息与投递） | ✅ v0.1 |
| 6 | 队列：入队 / 边界出队 / 超时 / 合并 / 节流 | 有 | ✅ v0.1 |
| 7 | 失败处理：orphan 池 + retry/discard | 有 | ✅ v0.1 |
| 8 | 客户端 UI 面板 | 无 | **v0.2 下一步** |
| 9 | 团队资产包导入导出 | 无（`teams.export/import` 仅签名） | **v0.2 下一步** |
| 10 | 三档优先级（前台 / 交互 / 后台） | **代码已有**（`PRIORITY_RANK`），未安装 | v0.1.x 收尾 |
| 11 | 工作项粒度（一个工作含多条消息流水） | 无，现在是消息粒度 | v0.3 评估 |
| 12 | waits 等待边：call / ask / approval | **`call` 已有**（`hive_call`），ask/approval 无 | v0.3 |
| 13 | 等待环检测（A 等 B、B 等 A） | **代码已有**（`WaitGraph.reaches`），未安装 | v0.1.x 收尾 |
| 14 | 审批门禁、密钥管理 | 无 | v0.3 |
| 15 | IM 平台接入（它做了 8 个） | 无（只规划飞书） | v0.4 |
| 16 | SQLite 持久化 | JSON 落盘（防抖写 + 坏文件留存） | v0.3 或按需 |

---

## 三处更正

**#4「待核实是否误用无效参数」——已核实，我们没问题。**

DS Bot 内部写的是：

```js
agent.followup(message, { idempotencyKey: deliveryKey })   // 第二个参数
```

但 DSH 的实现是 `followup(message: UserMessage): void`，`agent.ts:180` 里只读第一个参数，**第二参数被忽略**。
它的幂等实际靠 `inbox.dedup_key` 唯一索引，不是靠这个参数。

我们的 `bots.deliver()` 只传一个参数：

```js
handle.agent.followup(createUserMessage({ content: [...], source: { kind: 'user' } }))
```

幂等由自己的 `messageId:botId` 键把关。**没有误用。**

**#10 三档优先级——已实现，未安装。**

`TurnQueue` 里 `PRIORITY_RANK = { foreground: 0, interactive: 1, background: 2 }`，
出队按「档位 → 入队时间」排序，等价于 DS Bot 的 `idx_ready_bot_dispatch`。
提交 `956b5b6`，**还没同步进 profile**。

**#13 等待环检测——已实现，未安装。**

`src/host/wait-graph.js`：建边前 BFS 查「目标能否走回自己」，成环抛 `DEADLOCK` 不建边；
`hive_call` 用 `try/finally` 保证必拆边，不留幽灵边。`hive_waits` 可查当前等待图。

---

## 下一步（按优先级）

0. **工作流编排（阶段 3）已写完**：`src/host/workflow.js` + `workflow-yaml.js`，6 个 `hive_workflow_*` 工具，
   自测 `node tools/workflow-selftest.mjs` 39 项全过。待安装后跑 `docs/WORKFLOW.md` 的 W1–W7。
1. **安装**：把 `956b5b6` 同步进 profile（需要一次写权限），然后跑 5 项队列验收 + 3 项新能力验收；
2. **v0.2 UI**：#8 面板 + #9 资产包导入导出；
3. **v0.3**：#11 工作项粒度、#12 ask/approval 等待边、#14 审批与密钥、#16 SQLite；
4. **v0.4**：飞书接入。

## 一句话原则

**思维对齐 DS Bot，实现走自己的路。** 它用 SQLite + 五张表建模协作图，我们用内存图 + JSON 落盘 + 同样的约束（优先级、等待边、环检测、幂等键）；
效果一致，依赖为零。
