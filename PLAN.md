# Hive 产品蓝图 v0.1

> 目标：做一个**对标 DS Bot** 的产品，但走 DSH 原生路线，不抄 ds-bot 代码，不复刻它的全部功能。
> 这份文件回答三件事：对手有多大、我们切哪一刀、按什么顺序交付。

---

## 一、对手的真实体量（2026-12-01 实测）

`ds-bot@0.4.3`，Apache-2.0，`~/.dsh/profiles/desktop/node_modules/ds-bot`。

| 部分 | 实测 |
|---|---|
| Host 源码 | **202 个文件 / 4.94 MB**，12 个模块域 |
| Client 半侧 | 源码 99 KB，**构建产物 client.js 4.9 MB**（React 19） |
| 挂载形态 | 一个 bundle、一个插件行 `id: bot` → `plugin.js`；`dsh.client.platform: web`；额外 `bin: ds-bot-cli / ds-bot-mcp` |
| IM 平台 | **8 个**：Telegram、微信（扫码）、飞书、钉钉、企微、QQ、Discord、Slack |
| 其它域 | api（OpenAI 兼容 + MCP + 鉴权）、browser（10 文件）、computer（4）、connectors（MCP 网关 + OAuth）、local-agents（11）、plugins SDK（9）、skills（23）、secret-providers |

Host 根目录里最重的几个文件：`parts.js 292KB`、`groups.js 209KB`、`bot-tasks.js 190KB`、`memory.js 164KB`、`coordination-db.js 138KB`、`tools.js 138KB`、`turns.js 106KB`、`channel.js 99KB`、`roster.js 78KB`。

**结论：逐点对标不是一个人几个月能完成的量。** 全量对标 ≈ 2–3 个月全职，且要同时维护 Host + Client 两半。

---

## 二、切哪一刀

产品定位：**Hive —— DSH 上原生长驻的 Bot 团队**。

不做「又一个全能 bot 平台」，做「一个能天天用的中文 Bot 团队」：

**做（v1 必须有）**
1. 长驻 Bot 实体：名字、人格指令、模型、状态，重启后还在。
2. 人和 Bot 对话：一个入口，历史持久。
3. Bot 之间互投：A 把话转给 B，B 在**回合边界**收到，不打断正在跑的任务。
4. 群聊房间：多个 Bot + 人在一个房间里，@ 谁谁接。
5. 飞书直达：手机发一句，本机 Bot 回。
6. Web 界面：Bot 列表 + 聊天 + 设置。

**不做（v1 明确砍掉）**
多平台 IM（只留飞书，企微/QQ 放 v2）｜OpenAI 兼容 API｜MCP 网关与 OAuth｜MCP server bin｜内置浏览器与电脑控制｜第三方插件 SDK｜PWA 移动端｜邮件收发｜本地 ACP Agent 接入｜技能市场。

一句话：**ds-bot 是平台，Hive 先做产品。** 平台能力等有用户了再长。

---

## 三、架构（三层，全部 DSH 原生）

```
~/.dsh/profiles/hivebot/            ← 独立 profile，不碰 desktop（DS Bot 那套）
  cordis.patch.yml                  ← 只多一行：insert id=hive-bot

D:\projects\hive-bot\               ← 代码仓（进 git）
  package.json                      ← dsh.bundle.patch + dsh.client.platform
  cordis.patch.yml                  ← 挂载行
  index.js / plugin.js              ← Host 半侧入口
  src/host/
    bots.js          Bot 实体与生命周期（create/list/update/dispose）
    turns.js         一个 Bot 一回合：followup 投递、whenIdle、产物收集
    groups.js        房间、成员、@ 路由、消息流
    store.js         状态落盘（JSON → 后续换 sqlite）
    im/feishu.js     长连接适配器（唯一的 IM）
  src/client/         Client 半侧：聊天面板、Bot 列表、设置页
  locale/ icon.svg docs/
```

