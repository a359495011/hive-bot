# Hive 引擎验收 v1 ｜ L2 流程有机体毕业标准

> 日期：2026-12-02
> 定位锚点：L2 流程有机体，今年做透；L3 只埋接口不投主力；L4 只写北极星。
> 用途：本文是引擎是否「冻住」的唯一判据。全文绿 = L2 毕业 = 才允许动治理层。

---

## 0. 定位：四层，只锚一层

| 定位 | 一句话 | 现状 | 今年投入 |
|---|---|---|---|
| L1 工具 | 帮我干活 | 执行岗 Bot 未建 | 不作为锚 |
| **L2 流程** | **按我的规矩自动跑** | **DAG + 审批 + 复盘，骨架约 60%** | **← 锚点，做透** |
| L3 有机体 | 越用越聪明 | 缺 knowledge + 反馈闭环，只有雏形 | 只埋接口（3 件零成本） |
| L4 自治体 | 自己定目标调资源 | 主脑仍是人 | 只写北极星，不实现 |

**北极星（防跑偏的锚，不是待办）**
> 当主脑能自己读一份新业务需求、自己输出 YAML 草案、自己判断缺哪个岗时，Hive 才算摸到 L4 的门。前置：L3 跑通。L3 没通，画出来的 DAG 是幻觉。

---

## 1. L2 完成态：三条，全绿才算毕业

1. **核心业务流（获客选题）从触发到归档全程零人工搬运**——审批除外，但审批必须有超时与通知（`sendMessageToMaster`）。
2. **六项故障注入测试全绿**，其中第 2 项（不谎报完成）与第 6 项（沉淀可反查）是硬命门，红一项即不毕业。
3. **每单产出的知识条目带 `owner` + `provenance`，且至少被下一次检索真实引用一次**。

> 三条未全绿之前：不建真实执行 Bot、不写长版说明书、不动治理层。

---

## 2. 六项故障注入测试

| # | 测的是 | 操作 | 判据 | AGI 意义 |
|---|---|---|---|---|
| 1 | 失败不污染整图 | 某节点 Bot 置离线后起跑，`on_fail: retry / max_retries: 3` | 新 `messageId` 重投，`attempts=2/3`；成功则 `succeeded`；`abort` 时其余节点 `canceled` 且带 `aborted-by` | 单点故障可隔离 |
| 2 | **重启语义保真（命门）** | 跑到 B 节点时重启宿主 | 该轮 `interrupted`，节点 `canceled`，**严禁** `succeeded`；重启后数据完整恢复 | 不失忆，也不假装成功 |
| 3 | 节点不被合并吃掉 | 工作流节点 + 5 条群消息混投 | `noMerge` 生效，task key 不丢，运行器等得到终态 | 长任务不被调度优化碾碎 |
| 4 | 在途消息不静默消失 | 投消息后立刻销毁 Bot | 落 `failed`/`orphan`，原文与 `messageId` 可见 | 可观测性底线 |
| 5 | 插话与拒批 | 长任务中 `steer()`；等待期取消节点 | steer 生效不破「回合边界」；pre-step 能拒批 | 人机协同最小粒度 |
| 6 | **产出可沉淀（命门）** | 跑完一单手工触发沉淀 | 产出 `rule` 并落盘，`source_run` 可反查 | 越用越聪明的第一根线 |

**顺序**：1→5 连跑治地基 → 第 6 项单独做，且连 `owner` / `provenance` 一起落。

---

## 3. 第 6 项：rule schema 定死

```yaml
rule:
  id: rule_xxx
  industry: "女装"                # 域标记，供阶段5跨行业检索；不许为空
  scene: "女装夏款上新"
  role: "卖点炼金师岗"            # 产出角色（能力级，不是具体 Bot 名）
  phase: A                        # A=单域跑透 / B=多域抽象，对应五阶段路线
  hook_pattern: "痛点反问 + 数字对比"
  owner: 卖点炼金师岗             # 不许为空，自动生成的也要指到岗
  lifecycle: draft                # draft → validated → deprecated
  provenance:
    source_run: r_abc123          # 必须可反查，查不到即脏数据
    derived_from: [rule_yyy]      # 无则空数组
    approved_by: null             # validated 时填主公
  confidence: draft
  result: null                    # v2 接真实数据后回填
```

