# 拆解报告 · ds-bot 0.4.3（只读）

> 采样：2026-12-03 17:45（Asia/Shanghai）
> 对象：`C:\Users\Administrator\.dsh\profiles\desktop\node_modules\ds-bot`
> 方法：**只读静态分析**。未启动、未联网、未改任何配置、未执行其任何代码。
> 结论先行：这是一套「平台级」实现；我们取它的**行为与契约**，不取实现。

---

## 一、对象

| 项 | 值 |
|---|---|
| 名称 / 版本 | `ds-bot` / `0.4.3` |
| 许可证 | Apache-2.0（LICENSE 11,357 B） |
| 仓库 | `github.com/Fei-Craft/DS-Bot` |
| 入口 | `plugin.js`（1,895 B）→ `index.js`（7,721 B） |
| 宿主源码 | `src/host/` **202 个文件 / 178 个 JS / 5.16 MB** |
| 宿主模块 | `MODULES` 数组 **75 个**，按固定顺序 `install(rt)` |
| 客户端 | `client.js` **4,896,505 B**（esbuild 产物，源码不随包发） |
| 资产 | `assets/` 11 个文件 / 4.10 MB（20 个 3D 角色等） |
| 依赖 | peer `@deepseek-ai/*` 12 个；runtime 依赖 13 个（playwright-core、imapflow、nodemailer、ws、undici…） |

---

## 二、形态

一个 npm 包，三个挂载点（`cordis.patch.yml`）：

1. `id: bot` → `ds-bot`（团队宿主）
2. `id: web-search-auto` → `ds-bot/web-search`（搜索 provider `auto`）
3. `id: web-fetch-auto` → `ds-bot/web-fetch`（抓取 provider `auto`）

另外 `id: ui-settings-general` 被 **disabled**：它用自己的设置壳接管 DSH 设置页。

宿主 `inject` 8 个服务（`src/host/entry.js`）：

```
llm · tools · systemPrompt · sessionController · sessions · sessionTitle · workspaceRegistry · connection
```

模块安装有明确顺序约束（`index.js` 注释原文）：`store → contextRuntime → coordinationDb → ledger → dshAdapter` 先装，保证后续模块能拿到 `rt.coordDb` 与统一适配层；`usage` 在所有改写请求的监听器之后；`privacy` 在 tools 之前；`extraFolders` 在 approvals 之前。

---

## 三、模块地图（按域归并）

