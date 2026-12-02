# DS Bot 分析（行为级参考，不涉及源码复制）

> 目的：说清「对标什么」和「不抄什么」。
> 方法：**只读它的包结构、清单、公开文档与运行时表现**；不复制、不改写、不反编译任何实现代码。
> 日期：2026-12-01　被测版本：`ds-bot@0.4.3`

---

## 一、它是什么（实测）

| 维度 | 事实 |
|---|---|
| 形态 | DSH 的一个插件 bundle，`main: plugin.js`，`dsh.bundle.patch` 挂 **一行** `id: bot` |
| 许可证 | Apache-2.0（`github.com/Fei-Craft/DS-Bot`） |
| Host 源码 | **202 文件 / 4.94 MB**，12 个模块域 |
| Client 半侧 | 源码 99 KB，构建产物 `client.js` **4.9 MB**（React 19） |
| 附带入口 | `bin: ds-bot-cli`、`ds-bot-mcp`（把 bot 团队当 MCP server 暴露） |
| IM 平台 | **8 个**：Telegram、微信（扫码）、飞书、钉钉、企微、QQ、Discord、Slack |

模块体量（Host 侧）：

```
api            6 文件  208 KB   OpenAI 兼容 API + MCP + 鉴权
im            18 文件  374 KB   8 平台适配，长连接/webhook/卡片/图片
local-agents  11 文件  345 KB   接入本机 ACP/Codex/Claude 类子代理
plugins        9 文件  225 KB   第三方插件 SDK
connectors     7 文件  149 KB   MCP 网关 + OAuth
browser       10 文件   90 KB   内置浏览器
computer       4 文件   97 KB   电脑控制
skills        23 文件   96 KB   技能包
secret-providers 3 文件  22 KB  密钥来源
```

根目录最重的实现文件：`parts.js 292KB`、`groups.js 209KB`、`bot-tasks.js 190KB`、`memory.js 164KB`、`coordination-db.js 138KB`、`tools.js 138KB`、`turns.js 106KB`、`channel.js 99KB`、`roster.js 78KB`。

---

## 二、它的产品模型（从行为推断）

1. **Bot = 长驻会话**：每个 Bot 有身份、人格、模型、记忆，独立于用户当前对话。
2. **团队**：一个用户挂一个 Main Bot，再由它派生其他 Bot（roster）。
3. **Bot 之间可投递**：Bot 把任务转给 Bot，形成接力。
4. **群聊**：多 Bot + 人在一个房间，@ 谁谁接，消息有 `via` 标记来源渠道。
5. **IM 是入口不是核心**：8 个平台适配层把外部消息翻译成内部消息，回程再翻译回去。
6. **对外暴露**：OpenAI 兼容 API + MCP server，方便别的 Agent 调用这个团队。

这六条是**产品行为**，属于可参考的范畴。

---

## 三、我们做什么、不做什么

| 维度 | DS Bot | Hive（本项目） |
|---|---|---|
| 底座 | DSH 插件 bundle | 同样，但**只依赖 `@deepseek-ai/*` 公开服务** |
| 代码 | 4.94 MB Host + 4.9 MB Client | 从零写，M1 阶段 < 1 千行 |
| 多智能体编排 | 自研 roster/turns/groups 状态机 | 自研 `Groups` + `DeliveryTask` 状态机，模型在 [ARCH.md](ARCH.md) |
| IM | 一次上 8 个平台 | **先只做飞书**，跑通再谈第二家 |
| 外部协议 | OpenAI 兼容 API、MCP server | v1 不做；先把「人和 Bot」跑顺 |
| 浏览器/电脑控制 | 内置 | 不做（DSH 有现成工具，交给宿主） |
| 配置交付格式 | 自有 | 自有 `.hive-team.json` v0（见 ARCH.md） |
| 前端 | 自建 4.9 MB 客户端 | 先用 DSH 的 Slots，不重复造 UI 基建 |
| 许可 | Apache-2.0 | Apache-2.0（著作权本项目作者） |

### 明确不做的三件事

1. **不复制源码**：一行都不搬。参考只到「它有这个能力」这一层。
2. **不兼容私有格式**：不解析、不生成、不声称兼容它的任何配置文件。
3. **不复制前端资产**：图标、文案、组件、样式全部自绘自作。

---

## 四、从它的体量学到的取舍

- 4.94 MB 里，**IM（374 KB）+ api（208 KB）+ local-agents（345 KB）** 占了近 1/5 —— 这些是「接入外部世界」的成本，不是编排本身。
- 真正的编排核心（turns / groups / roster / channel）合计约 500 KB，这才是产品的护城河，也是我们唯一要重写一遍的部分。
- 结论：**先做编排，再做接入**。反过来的项目（先接 8 个 IM）会死在维护适配器上。

---

## 五、差异化的三个点（我们比它更该做对的）

1. **回合边界语义是明确定义的**：`followup`（回合边界）/ `steer`（step 边界）/ `inject`（静默上下文）三种入口各司其职，不是「一条队列打天下」。
2. **失败可观测**：`agent/error`、`agent/request-error`、`delivery.state` 三段都留痕，投递失败能追到具体 Bot 与具体回合。
3. **配置即契约**：`.hive-team.json` 有 schema、有版本号、导入必须校验；不把「能跑」当作「能交付」。
