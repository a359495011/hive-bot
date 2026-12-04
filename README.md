# HiveBot

一个人，带一支 AI 团队。装在 DeepSeek Harness 上，**数据不出本机**。

- **建团队**：说一句「建一个文案组」，自动长出 7 个岗位（主管/选题/文案/剪辑/分发/质检/合规）
- **派活**：群里 @ 谁，谁接；私聊也行
- **看状态**：左栏四块（待投/在跑/卡住/完成），谁在跑一眼看到
- **审过**：写的人不自审，质检与合规独立一道
- **落盘**：全程本机，不上传任何内容

> 当前版本 **0.3.0**，接口未冻结；用在正式业务前请先跑一遍 `node tools/ci.mjs` 与安装自检。

代码全部原创，Apache-2.0，著作权归本项目作者（见 [NOTICE](NOTICE)）。

## 现在能做什么（v0.3.0）

| 工具组 | 工具 |
|---|---|
| 自检 / 审计 | `hive_hello`、`hive_diag`、`hive_audit`、`hive_alerts`、`hive_guard_status` |
| Bot | `hive_bot_create/list/update/remove/set_online` |
| 消息 | `hive_send`、`hive_group_post`、`hive_queue_status` |
| 群聊 | `hive_group_create/list/post/log` |
| 工作流 | `hive_workflow_validate/create/run/status/list/approve/cancel` |
| 复盘 | `hive_run_report`（一单收尾自动落 Markdown）、`hive_knowledge_*` |
| 编制包 | `hive_team_import/export`（`.hive-pack.json`） |

投递走 DSH 的 `Agent.followup`：**排队到回合边界**，Bot 正在跑别的任务时不会被打断。
每个 Bot 有 `allowedTools` 白名单：**未配置即全部拒绝**，越权调用会被硬拦截并写入 `$DSH_HOME/hivebot/audit.jsonl`。

数据落在 `$DSH_HOME/hivebot/`：`bots.json`（元数据）、`knowledge.json`（规则）、`audit.jsonl`（审计）、`reports/`（复盘）、`workspace/`（Bot 工作目录）。
会话本身由 DSH 持久化，重启后历史还在。

## 装法

```powershell
# 1. 目标 profile 必须已存在（示例：hivebot，从 web 模板建）
dsh --profile hivebot --from-default-profile web --dump-config

# 2. 在 profile 的 package.json 里登记
#    dependencies:   "@local/hive-bot": "file:D:/deepseekH/hive-bot"
#    dsh.profile.bundles: [ ..., "@local/hive-bot" ]

# 3. 同步成 profile 内的真实目录（关键，见下）
powershell -File tools\sync-to-profile.ps1 -Profile hivebot

# 4. 启动
tools\start-hive.cmd
```

客户交付包在 `dist/hive-bot-skill-<版本>.zip`；`delivery/` 里有自检、回滚、客户验收清单、操作面板与两个工作流模板。

### 为什么必须同步，而不是 `link:`

DSH 只对 **profile 目录内** 的模块做内置包解析映射。用 pnpm 的 `link:` 指到工作区外的目录时，
Node 按真实路径解析，`import '@deepseek-ai/dsh-tools'` 会直接 `ERR_MODULE_NOT_FOUND`。
装成 profile 内的真实目录（等价于从 npm 安装）即可。

## 开发

```powershell
node tools\test-hardening.mjs          # 加固/审计/空任务/坏配置/复盘报告
powershell -File tools\test-cleanenv.ps1  # 纯净实例 + 重启 + 面板 + 回滚
powershell -File tools\sync-to-profile.ps1 -Profile hivebot
# 重启对应宿主窗口
```

## 路线

L1 工具 ✅ → L2 流程 ✅ → L3 知识复利 ✅ → L4 自治（北极星，不承诺）。
交付层：离线自举 ✅、断网兜底 ✅、加固与审计 ✅、自检/回滚/面板 ✅。
细节、验收标准与已知坑见 [PLAN.md](PLAN.md) 与 `docs/交付质量基线.md`。
