# Hive 工作流编排（`.hive-workflow.yml` v0）

状态：2026-12-01　代码已实现，**未安装**（等一次写权限 + 重启宿主）
入口：`hive_workflow_validate` / `create` / `run` / `status` / `list` / `cancel`

---

## 一、它解决什么

编排层原本只解决「一条消息该给谁、什么时候进回合」。工作流解决的是**多步任务谁接谁**：
A 做完才轮到 B 和 C，B、C 都完成才轮到 D。这是对标清单里我方唯一完全空白的一项。

三条取舍先定死：

1. **节点级图，不是消息级图**。一个节点 = 某个 Bot 的一轮工作；边是 `after` 依赖，不是消息流向。消息流仍归 `TurnQueue`。
2. **工作流不自己投递**。节点就绪只调 `queue.enqueue`，出队、单飞、三档优先级、老化、节流、超时全部沿用队列已验收的语义。工作流只决定「什么时候派谁」。
3. **失败只看队列层**。DSH 一次回合没有成功/失败信号，我们能确定判死的只有 `unreachable` / `stalled` / `discarded` / 投递失败。所以节点的 `failed` 意思是「这条活没送到，或送到后没人消费」，**不代表模型输出的内容不合格**。

---

## 二、文件格式

```yaml
version: 0
name: 内容流水线
on_fail: abort          # abort / skip / retry，默认 abort
max_retries: 3          # 仅 on_fail: retry 时用

nodes:
  - id: research        # 必填，同文件内唯一
    bot: 研究员          # 必填，Bot 名字或 id
    prompt: |           # 必填，这一轮要它做什么
      先做资料收集。
      输出三条要点。
    priority: foreground # 可选，foreground / interactive（默认）/ background
    on_fail: skip       # 可选，覆盖整轮的 on_fail

  - id: draft
    bot: 写手
    after: [research]   # 可选，前置节点；数组或 "a, b"
    prompt: 根据要点写一版初稿。

  - id: review
    bot: 审稿
    after: [draft]
    prompt: 逐条挑毛病，别客套。
```

解析器是我们自己写的 YAML 子集（`src/host/workflow-yaml.js`），零第三方依赖。
支持的写法：块映射、块序列、`- key: value` 展开、行内数组、引号字符串、`|` 与 `>` 块标量、`#` 注释。
不支持：锚点/别名、多文档、`{}` 流式映射、制表符缩进。块标量里以 `#` 开头的行会被当注释丢掉。

---

## 三、建图校验（`hive_workflow_validate`）

写进 `validateDefinition`，运行与保存都会先过一遍：

| 检查 | 结果 |
|---|---|
| `version` 不是 0 | 拒绝 |
| 节点缺 `id` / `bot` / `prompt` | 拒绝 |
| 节点 `id` 重复 | 拒绝 |
| `after` 指向不存在的节点、或依赖自己 | 拒绝 |
| `bot` 在当前团队里找不到 | 拒绝 |
| 依赖成环 | 拒绝，并报出具体环路径（`a → b → a`） |
| 节点既无前置也无下游（且不止一个节点） | **警告**，不拒绝（并行 DAG 合法，但多半是漏写 `after`） |

`on_fail` 只接受 `abort` / `skip` / `retry`；`priority` 只接受三档；非法值都在校验期被拒，不会带进运行时。

---

## 四、失败策略

| 策略 | 行为 |
|---|---|
| `abort` | 任一节点失败 → 整轮 `failed`，未开始/未完成的节点全部 `canceled`（原因记 `aborted-by: <节点>`） |
| `skip` | 失败节点标 `failed`，**它的直接与间接下游**标 `skipped`，其它分支继续跑；跑完整轮判 `failed` 并列出失败节点 |
| `retry` | 同一节点重新派发，最多 `max_retries` 次；仍失败则按 `abort` 收场 |

`retry` 换新的 `messageId`（`wf-<runId>-<nodeId>-<attempt>`），所以不会撞上幂等键。
节点级 `on_fail` 优先于整轮设置。

---

## 五、状态机

节点六态：

```
pending ──就绪──→ running ──队列 settled──→ settled
                     │
                     ├─ 队列 failed/unreachable/stalled/discarded ──→ failed
                     └─ 上游失败（skip 策略）→ skipped
未开始就被中止 → canceled
```

整轮五态：`running` / `succeeded`（全部 settled）/ `failed`（有 failed 或 skipped）/ `canceled` / `interrupted`（宿主中途退出）。

`interrupted` 是重启语义：跑到一半的运行**不能续跑**（消息已进 orphan 池），只能查历史。要重跑就再 `hive_workflow_run` 一次。

---

## 六、与队列的三处接缝（都做了显式处理，别拆）

1. **禁止合并**：工作流节点带 `noMerge: true`，`mergeIfBacklogged` 会跳过它们。否则节点被合并后 task key 消失，运行器永远等不到终态。
2. **三处查任务**：`findTask` 会依次查 `state.queue`（活）→ `state.history`（终态流水）→ `state.orphans`（残留）。只查一处会在 prune 之后瞎掉。
3. **历史裁剪的上限**：`history` 只保留 500 条，被裁掉的节点会显示 `taskState: unknown`，**不会**被当成成功。

---

## 七、限制（写清楚，免得当成 bug）

- **打断不了回合**。`hive_workflow_cancel` 只停止派发新节点，已经在跑的 Bot 不会停（DSH 没有回合内中断，与 `STRATEGY.md` 第六节一致）。
- 节点完成 = 那一轮跑完，**不是内容合格**。要判内容，得靠人、靠群聊复核节点、或后面阶段 5 的知识沉淀。
- 一个节点只对应一个 Bot 一轮；要「同一个 Bot 连做两步」，就写两个节点、第二个 `after` 第一个。

---

## 八、验收清单（装好之后跑，一项一条证据）

| # | 用例 | 判据 |
|---|---|---|
| W1 | A→B、A→C、B+C→D 四条边 | 起跑只派 A；A settled 后 B、C 同批 running；B 完成但 C 未完成时 D 仍 pending；两者都完成后 D running；全部 settled 后整轮 `succeeded` |
| W2 | A↔B 环 | `hive_workflow_validate` / `run` 直接拒，报出 `a → b → a`，**一条消息都不派** |
| W3 | 节点 failed + `on_fail: abort` | 整轮 `failed`，其余节点 `canceled` |
| W4 | 节点 failed + `on_fail: skip` | 下游 `skipped`，独立分支继续 |
| W5 | `on_fail: retry`，第一次失败 | 重新入队（新 `messageId`），`attempts=2`；成功则整轮 `succeeded` |
| W6 | 同一 Bot 节点 + 普通群消息混跑 | 工作流节点不被 `mergeIfBacklogged` 合并（`noMerge` 生效） |
| W7 | 运行中重启宿主 | 该轮标 `interrupted`，节点 `canceled`，不假装成功 |

前七项里 W1–W5 已在 `tools/workflow-selftest.mjs` 用内存桩跑通（39 项断言）；
W6、W7 要真宿主，属安装后的端到端项。
