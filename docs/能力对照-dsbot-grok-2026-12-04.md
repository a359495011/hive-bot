# 能力对照 · ds-bot 与 Grok Bot（2026-12-04）

> 只做结构对照，不反编译、不出对方代码；结论只写「我们怎么做」。
> 对照对象：
> - ds-bot 0.4.3（宿主插件，本机 `node_modules/ds-bot`，Apache-2.0）
> - Grok Bot 1.3.0（`D:\Grok  bot\...\app.asar`，Cursor/Anysphere 商业包，只读结构）

## 一、总表

| 能力 | 对方怎么分层 | 我们现状 | 缺口 | 优先级 | 预估 |
|---|---|---|---|---|---|
| Agent 循环 | Grok：`@anysphere/agent*` 全套（exec/retry/transcript）；ds-bot：turns + 队列 | 队列 + 回合 + 工作流 + claim/租约 | 工具失败重试、超时分级 | 高 | 2 天 |
| 上下文压缩 | ds-bot：steward（switch/compact + checkpoint）；Grok：agent-summarization | steward-lite 测量 + 提示式 checkpoint（默认关） | 真实长对话验证 | 高 | 1 天 |
| 工具与权限 | ds-bot：allowedTools + secrets + privacy；Grok：shell-exec/mcp + 审批 | allowedTools/allowedData/allowedSecrets + 复核三态 | 审批 UI、密钥卡片 | 高 | 3 天 |
| UI 组件 | ds-bot：slots + React 面板；Grok：@anysphere/ui | client.js 手写面板 + ui.html 工作台 | 角色大厅、组件化 | 中 | 2 天 |
| 语音 | Grok：voice-call-harness；ds-bot：无 | 无 | 全部 | 高 | 3 天 |
| 升级/回滚 | Grok：Electron 自动更新；ds-bot：手动 | 手动 pin + 重装 | 自动更新 + 回滚 | 高 | 3 天 |
| 数据存储 | ds-bot：SQLite 五表；Grok：本地 KV + 云同步 | JSON + append-only 账本 | 无需改 | — | — |
| 记忆 | ds-bot：多作用域 + review + tidy；Grok：memory-stores | 两作用域 + 测量 | review 真写、tidy | 中 | 3 天 |

## 二、五项细看

### 1. Agent 循环与重试
- **对方**：把「执行/重试/转录」拆成独立模块，失败按类型分流。
- **我们**：`turn-queue` 有 attempts/终态守卫，但**没有按失败类型决定重试策略**。
- **我们怎么做**：先加失败分类枚举（网络/超时/工具拒绝/模型拒答），再按类决定「重试 / 换路由 / 转人」。

### 2. 上下文压缩
- **对方**：ds-bot 二选一决策（switch/compact），Grok 专门摘要模块。
- **我们**：测量已有（rounds/chars/bytes），checkpoint 生成已有但默认关。
- **我们怎么做**：先跑一周真实数据，再开 `HIVE_STEWARD=1`；阈值用字节预算，不用字符。

### 3. 工具与权限
- **对方**：工具白名单 + 密钥卡片 + 私有 Bot 隔离 + 审批。
- **我们**：白名单、数据范围、密钥存储/脱敏/作用域、复核三态都有；缺**人可见的入口**。
- **我们怎么做**：审批面板（待批列表 + 一键通过/驳回）、密钥卡片（只在自己的聊天弹）。

### 4. UI 结构
- **对方**：ds-bot 用槽位插进宿主；Grok 用自家组件库。
- **我们**：手写面板 + 独立 HTML 工作台，两者风格不统一。
- **我们怎么做**：先统一「角色大厅」首屏，再抽公共卡片组件。

### 5. 语音
- **对方**：Grok 有通话链路；我们完全没有。
- **我们怎么做**：先做「按住说话 → 本地转写 → 发到群里」，用 whisper.cpp/FunASR，**不上传音频**。

## 三、结论：我们不走它们的路

| 它们 | 我们 |
|---|---|
| 争「多平台、多模型、云同步」 | 争「本地、可离线、可交付」 |
| 功能堆叠 | 交付底线（安装自检、换机、回滚） |
| 云账号体系 | 数据不出机 |

## 四、下一步顺序

1. **语音输入 MVP**（宝妈刚需，且是唯一完全空白的能力）
2. **审批 UI**（B 端信任入口，后端已就绪）
3. **升级与回滚**（不发这个，盒子就是一次性消耗品）
4. 角色大厅（门面，最后打磨）
5. 记忆 review 真写（等一周测量数据）
