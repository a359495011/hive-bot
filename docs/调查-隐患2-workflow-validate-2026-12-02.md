# 隐患 2 现状材料：hive_workflow_validate 的白名单投影

- 采样时刻：2026-12-02 20:41–20:47 +08:00
- 采集人：FDE 总控（lead）
- 边界：只读（读源码 / 调工具 / 读 git），未改任何代码或配置
- 设备事实：安装版 `index.js` 与仓库 `D:\deepseekH\hive-bot\index.js` 同 sha256
  `7AAB4CABD1D84827E63317566C785DEBB79C1EB3CC5841F683E1FE445E2D3099`（同 b1d7efd 内容）

---

## 一、`hive_workflow_validate` 现在的返回结构原文

### 1）合法 YAML（两个节点，on_fail: abort）→ **整个调用失败**

```
Error: tool "hive_workflow_validate" returned invalid output: "value.nodeCount" is not a declared property (additionalProperties: false); "value.onFail" is not a declared property (additionalProperties: false)
```

### 2）不可解析 YAML（制表符缩进）→ **正常返回四字段**

```json
{
  "ok": false,
  "errors": ["YAML 解析失败：缩进请用空格，不要用制表符"],
  "warnings": [],
  "order": []
}
```

### 3）说明

- 差别只在一处：`src/host/workflow.js:394-405` 的 `validate()` 在**解析失败**时返回四字段对象（无 `definition`）；
  一旦 YAML 能解析，返回对象**总带 `definition`**（连校验不通过也带，见 `workflow.js:402-404`）。
- `index.js:1423-1424` 据此补两个键：

  ```js
  const detail = result.definition === undefined ? {} : { nodeCount: result.definition.nodes.length, onFail: result.definition.onFail }
  return { ok: result.ok, errors: result.errors, warnings: result.warnings, order: result.order, ...detail }
  ```

- 所以：**只要 YAML 能解析，`nodeCount`/`onFail` 必然出现 → 必然被 schema 判违规 → 工具必然报错**。
  不是偶发、不是数据相关，是 100% 触发（第 5 次复现与此一致）。

---

## 二、schema 里已声明字段白名单

`index.js:1408-1418`（`output.schema`，闭合对象）：

| 字段 | 类型 | required | 实际生产方是否返回 |
|---|---|---|---|
| `ok` | boolean | 是 | 是 |
| `errors` | string[] | 是 | 是 |
| `warnings` | string[] | 是 | 是 |
| `order` | string[] | 是 | 是 |
| `nodeCount` | — **未声明** | — | 是（有 definition 时） |
| `onFail` | — **未声明** | — | 是（有 definition 时） |

`additionalProperties: false`（`index.js:1411`）→ 未声明的两个键 = 违规。

对照同文件其它三个工作流工具（说明不是框架问题，是本工具 schema 漏写）：

- `hive_workflow_create`：`index.js:1436-1442` 声明 `name/nodeCount/order`，**含 nodeCount**。
- `hive_workflow_run`：`index.js:1460-1466` 声明 `runId/name/nodeCount`，**含 nodeCount**。
- `hive_workflow_status`：`index.js:1585-1590` 声明 `runId/name/state/onFail/nodes/failed/nodeCount`，**含 onFail、nodeCount**。

即：`nodeCount`/`onFail` 在别处都是正式契约字段，唯独 validate 的 schema 没写。

---

## 三、消费这个返回值的所有调用点