**只依赖 `@deepseek-ai/*`**（DSH 发行版自带，bundle 不声明为 dependency），加 `ws`（飞书长连接用）。

关键 API（已在本机源码核实，不是猜的）：

- 建 Bot：`ctx.agents.create({ sessionId, meta:{cwd}, agentOptions:{provider,model}, setup })` → `AgentHandle`
- 人格：`agentCtx.systemPrompt.section({ name, order, text })`
- 投递：`handle.agent.followup(createUserMessage({ content:[{type:'text',text}], source:{kind:'user'} }))`；想插队用 `steer()`
- 等空闲：`await agent.whenIdle()`
- 收尸：`await handle.dispose()`
- 工具：`ctx.tools.register(defineTool({ name, description, parameters, output:{schema,render}, execute }))`
- 日志：`ctx.logger('hive-bot').info(...)`

---

## 四、里程碑与验收

| 阶段 | 内容 | 预估 | 验收（不通过不算完） |
|---|---|---|---|
| **M0** 地基 | bundle 骨架 + 一个 `hive_hello` 工具 + 独立 profile | 已完成代码 | 新 profile 里调用 `hive_hello` 返回 `stage: M0` |
| **M1** 单 Bot | Bot 实体、指令、模型、会话绑定、`hive_bot_create/list/send` | 3–5 天 | 建一个 Bot、说一句话、**重启后历史还在** |
| **M2** 团队 | roster、Bot→Bot followup、群聊房间、@ 路由 | 5–7 天 | A 转 B 一句话，B 在回合边界收到并回；群里 @ 谁谁回 |
| **M3** 飞书 | 长连接、配对、单聊、群 @ | 5–7 天 | 手机飞书发一句，本机 3 秒内回；断网重连自动恢复 |
| **M4** 界面 | Client 插件：Bot 列表、聊天、设置页 | 7–10 天 | 在 DSH GUI 里能看到 Hive 页、能聊天、能改 Bot 指令 |
| **M5** 产品化 | 密钥、记忆、定时任务、审计、npm 发布 + GitHub | 持续 | 别人 clone 下来 3 条命令能跑 |

M1–M2 是**核心资产**：Bot 互投 + 群聊，这是「团队」和「一个聊天框」的分界线。
M3 是**价值兑现**：手机上能用，产品才成立。

---

## 五、硬约束与坑（来自 DS Bot 那段真实历史）

1. **同一个飞书 appId 不能两个宿主同时长连接**——开发期必须另建一个测试应用，否则和 DS Bot 互踢。
2. **DSH 升级两套 profile 一起变**——升级后先跑一遍 Hive 回归。
3. **DSH 版本是 rc**（`dsh-agent 0.2.2-rc.5`），Host API 不承诺稳定，锁版本，升级单独排期。
4. **内存**：一个宿主几百 MB 到 1 GB，低配机别同时开两个。
5. **凭证**：App Secret 走 DSH 密钥库，不进代码、不进 git、不进日志。
6. **ds-bot 源码只读**：当参考书，不 copy（Apache-2.0 允许，但会把包袱一起继承）。

---

## 六、M0 验收结果（2026-12-01 16:00 实测）

| 验收项 | 结果 | 证据 |
|---|---|---|
| 独立 profile 建立 | ✅ | `~/.dsh/profiles/hivebot`，来自 `web` 模板（可用的模板只有 `acp / headless / sdk / sdk-minimal / web`，**没有 `desktop`**） |
| bundle 被装配 | ✅ | `dsh --profile hivebot --dump-config` 出现 `# == @local/hive-bot` 层，行 `id: hive-bot`、`config.enabled: true` |
| 插件被激活 | ✅ | 宿主启动日志无 `failed to import`；临时探针打出 `[PROBE] apply reached` |
| 工具已注册 | ⚠️ 未端到端验证 | 注册与 `apply` 同一同步段内完成，未观察到异常；但还没在真实会话里让模型调用 `hive_hello` |
| 与 DS Bot 隔离 | ✅ | desktop profile 未被修改（`package.json.bak` 之外零改动），端口独立（hivebot 用 3080） |

