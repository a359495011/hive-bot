# Hive · 蜂巢

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）上**原生**运行的长驻 Bot 团队。
不做又一个全能平台，只做一件事：让一组有身份、有记忆的 Bot 常驻，人和它们、它们彼此之间能一直聊下去。

代码全部原创，Apache-2.0，著作权归本项目作者（见 [NOTICE](NOTICE)）。

## 现在能做什么（M1）

| 工具 | 作用 |
|---|---|
| `hive_hello` | 自检：确认插件已挂载、配置生效、报出 Bot 数量与数据位置 |
| `hive_bot_create` | 建一个长驻 Bot：名字、人格指令、模型路由；分配独立会话 |
| `hive_bot_list` | 列出全部 Bot 及状态（running / idle / cold） |
| `hive_send` | 给某个 Bot 发一句话，等它这一轮跑完，返回它的回复 |
| `hive_bot_remove` | 删掉 Bot（拆会话、删记录；会话历史文件保留在磁盘） |

投递走 DSH 的 `Agent.followup`：**排队到回合边界**，Bot 正在跑别的任务时不会被打断。

数据落在 `$DSH_HOME/hivebot/`：`bots.json`（元数据）+ `workspace/`（Bot 的工作目录）。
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

### 为什么必须同步，而不是 `link:`

DSH 只对 **profile 目录内** 的模块做内置包解析映射。用 pnpm 的 `link:` 指到工作区外的目录时，
Node 按真实路径解析，`import '@deepseek-ai/dsh-tools'` 会直接 `ERR_MODULE_NOT_FOUND`。
装成 profile 内的真实目录（等价于从 npm 安装）即可。发布到 npm 后不会遇到这个问题。

## 开发

改完源码：

```powershell
powershell -File tools\sync-to-profile.ps1 -Profile hivebot
# 重启对应宿主窗口
```

## 路线

M1 Bot 实体 ✅ → M2 群聊与 Bot 间互投 → M3 飞书长连接 → M4 客户端界面 → M5 开源发布。
细节、验收标准与已知坑见 [PLAN.md](PLAN.md)。
