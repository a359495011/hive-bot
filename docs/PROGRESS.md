# 进度存档（防失联用）

更新时间：2026-12-02 12:25
用途：kill -9 测试会打断宿主，重开对话时凭此文件接续。

---

## 一、当前处于哪一步

**L2 引擎验收**，六项测试进度：

| # | 项目 | 结果 | 证据 |
|---|---|---|---|
| 0.1 | 变量非空传递 | ✅ 绿 | b 收到「连衣裙」（run-mx5jg80p） |
| 0.2 | 线性按序执行 | ✅ 绿 | a→b→c 依次 settled |
| 1 | 失败不污染整图 | ✅ 绿 | `bad failed:unreachable`、`tail canceled aborted-by: bad`、`side settled`（run-mx5k2op5） |
| 2 | 重启语义保真 | ⬜ **待测（命门）** | 需 kill -9 |
| 3 | 不被合并吃掉 | ✅ 绿 | 并行同 Bot `left-1`/`right-1` 均 `merged=False`（run-mx5jw13u） |
| 4 | 在途不静默消失 | ✅ 红→修→绿 | 修复 `a55ef60` + `683c1a0`；复测 `task-mx5l4gv3-gcyi` orphan 保留原文 |
| 5a | steer 插话 | 🔴 能力不存在 | 全仓无 `steer` 调用 |
| 5b | 拒批无幽灵 | ✅ 红→修→绿 | 修复 `d162393`；复测 `post [canceled] aborted-by: gate` |
| 6 | 产出可沉淀 | 🔴 能力不存在 | 契约已定，实现未写 |

---

## 二、下一步要做的事（按顺序）

1. **kill -9 测试（第 2 项）** —— 六步剧本：
   - 起独立测试 run，跑到某节点执行中
   - 存「死前快照」：workflow status + queue status
   - `taskkill /F` 宿主（不要 SIGTERM）
   - 重启，存「生后快照」
   - 判据：死前在跑的节点，生后**绝不能是 succeeded**
   - 再验「重启后审批能否继续批」
2. 第 2 项绿 → 按契约写 `knowledge` 实现（第 6 项）
3. 第 2 项红 → 先修「谎报完成」，再谈 knowledge

---

## 三、关键代码位置

| 文件 | 作用 |
|---|---|
| `src/host/workflow.js` | 工作流引擎：变量渲染 `renderPrompt`、审批 `approve`、超时、`advance/collect` |
| `src/host/turn-queue.js` | 队列：`orphanBot`（Bot 删除时转移任务）、`restore`（重启扫描）、优先级、超时 |
| `src/host/bots.js` | Bot 管理：`dispatch`（工作流派活并回收输出）、`send`、`remove` |
| `index.js` | 工具注册：`hive_workflow_*`、`hive_alerts`、`hive_diag` 等 33 个 |

---

## 四、最近提交（本地，未推远程）

```
5652e0a docs: acceptance v1 - 5a capability missing, 5b green after reject-cancel fix
d162393 fix(workflow): rejection also cancels downstream nodes with aborted-by
70b994d docs: acceptance v1 - tests 1/3/4 green
683c1a0 fix(queue): orphanBot must also drop tasks from state.queue array
a55ef60 fix(queue): bot removal orphans its pending tasks
e85dc60 feat(workflow): node output variables and approval nodes
```

**远程（GitHub）仍停在 `58a8ed1`** —— 这轮引擎改造全在本地，需要时 `git push`。

---

## 五、环境事实（排障用）

- profile: `C:\Users\Administrator\.dsh\profiles\desktop`
- 插件安装位置：`node_modules/@local/hive-bot`（git 安装 + 开发时用 `tools/sync-to-profile.ps1` 覆盖）
- **同步后必须重启**，且要确认进程启动时间晚于同步时间，否则测的是旧代码（本轮反复踩过）
- 重启脚本：`tools/restart-safe.ps1`（约 3 分钟）
- 安全重启日志：`~/.dsh/hivebot/restart.log`
- 状态文件：`~/.dsh/hivebot/bots.json`

---

## 六、未决/待办

- `hive_call` 未入队（同步阻塞语义所需）
- 群消息表 `messages`/`deliveries` 无界增长
- 强杀产生 orphan（已有 GC，无优雅交接）
- 面板「点 Bot 跳会话」未做
- 学员编制包（`.hive-pack.json`）未定格式