### 本地开发必须知道的坑（已踩过）

**`link:` 指向工作区外的包，`import '@deepseek-ai/*'` 会失败。**
DSH 自带的那些包只对 **profile 目录内** 的模块做解析映射；用 pnpm 的 `link:` 安装到 `D:\...` 后，Node 按真实路径解析，直接 `ERR_MODULE_NOT_FOUND`。之前挂着的几个本地 bundle（github-mcp、sales-team-preset、fde/bundle）没有一个 import 过 `@deepseek-ai/*`，所以这个问题一直没暴露。

**解法：装成 profile 内的真实目录**（等价于 npm 安装）。本仓给了脚本：

```powershell
powershell -File tools\sync-to-profile.ps1   # 改完源码跑一次
tools\start-hive.cmd                          # 重开宿主
```

发到 npm 之后按普通依赖安装，就不会有这个问题。


## 七、M1 与「换掉 DS Bot」（2026-12-01 16:2x）

### M1 交付

| 项 | 状态 |
|---|---|
| Bot 实体 + 独立会话 + 人格段落 | ✅ `src/host/bots.js` |
| 元数据落盘（防抖、坏文件留存） | ✅ `src/host/store.js` → `$DSH_HOME/hivebot/bots.json` |
| 五个工具（hello / create / list / send / remove） | ✅ 已同步进两个 profile，宿主加载无错 |
| followup 投递 + 回合边界等待 + 回复采集 | ✅ 代码就位（`session/event` 采集 assistant 文本） |
| 端到端点一次（建 Bot → 发话 → 收回） | ⏳ 待重启后在窗口里跑 |

### 所有权

- `LICENSE`：Apache-2.0，著作权归本项目作者。
- `NOTICE`：明确声明**不含 ds-bot 任何源码**，只参考公开可见的产品行为；登记了全部运行时依赖。
- `package.json`：`license: Apache-2.0`，`private: true`（发布到 npm 前改 `false`）。

### 已执行的替换动作

| 动作 | 位置 |
|---|---|
| 从 bundles 列表摘掉 `ds-bot` | `~/.dsh/profiles/desktop/package.json`（备份 `.bak-20261201-replace-dsbot`） |
| 挂上 `@local/hive-bot` | 同上 + `node_modules/@local/hive-bot`（真实目录，14 个文件） |
| ds-bot 的数据、依赖、源码 | **一个没删**：`~/.dsh/bot`、`profiles/desktop/node_modules/ds-bot` 原位保留 |

**回滚只需一步**：把 `package.json.bak-20261201-replace-dsbot` 覆盖回 `package.json`，重启应用。

> 桌面 profile 由 Electron 独占管理，`dsh --profile desktop --dump-config` 会被拒绝，
> 所以这次装配结果只能在重启后从窗口里确认，不能预先 dump。

### 切换后什么会消失（要认）

1. **飞书断了**——长连接属于 ds-bot 宿主，M3 之前手机发消息没人接。
2. **侧栏那个 Chief 对话不见了**——数据仍在 `~/.dsh/bot` 与会话日志里，界面入口没了。
3. **群聊与团队 UI 没了**——Hive 的 M2/M4 才补。

### 下一步优先级

先补 M1.5（最小可用界面：Bot 列表 + 对话框），让桌面窗口里能直接跟 Bot 聊；
再做 M2（群聊 + Bot 互投）；然后 M3 飞书。

## 八、M1 之后的验收

1. 桌面窗口里说「建一个 Bot 叫小周，负责写文案」→ `hive_bot_create`。
2. 「问问小周今天能写什么」→ `hive_send` → 拿到回复。
3. 重启应用 → `hive_bot_list` 里小周还在 → 再问一句，它记得上一轮。
4. 三件都过，M1 收工。