四条硬规则：
1. `owner` 不许为空，自动生成的也要指到岗。
2. `provenance.source_run` 必须可反查，查不到拒绝入库。
3. 无 owner 或 provenance 断裂的规则，检索层不得召回（污染隔离）。
4. `industry` / `role` / `phase` 四个字段（含 `owner`）为 `docs/EVOLUTION-DIRECTION.md` 第 6 项前的强制字段，**现在加零成本，晚补要返工改全库**。

---

## 4. L3 接口预留：只做三件零成本的事

1. 第 6 项落盘带 `owner` + `provenance`（已并入 schema）。
2. 审批 `reason` 枚举预留 `auto-approve-candidate`（只加字段，不实现）。
3. 节点输出统一单一口径 `run.nodes[id].output`，L3 检索层只认这一处。

---

## 5. 顺序铁律（违反即返工）

```
引擎 1-5 全绿 → 第 6 项 knowledge（连带 owner + provenance）→ 审批改绑 policy → 写 decision_authority 权责表
```

引擎没冻住，不许碰治理层：不建真实执行 Bot、不写长版说明书、不改审批模型、不设计权责表。

---

## 附录 A：治理层四项（登记待办，今年不设计）

| # | 修正 | 与现有文档的冲突 |
|---|---|---|
| A1 | 审批绑人 → 绑 policy | **与 yefeng V1.2 总纲 S06/S10/S14 三个「必过闸」冲突**，改时须同步修订，否则两套文档打架 |
| A2 | 说明书 → YAML 契约 | 现有岗位文档为自然语言，引擎读不懂 |
| A3 | 资产 → 有主 | rule 带 `owner` + `lifecycle` |
| A4 | 决策 → 有权责表 | `decision_authority`: 纯自动 / 人机合判 / 纯人工 |

### A1 落地口径（实施时按此）

`auto_approve` **只允许**「零成本、零对外、可回滚」：
- ✅ 格式校验、内部选题池扩充、素材分类
- ❌ 对外发布、预算投放、合规红线 —— **永远 `require_human`，不给 policy 开口子**

L2 阶段默认人工，策略只做白名单自动放行。先人工后自动，不能先自动后补规则。

---

## 附录 B：北极星待办（今年不碰，只记）

- 主脑读需求 → 输出 YAML 草案 → 主公审 → 引擎跑（前置：L3 跑通）
- 动态生成工作流
- 反馈回灌（`rule.result` 写回真实数据，属 v2）

---

## 附录 C：环境与责任边界

- 六项测试**只能在装有 DSH 的开发宿主上跑**；云端沙箱无 DSH、无源码，跑不了也贴不出日志。
- 军师可做：判据清单、契约设计、文档与 schema、结果判红绿。
- 主公必做：真宿主执行、贴原始 JSON、决定是否毕业。

### `sendMessageToMaster` 契约（测试绿后接）

```js
sendMessageToMaster({
  runId, nodeId, nodeTitle,
  reason,          // approval-required | gate-blocked | conflict | timeout | auto-approve-candidate(预留)
  upstreamCost,    // { tokens, calls, ms }
  downstreamPlan,  // [{ id, bot, estTokens }]
  options,         // ['approve','reject','resume','abort']
  contextRef       // run.nodes[id].output 的引用，不塞全文
})
```

群消息只放摘要 + 四选项语义，全文不进群（防 token 二次爆炸，正好会被成本门禁拦）。

---

## 附录 D：与 EVOLUTION-DIRECTION.md 的编号对照

| 编号 | 项 | 本轮（方向文档第四节）是否跑 |
|---|---|---|
| 1 | 失败不污染整图 | 未列入本轮清单 |
| 2 | 重启语义保真 | ✅ 最高优先级红线 |
| 3 | 节点不被合并吃掉 | 未列入本轮清单 |
| 4 | 在途消息不静默消失 | ✅ |
| 5 | 插话与拒批 | ✅ |
| 6 | 产出可沉淀 | 标红，能力未实现，不动代码 |

本文第 3 节 schema 已按 `docs/EVOLUTION-DIRECTION.md` 要求补 `industry` / `role` 两字段，并增 `phase` 字段对应五阶段路线。
