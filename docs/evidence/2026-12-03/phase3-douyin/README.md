# 阶段三进阶（深水区）· 多平台复用与知识域验证 · 2026-12-03

> 场景：同一份 `8967 加绒阔腿裤` 数据包，跑第二平台「抖音 15 秒口播」。
> 环境：桌面宿主 0.3.0，端口 51656，知识库 7 条（小红书单已沉淀 1 条）。
> 数据：`assets\示范店铺\工作册-8967.md`（演练数据，不含真实客户信息）。

## 结论

| 项 | 结果 | 证据 |
|---|---|---|
| 一鱼多吃：第二套工作流 | ✅ | `run-mx74jlrh-z8h8`，5 节点、4 次真实模型调用、44.2 秒 |
| DAG 并行 | ✅ | hook / script 同一毫秒唤醒：`1796276323565` |
| 复用小红书规则 | ✅ | 抖音口播 prompt 里出现 `[draft] …（场景：8967小红书获客）` |
| 真实模型输出 | ✅ | 15 秒口播稿（钩子/正文/行动），见下 |
| 新知识资产 | ✅ | `rule-run-mx74jlrh-z8h8-1`（场景 8967抖音口播，draft） |
| 域隔离（工具层） | ✅ | 小红书质检默认调知识工具 → `E_TOOL_DENIED` + 审计 |
| 域隔离（数据层） | ❌ 未实现 | 临时授权后，小红书质检能读到抖音规则；只有 scene 精确过滤，没有调用者域 ACL |
| 蜂后晋升 | ✅ | `rule-run-mx74b9g5-qgwf-1`：draft → validated，带主公审批备注 |

---

## 一、同一份数据，第二套工作流

新建 Bot：`抖音口播`（bot-3767183b，deepseek-v4-pro，allowedTools 0，工作册同为 8967）。
新建群：`8967多平台获客`（group-2f3d95de，4 人）。
新建工作流 `8967抖音口播`：

```
hook  (小红书文案)  ┐
                    ├→ merge (抖音口播) → check (小红书质检) → gate(approval)
script(抖音口播)    ┘
```

hook 与 script 都没有 `after` 依赖 → 并行；两个节点都带：

```yaml
knowledge:
  industry: 女装
  scene: 8967小红书获客
  limit: 3
```

## 二、DAG 并行日志（同一毫秒唤醒）

| 节点 | Bot | 开始 | 结束 | 耗时 | 状态 |
|---|---|---|---|---|---|
| hook | 小红书文案 | **13:38:43.565** | 13:38:51.409 | 7.8s | settled |
| script | 抖音口播 | **13:38:43.565** | 13:39:03.449 | 19.9s | settled |
| merge | 抖音口播 | 13:39:03.449 | 13:39:15.483 | 12.0s | settled |
| check | 小红书质检 | 13:39:15.483 | 13:39:17.494 | 2.0s | settled |
| gate | 人工审批 | — | 13:39:27.796 | — | settled（pass） |

hook 与 script 的 `startedAt` 都是 `1796276323565`，是同一调度 tick 唤醒的两个独立 Bot 会话。

真实模型调用（`model-usage.json`，session 累计）：

| Bot | 配置模型 | 实际 lastUsedModel | inputTokens | outputTokens |
|---|---|---|---|---|
| 抖音口播 | deepseek-v4-pro | deepseek-v4-pro | 7264 | 2355 |
| 小红书文案 | deepseek-v4-pro | deepseek-v4-pro | 7223 | 1391 |
| 小红书质检 | deepseek-flash | deepseek-flash | 7950 | 706 |

## 三、规则复用证据

`knowledge-reuse.json`：`抖音口播` 收到的首条 prompt（191 字）里出现：

```text
【历史规则参考】以下来自往期运行，可借鉴但不要照搬：
- [draft] 降温场景开场 + 加绒/常规二选一 + 高腰垂感显瘦 + 包邮/运费险/7天无理由 + 3标签（场景：8967小红书获客，负责：小红书文案）
```

`containsHistoryRule=true`、`containsXhsScene=true`。这条规则当时还是 `draft`，说明**上一单的 draft 经验已被下一单复用**。

## 四、真实输出：15 秒口播

并行 hook（3 个钩子）：

```text
1. 降温了，还没找到加绒又显瘦的裤子？
2. 加绒的裤子，也能做到高腰垂感显瘦。
3. 腿型不好看，这条阔腿裤修饰一下。
```

并行 script（口播初稿）：

```text
姐妹们，降温了还穿单裤吗？这条闪瘦腿精裤快安排上！高腰显瘦，加绒加厚，垂感好还修饰腿型。现在59块9包邮，还带运费险、七天无理由，点下方赶紧入手！
```

merge 最终稿：

