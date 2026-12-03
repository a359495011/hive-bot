---
name: hive-bot
description: Use when installing, verifying, or operating a Hive bot team on DeepSeek Harness — installing the plugin, checking hive_hello/queue health, importing or exporting a 编制包 (hive-pack), diagnosing empty replies or stalled deliveries, and following the delivery/acceptance checklist. Loading it grants no permission to change files, the profile, or any Hive state.
---

# Hive 工蜂：安装、验证、运维

Hive 是 DSH 上的长驻 Bot 团队：建 Bot、投消息、群聊、工作流、知识沉淀。
**本技能只讲"怎么装、怎么验、怎么查"，不替用户做决定。**

加载本技能**不授权任何变更**：装插件、导入包、建 Bot、发消息，都要用户明确要求才做。

---

## 一、三个层次，别混

| 层 | 是什么 | 谁提供 |
|---|---|---|
| **引擎** | Hive 插件本身（队列/工作流/审批/知识） | 开发者，一份 |
| **编制包** | `.hive-pack.json`：团队编制 + 工作流 | 按客户选，可换 |
| **数据包** | 客户自己的商品/FAQ | 客户自己 |

引擎里不含任何行业内容。**行业词只应出现在编制包与数据包里。**

---

## 二、安装（一次）

用户给的地址形如 `git+https://github.com/<owner>/hive-bot.git#<sha>`，或本地 tgz。

1. 插件 → 添加插件 → 安装第三方插件 → 粘贴地址 → 安装 → 启用
2. 需要重启时按提示重启
3. 装完验证（见第三节）

**不要只凭"用户贴了链接"就说装好了。** 必须以工具可调用、`hive_hello` 返回 `ok:true` 为准。

---

## 三、验证（装完必做）

按顺序，每步贴真实返回值，不许写"应该没问题"：

1. `hive_hello` → `ok:true` 且 `botCount` 是预期数字
2. `hive_queue_status` → `pending/inflight` 是否有积压
3. `hive_bot_list` → 名字与包内声明一致
4. 若装了包：`hive_team_import`（`dryRun:true`）→ 幂等行为符合预期
5. 0.3.0 起：`hive_audit` → 能看到拦截/配置损坏/面板动作记录；`hive_run_report` → 最近一单的复盘报告

**判据**：任何一项拿不到返回值，就是没装好，不是"稍等一下"。

---

## 四、装编制包

- 先 `hive_team_import` 带 `dryRun:true` 看校验结果
- 再真导（去掉 `dryRun`）
- 校验语义：**Bot 重名 = 硬错误，整包拒绝**（不会覆盖）；群重名计入 skipped
- 导入后核对：Bot 数、群数、工作流数、knowledge 条数

包文件校验（可选，建议）：

```powershell
pwsh -NoProfile -File tools/verify-pack.mjs <pack.json>
pwsh -NoProfile -File tools/check-pack.mjs <pack.json>
```

---

## 五、知识蒸馏（复盘，防知识库变废纸篓）

**只追加不提炼 = 废纸篓。** 同一条经验攒到 5 条、10 条，检索互相重复、prompt 被撑爆。
人类复盘的做法是「合并成一条、旧的归档」，工蜂也必须这么做。

### 触发条件（满足任一就做）

1. 同一个问题/场景的经验累积 **≥ 3 条**（`hive_knowledge_retrieve` 能看出重复）
2. 用户说「复盘」「总结一下」「把这几次的经验归一下」
3. 用户抱怨「你怎么又忘了」「知识库太乱了」
4. 检索结果里出现多条高度相似、只是措辞不同的规则

### 蒸馏动作

1. `hive_knowledge_retrieve` 取出候选（记下它们的 `id`）
2. 自己提炼：多条 → **一条高密度** FAQ / SOP / 工作流条件
   - 保留：判断条件、数字、边界、例外
   - 丢弃：过程叙述、三次实验细节、同义重复、自我说明
3. `hive_knowledge_distill` 写入：
   - `industry` / `scene` / `hookPattern`：提炼后的那一条
   - `fromRuleIds`：被合并的旧规则 id 列表
   - `note`：为什么合并（一句话）
4. 回报：新规则 id、废弃几条、现存有效几条

**软废弃，不硬删**：旧规则标 `supersededBy`，仍可 `hive_knowledge_trace` 反查，只是不再参与检索。
这样"提炼"不会丢证据。

### 判据

> 蒸馏后，同一场景检索**只剩一条**；且这条能独立回答原来那 3 条覆盖的问题。

做不到就别蒸馏——半吊子的合并比不合并更糟。

---

## 六、常见故障（按出现频率）

| 现象 | 原因 | 处置 |
|---|---|---|
| `MISSING_CREDENTIAL` | 当前 profile 没有模型凭据 | 让用户在界面里登录或写入 API Key；**不要替用户读凭据文件** |
| 发消息后 1ms 就 `settled`、无回复 | Bot 会话是空壳/未起来 | 查 `hive_bot_list` 状态与 `hive_queue_status`；这是已知缺陷，如实上报，别粉饰 |
| `orphan > 0` | 重启残留任务 | 用 `hive_queue_orphans` 看原文，再决定 retry 或 discard |
| 插件详情页只有 1 个组件 | 客户端半边未加载 | 先开一个会话看右侧栏；仍无则上报，不要用 CSS 遮挡宿主 |
| 导入被整包拒绝 | 版本/重名/引用/结构四类校验之一 | 把 errors 原文贴给用户，不要"改改再试" |
| 用户说「你怎么忘了」 | 知识没沉淀，或沉淀了但检索不到 | 先 `hive_knowledge_retrieve` 查；查不到就补一条；查到多条重复就**发起一次蒸馏** |
| 用户说「知识库太乱」 | 同场景规则堆叠、互相重复 | 取该场景全部规则 → 合并成 1–2 条 → `hive_knowledge_distill` 废弃旧的 |

**永远不要把"没有报错"当成"功能正常"。**

---

## 七、红线

1. 不 push、不发布、不改 `src/`、不改用户 profile
2. 不读、不复制 `.credentials.yaml`
3. 不把客户数据写进编制包（包只带"怎么干活"）
4. 不承诺"全自动""绝不出错"
5. 失败就贴原始错误并停，不自行绕过

---

## 八、交付验收（给客户前）

### 0.3.0 出厂三件套（随包在 `delivery\`）

| 文件 | 命令 | 判据 |
|---|---|---|
| 自检 | `delivery\自检.ps1`（加 `-ProbeModel` 真发消息） | 全项通过、exit 0 |
| 回滚 | `delivery\回滚.ps1 -Profile <p> -Backup <snap>`，先 `-Snapshot` | 从执行到 `hive_hello` `ok:true` ≤180 秒 |
| 验收清单 | `delivery\客户验收清单.md` | 5 条全「是」才签收 |
| 操作面板 | `delivery\操作面板.ps1` | 开启接单/暂停/导出/复盘四动作可用 |

### 硬判据

- [ ] `hive_hello` botCount 与包内一致
- [ ] `hive_workflow_validate` 四类输入正常（合法/成环/不可解析/空）
- [ ] 真实问答四问通过（含禁区转人工）
- [ ] 越权拦截有审计：`hive_audit` 能查到 `E_TOOL_DENIED`
- [ ] 工作流收尾有复盘报告：`hive_run_report` 能返回 markdown
- [ ] 断网兜底：模型不可用时给固定话术，不沉默、不编

详细文档见仓库 `docs/`：`换机复活手册.md`、`记忆官-SOP.md`、`证据链清单.md`、`出厂-加固与交付验收-2026-12-03.md`。