| 层 | 位置 | 怎么消费 | 后果 |
|---|---|---|---|
| 1. 生产方 | `index.js:1422-1424` | 拼 `detail` 并展开 | 多出两个键，是源头 |
| 2. Harness 输出校验（**唯一失败点**） | 打包在 `D:\deepseek\resources\app.asar` 内；错误类型 `ToolOutputError`（`contracts.js`），由 tool executor 在返回模型前调用 `validateJsonSchemaValue`，文案 `tool "<name>" returned invalid output: …` | 按 `output.schema` **校验并抛错**，不是静默裁剪 | 整次调用失败，模型拿不到任何字段（连 `ok/errors` 也拿不到） |
| 3. `render`（`textRender`） | `index.js:45`，被 `index.js:1419` 引用 | `JSON.stringify(value)` | **永远到不了**：校验先抛错，render 不执行 |
| 4. 模型 / 上层 Agent | 工具消费者 | 拿 `{ok, errors, warnings, order}` | 拿不到；只看到 `Error:` 一行 |
| 5. 内部直接调用（绕过工具 schema） | `pack.js:83-89` 经 `deps.validateWorkflow`；`workflow.js:409/438` 内部 `this.validate` | 直接读 `result.definition.nodes` | **不受影响**（这是为什么导入校验照常工作，容易被误判成"工具没问题"） |
| 6. GUI 客户端 | `client.js` 内 grep `workflow_validate`/`nodeCount`/`onFail` | 无命中 | 不消费 |
| 7. 自测脚本 | `tools/workflow-selftest.mjs:82` | 读 `normalized.definition.nodes.length` | 不经过工具，不受影响 |

**结论：** 这不只是"字段被投影掉"，而是**闭合 schema 校验直接把整个工具调用判失败**。
所以修法要定的是「契约以谁为准」，不是「补个 render」。

---

## 四、溯源（严重度判断用）

- 引入提交：`1f27295 2026-12-01 19:24:52 +0800 feat(workflow): stage 3 orchestration - yaml dag, cycle check, on_fail policies, 6 tools`
  —— 在方案 B（今天锁 commit）之前就存在，**不是 B 单引入的回归**。
- 影响面：任何"能解析"的 YAML 都会失败；也就是说该工具目前对**所有正常输入不可用**，只在 YAML 解析失败时"碰巧"可用（返回的正是四字段）。

## 五、未定位到行号的部分（如实标注）

- Harness 校验器本体在 `app.asar` 打包产物里，**没有可引用的源码 file:line**；
  只能给出：模块（`@deepseek-ai/dsh` 工具执行链）、错误类 `ToolOutputError`、校验函数名 `validateJsonSchemaValue`、报错模板原文。
- `D:\deepseekH\dsh` 虽同属 DSH 仓库，但 grep 无该报错文案 —— 与运行版本不同源，**不能拿它当依据**，标 `NOT_RUN`。

## 六、给主人的决策点（我不动手，只列）

1. 契约以哪边为准：① schema 补 `nodeCount`/`onFail`（最小改动，保持既有输出）② 删 `detail`（回到四字段，行为最保守）③ 改成 `definitionSummary: {nodeCount, onFail}`（语义更清楚，但动契约）。
2. 是否需要区分「校验失败」与「工具不可用」——当前两者在模型侧都表现为 `Error:`，容易被读成 YAML 写错。
3. 改哪个仓库：hive-bot 的 `index.js`（安装版与仓库同 sha，改完要重走三关 + 重锁 sha）。

---

## 七、定性更新（2026-12-02 20:46，主人定稿）

- **修复位置**：注册层 `output.schema` 补 `nodeCount` / `onFail`（**optional，不 required**），不裁数据、不改业务逻辑。
- **根因（两条）**：
  1. `output.schema.properties` 漏写两个实际返回的键；
  2. 自测只测内部函数（`tools/workflow-selftest.mjs:82`），不跨 `defineTool` 的输出契约层，所以漏写从 2026-12-01 起一直没被测出。
- **硬约束（写进方案，不许省）**：两键必须 optional。依据 `src/host/workflow.js:145-154`——「顶层不是映射 / 解析失败」时 `definition: undefined`，两键不存在；写必填会把唯一能正常返回的路径打坏。
- **边界**：本单只改 `hive_workflow_validate`；审计只出只读清单、命中项另开单。
- **新发现（待立项，不碰）**：「校验失败」与「工具不可用」在模型侧无法区分（都表现为 `Error:`），本单不处理。
- 执行剧本见：[方案-隐患2-修复位置-2026-12-02.md](方案-隐患2-修复位置-2026-12-02.md) 第七节。