| 域 | 代表文件（字节） | 职责 | 对我们的意义 |
|---|---|---|---|
| 存储与团队 | store 64.7K · roster 78.2K · home-lock · threads · folders | state.json、迁移、写锁、Session↔Bot 索引 | 高 |
| 回合与投递 | turns 106.7K · delivery 23.9K · handoffs 64.4K · bot-tasks 190.6K · steer · requests · resume | 一回合生命周期、交接、后台任务、插话 | 高 |
| 群聊 | groups 209.0K · ledger 24.8K · goals 50.7K · tasks · room-reports | 群、@ 路由、群目标、追加日志 | 高 |
| 上下文 | parts 292.5K · steward 14.7K · chat-index 34.0K · context-pack/runtime | 长对话切 part、压缩决策、FTS5 检索 | 高 |
| 记忆 | memory 164.2K · memory-review 43.0K · memory-tidy 22.2K · memory-entries/copy/search | 三作用域 Markdown 记忆、审计、整理 | 高 |
| 工具与权限 | tools 138.0K · privacy 71.9K · secrets 69.3K · approvals 36.9K | 工具注册（只进 Bot scope）、隐私、密钥、审批 | 中 |
| 能力与扩展 | capabilities 40.9K · plugins/* · connectors/* | 技能/MCP 包三档、插件市场、OAuth 连接器 | 中 |
| 模型与智能体 | models 57.8K · providers 53.0K · local-agents/* · computer/* · browser 14.6K | 路由、本地 CLI 智能体、电脑控制、浏览器 | 低（红线/攻击面） |
| 连接与对外 | im/index 145.8K · phone 21.5K · mobile 57.2K · channel 99.4K · feed · api/* | 8 IM、手机配对、远程、外开 API | 低（只做飞书） |
| 界面支撑 | workspace-panel 73.0K · session-controls 48.4K · engine-settings 55.5K · appearance/avatar* | 面板、会话控制、主题、形象 | 中 |

> 规模判断：这是 2–3 人月级别的平台工程，不是「一个聊天框 + 几个 Bot」。

---

## 四、数据模型（实测）

`state.json` 顶层键（`src/host/store.js` 初始化对象，逐字核对）：

```
version · mainBotIds · bots · privateArchives · rooms · agents · sections
capabilities.items · plugins{slots,enabled,offFor,custom,snapshots,sources,knownPrefixes}
exchanges · exchangeTurns · works · closedWorks · pairLoops · workSeq
requests · questions · views · closedCards · closedCardSeqs
prefs · switching · contextParts · revision
```

要点：

- **团队是一个 JSON**：`bots` / `rooms` / `exchanges` / `works` / `requests` 都在里面，靠 `revision` 递增。
- **长消息外置**：`state.json` 里只留前 2,000 字，全文在它投递到的 Session；群消息另有 `ledger/group-<id>.jsonl` 追加文件。
- **聊天本体不在 bot/**：是 DSH Session，落在 `~/.dsh/sessions/`。
- **写锁**：`state.lock`（pid + host + 心跳）。第二个宿主默认**只读**（`bot/read-only`），退出后由另一个接管。
- 其余文件：`chat-index.sqlite`（FTS5）、`usage.sqlite`、`memory/`（bots/groups/team + journal.jsonl + snapshots + archive）、`avatars/`、`secrets.json`、`logs/diagnostics.jsonl`（脱敏）。

---

## 五、运行时（据代码结构与 README，未实测）

1. **每个 Bot = 一个 DSH root Session**，不是独立安装 profile。群聊、后台任务另开 Session。
2. **群聊**：admin-first（管理员先答，`@Name` 叫人）或 all-members（依次发言）；同一条里被 @ 的成员并行开工；无话可说回 `[PASS]`；每个成员在群里有一个**隐藏 Session**，群永不读它的私聊。
3. **回合**：`delivery` 入队 → `turns` 执行 → `handoffs` 交接 → `bot-tasks` 后台跑；`steer` 允许插话；新消息把在跑的回合转后台。
4. **上下文**：不跑 DSH 自带 compaction。回合结束过检查线时，`steward` 用一次小模型调用决策：工作中 → 原地压缩成 checkpoint（交接摘要 + 最近原话）；到停点 → 写交接说明、开新 part。旧 part 进 FTS5，可 `read_own_chat` 检索。
5. **记忆**：三作用域（Bot / 群 / 团队），Markdown 条目 + 每行 `[source: …; added: …]`；回合后**自动 review**（不靠模型记得调用工具）；`journal.jsonl` 记每次变更可撤销；每日 `tidy` 合并归档；prompt 里冻结快照以保前缀缓存。
6. **权限**：每 Bot 三档预设（Read only / Workspace / Full），群可「全员同档」覆盖；**只有人能改**，Bot 不能改。

---

## 六、集成面

- **客户端**：`client.js` 内 `slots.register` 共 **10 处**；从 bundle 中提取到的槽位名包括 `sidebar.brand.mark`、`sidebar.brand.name`、`sidebar.footer.action`、`sidebar.workspaces`、`sidebar.settings`、`sidebar.left.toggle`、`sidebar.toggle.badge`、`sideBar.background`。
- **宿主 HTTP**：`POST /api/bot` + `GET /api/bot/feed`（README Layout 明确）。
- **外部 API**：`127.0.0.1:8788`，同一端口提供 CLI、OpenAI 兼容 HTTP、Streamable HTTP MCP 三种形态（README，未实测）。
- **扩展**：技能/MCP 包三档 `always / catalog / off`；插件带 consent、content-hash、kill-list、tiers。

---

## 七、能力清单（它有什么）

长驻 Bot（名字/角色/指令/模型/思考级别/文件夹/权限/形象）· 群聊（@、并行、PASS、群目标）· 三作用域记忆 · 上下文压缩与全文检索 · 搜索/抓取 provider · Bot 浏览器（每 Bot 独立分区、DOM 读取、cookie 导入）· 电脑控制 · 邮箱/OAuth 连接器 · 8 个 IM（微信/飞书/钉钉/企微/QQ/Telegram/Discord/Slack）· 本地 ACP CLI（Claude/Codex）· 手机与浏览器远程（Noise IK 配对）· 外部 API · 用量统计 · 自更新 · 8 语言 · 主题与 20 个 3D 角色 · 技能市场与插件 SDK。

---

## 八、可借鉴（行为与契约层）

1. **一 Bot 一 root Session** —— 我们已是同一路线，验证了方向。
2. **state.json 与 ledger 分离**：长文本外置、只留摘要；群消息追加式 jsonl。我们目前把消息全塞 `bots.json`，消息一多会拖慢。
3. **home-lock 只读语义**：第二宿主只读、不抢写。我们两个实例同时跑时正缺这道闸。
4. **steward 三段式**：checkpoint / handoff + 新 part / 全文索引。比「粗暴摘要」稳，值得抄结构（不抄实现）。
5. **记忆三作用域 + journal + 自动 review + 每日 tidy**：把「记忆」做成有审计、可撤销的资产，而不是聊天记录。
6. **群聊两种模式 + `[PASS]` + 每成员隐藏 Session**：`[PASS]` 我们已有，隐藏 Session 与模式切换没有。
7. **能力三档 always / catalog / off**：我们的 pack 可以借这个「按需加载一行索引」的思路，避免 prompt 膨胀。
8. **权限只由人设、Bot 不能改**：我们 tool-gate 方向一致，但缺「群级统一覆盖」。
9. **单端口三形态外部 API**（CLI/OpenAI/MCP）：将来对客户开放时的现成范式。
10. **诊断日志脱敏后落盘**：`logs/diagnostics.jsonl`，出错可回传。我们 audit.jsonl 只记动作，缺错误面。

---

## 九、不可借鉴（红线或代价）

| 项 | 原因 |
|---|---|
| 4.9 MB 单 bundle + 75 模块一次性 install | 启动、调试、升级成本高；我们保持小模块按需装 |
| 8 个 IM 全量适配（im/index.js 145.8 KB） | 我们只做飞书，其余等有客户再说 |
| 4.10 MB 美术资产（3D 角色） | 版权独立、体积大，不做 |
| 第三方模型聚合路由与账号体系 | 撞「官方直连」红线（D002） |
| 邮箱/OAuth 连接器、电脑控制 | 攻击面大，暂不做 |
| 逐行搬实现 | 相似度门禁不允许（基线 0.82%、最长 ≤23 token） |

---

## 十、差距矩阵与 v1.1 建议

| 能力 | ds-bot | 我们 | 差距 | 优先级 |
|---|---|---|---|---|
| 长期记忆 | 三作用域 + 审计 | 无 | 大 | **P0** |
| 群聊模式 | admin-first / all-members + 隐藏 Session | 基础 @ 路由 | 中 | P1 |
| 上下文压缩 | steward + 新 part + FTS5 | 无 | 大 | **P1** |
| 飞书 IM | 8 平台 | 0 | 大 | P2 |
| 富媒体/浏览器 | 强 | 无 | 大 | P2 |
| 外部 API | 单端口三形态 | 无 | 中 | P3 |
| 用量/更新 | 有 | 无 | 小 | P3 |

**建议只做两件**：① 长期记忆（先 Bot + 团队两作用域，不做群）；② steward-lite（超窗压成 checkpoint，不做新 part 与 FTS5）。
理由：这两件直接决定「能不能天天用」，且不引入任何第三方依赖。

---

## 十一、未核 / 边界（NOT_RUN）

- **未运行** ds-bot：所有运行时行为描述来自代码结构与 README，不是实测。
- 客户端源码不随包发布（只有 bundle），UI 细节无法逐文件核对。
- `chat-index.sqlite` / `usage.sqlite` 的 schema 未拆。
- 0.5.12（鱼鱼分发版）与 0.4.3 的差异未核（本机无 0.5.12）。
- 各 IM 协议实现细节未拆（只确认目录与 README 声明的 8 平台）。

---

## 十二、证据索引

- 文件数/大小/模块数：2026-12-03 17:45 实测（`src/host` 202 文件、`MODULES` 75、client.js 4,896,505 B）。
- 入口与 inject：`src/host/entry.js`。
- state 顶层键：`src/host/store.js` 初始化对象。
- 挂载点：`cordis.patch.yml`。
- 槽位：`client.js` 内 `slots.register` 10 处（字符串提取）。
- 相似度基线（我方 vs ds-bot）：8-gram 0.82%，最长连续 ≤23 token（2026-12-03 审计）。