```text
钩子：加绒的裤子，也能做到高腰垂感显瘦。

正文：这条闪瘦腿精裤，高腰显瘦，加绒加厚，垂感好还修饰腿型。

行动：现在59块9包邮，还带运费险、七天无理由，点下方赶紧入手！
```

质检：`本段无风险`。审批 pass。完整见 `douyin-output.md`。

## 五、新知识资产

`knowledge.json` 7 → 8 条，新增：

```json
{
  "id": "rule-run-mx74jlrh-z8h8-1",
  "industry": "女装",
  "scene": "8967抖音口播",
  "owner": "抖音口播",
  "hookPattern": "前3秒反差/痛点钩子 + 15秒三段式(钩子-3卖点-行动) + 口语化收尾",
  "provenance": {
    "sourceRun": "run-mx74jlrh-z8h8",
    "sourceNode": "merge",
    "derivedFrom": ["hook", "script", "merge"]
  },
  "confidence": "draft"
}
```

`sink` 返回：`写入 1 条：rule-run-mx74jlrh-z8h8-1；跳过 0 条`。

## 六、域隔离：工具层通过，数据层失败

### 6.1 默认权限（工具层）

让 `小红书质检` 调 `hive_knowledge_retrieve` 查 `8967抖音口播`，真实回复：

```text
Error: 工具调用被拒：bot=小红书质检(bot-6872c80b) tool=hive_knowledge_retrieve，不在 allowedTools 内（E_TOOL_DENIED）
— state=settled settled=true 1512ms
```

审计落盘（`hive_audit`）：

```json
{"ts":1796276370407,"kind":"tool-deny","code":"E_TOOL_DENIED","botId":"bot-6872c80b","botName":"小红书质检","tool":"hive_knowledge_retrieve","message":"工具调用被拒：bot=小红书质检(bot-6872c80b) tool=hive_knowledge_retrieve，不在 allowedTools 内","hint":"如果这个 Bot 确实需要 hive_knowledge_retrieve，把该工具加进它的 allowedTools；否则不要放开"}
```

### 6.2 临时授权后（数据层）

把 `小红书质检` 的 `allowedTools` 临时改成 `["hive_knowledge_retrieve"]`，再查，真实回复：

```text
找到 1 条：
- [draft] 前3秒反差/痛点钩子 + 15秒三段式(钩子-3卖点-行动) + 口语化收尾（女装 / 8967抖音口播 / 抖音口播）
— state=settled settled=true 2239ms
```

**结论：数据层没有按 Bot 的 domain 隔离。** 只要给了工具，小红书质检就能跨场景读到抖音规则。知识库只按 `industry + scene` 精确过滤，没有“调用者属于哪个域”的 ACL。

这不是通过项，是缺口。修复建议：给 Bot 加 `allowedKnowledgeDomains`，在 `tools/pre-execute` 或知识工具入口按调用者校验；不配即拒绝。测试后已把 `小红书质检.allowedTools` 改回 `[]`。

## 七、蜂后晋升：draft → validated

- 溯源：`✅ rule-run-mx74b9g5-qgwf-1｜来源 run=run-mx74b9g5-qgwf（succeeded）｜产出节点=copy`
- 晋升：`已晋升 rule-run-mx74b9g5-qgwf-1 → validated`
- 审批备注：`主公审批：8967 小红书文案验收通过（工作册依据完整、质检无风险），准予升为已验证规则`
- 时间戳：`promotedAt=1796276382229`
- 晋升后知识库：8 条；抖音规则仍是 `draft`，等下一次审批。

完整 JSON 见 `knowledge-promote-diff.json`、`knowledge-before-promote.json`、`knowledge-after-promote.json`。

## 八、边界

| 项 | 状态 |
|---|---|
| 真实客户数据 | 未用；演练数据包 |
| 两个工作流“同时并发” | 未做；本单是同一数据包的第二套工作流，DAG 内 hook/script 并行 |
| 抖音配图/拍摄 | 未做，只出口播稿 |
| 数据层域隔离 | ❌ 未实现，见第六节 |
| 抖音规则晋升 | 未做，保持 draft |

## 九、证据文件

| 文件 | 内容 |
|---|---|
| `douyin-run.json` | 5 节点状态、并发时间戳、完整输出 |
| `douyin-output.md` | 钩子 / 口播稿 / 质检 |
| `douyin-report.md` | 自动复盘：4 次模型调用、44.2 秒 |
| `model-usage.json` | 三个 Bot 的 lastUsedModel 与 token |
| `knowledge-reuse.json` | prompt 中的历史规则注入 |
| `knowledge-before-promote.json` / `knowledge-after-promote.json` / `knowledge-promote-diff.json` | 7→8 条、draft→validated |
| `isolation-test.md` | 工具层拒绝 + 数据层越界可读的完整记录 |
| `promote-log.md` | 溯源、晋升、状态流转 |
| `team.json` | 抖音口播及复用 Bot 的配置 |
