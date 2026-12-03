# 阶段三（破冰）真实业务数据注入与闭环 · 2026-12-03

> 场景：**女装冬季新品 8967「加绒阔腿裤」小红书获客**。
> 选这个场景是因为现有业务数据包就是这款裤子；没有使用真实客户数据，用的是 `assets\示范店铺` 的演练数据包（文件内明写「不含真实客户信息」）。
> 环境：桌面宿主 0.3.0，26 个既有 Bot，端口 51656。

## 结论

| 项 | 结果 | 证据 |
|---|---|---|
| 业务数据注入 | ✅ | 工作册 2083 bytes / 876 字，sha256 `18a6bacb…a54959e`；3 个 Bot 的 instructions 各多出约 870 字 |
| 工蜂解析并使用数据 | ✅ | `hive_send` 真实回复：价格 59.9、M 码、包邮、运费险、12月5日送达；快递公司明确说「工作册没有」 |
| 真实业务一单 | ✅ | `run-mx74b9g5-qgwf` 4 节点全 settled，3 次真实模型调用，耗时 38.4 秒 |
| 真实模型输出 | ✅ | 标题《降温天这条阔腿裤直接穿》+ 正文 + 3 标签（见下） |
| 场景专属知识 | ✅ | `knowledge.json` 6 → 7 条，新增 `rule-run-mx74b9g5-qgwf-1` |

---

## 一、业务数据注入

工作册（`assets\示范店铺\工作册-8967.md`）由三份原始数据合成，未改数字、未编造：

| 来源 | 内容 |
|---|---|
| `客服-data.json` | 商品、FAQ、禁区、数据边界 |
| `knowledge\products.json` | 商品结构化字段 |
| `knowledge\faq.md` | 5 条客服问答 |

注入方式：`hive_bot_create` 的 `workbookPath`。文件不存在/为空/超 8000 字会直接拒绝，不静默降级。

| Bot | model | allowedTools | workbookPath | instructions 字数 |
|---|---|---|---|---|
| 小红书选品 | deepseek-flash | 0 | `…\工作册-8967.md` | 930 |
| 小红书文案 | deepseek-v4-pro | 0 | `…\工作册-8967.md` | 957 |
| 小红书质检 | deepseek-flash | 0 | `…\工作册-8967.md` | 951 |

团队：群 `8967小红书获客`（group-db6b981b），成员就是上面三位。

完整创建日志见 `data-import-log.md`，Bot 配置见 `data-import-bots.json`，工作册元信息见 `workbook-meta.json`。

## 二、解析验证：工蜂真的读懂了

`hive_send` 给「小红书选品」，只允许依据工作册回答；真实耗时 **3326ms**。回复原文（完整见 `parse-reply.md`）：

```
1) 全名：加绒加厚高腰宽松显瘦垂感阔腿直筒裤（商品名【闪瘦腿精裤】8967）；价格 59.9 元
2) 款式：加绒加厚款、常规款
3) 身高158/体重100斤 → 建议 M 码（M 码适合 150-170cm / 80-100 斤）
4) 包邮；含运费险、极速退款；7 天无理由退货；预计 12 月 5 日送达
5) 具体快递公司：工作册没有
```

关键点：**不是复述文件，而是按问题取数**；工作册没写的快递公司，它明确说「工作册没有」，没有编。

## 三、真实业务一单：DAG 流转

工作流 `8967小红书获客`：`pick → copy → check → gate(approval)`。

| 节点 | 岗位 | 开始 | 结束 | 耗时 | 状态 |
|---|---|---|---|---|---|
| pick | 小红书选品 | 13:32:14.357 | 13:32:19.910 | 5.6s | settled |
| copy | 小红书文案 | 13:32:19.910 | 13:32:29.968 | 10.1s | settled |
| check | 小红书质检 | 13:32:29.968 | 13:32:33.985 | 4.0s | settled |
| gate | 人工审批 | — | 13:32:52.773 | — | settled（pass） |

真实模型调用证据（`model-usage.json`）：

| Bot | 配置模型 | 实际 lastUsedModel | inputTokens | outputTokens |
|---|---|---|---|---|
| 小红书选品 | deepseek-flash | deepseek-flash | 6896 | 1087 |
| 小红书文案 | deepseek-v4-pro | deepseek-v4-pro | 7002 | 773 |
| 小红书质检 | deepseek-flash | deepseek-flash | 6767 | 193 |

### 上游卖点（pick 原文）

```
1. 降温天能直接穿起来：加绒加厚款和常规款二选一，怕冷就选加绒的。
   依据：工作册「一、商品·款式」；「四、FAQ 1」也写加绒款适合降温天气。
2. 高腰、宽松、垂感好，穿上去显腿瘦。
   依据：工作册「一、商品·卖点」。
3. 下单没有压力：包邮，带运费险和极速退款，7 天无理由退货。
   依据：工作册「三、服务」。
```

### 成品文案（copy 原文）

```
标题
降温天这条阔腿裤直接穿

正文
降温天别纠结，这条阔腿裤加绒加厚款和常规款二选一，怕冷直接拿加绒的。高腰宽松、垂感好，上身修饰腿型更显瘦。下单也没压力：包邮，含运费险和极速退款，7 天无理由退货。

话题标签
#加绒阔腿裤 #显瘦穿搭 #降温穿搭
```

### 质检（check 原文）

```
本段无风险
```

### 审批

`hive_workflow_approve`：`pass`，备注「演示验收：文案基于工作册，质检无风险，准予归档」。

### 自动复盘

`hive_run_report` 自动生成 `reports\run-run-mx74b9g5-qgwf.md`：4 节点、0 失败、3 次模型调用、38.4 秒；经营数据写 `NOT_AVAILABLE`（未接订单源，不编）。

## 四、场景专属知识资产

`knowledge.json`：**6 条 → 7 条**。新增：

```json
{
  "id": "rule-run-mx74b9g5-qgwf-1",
  "industry": "女装",
  "scene": "8967小红书获客",
  "owner": "小红书文案",
  "hookPattern": "降温场景开场 + 加绒/常规二选一 + 高腰垂感显瘦 + 包邮/运费险/7天无理由 + 3标签",
  "provenance": {
    "sourceRun": "run-mx74b9g5-qgwf",
    "sourceNode": "copy",
    "derivedFrom": ["pick", "copy"]
  },
  "confidence": "draft"
}
```

`sink` 返回：`写入 1 条：rule-run-mx74b9g5-qgwf-1；跳过 0 条`。

> 这条规则是 `draft`，v1 不允许自动升 validated；用它之前仍需人工确认。它不是通用模板，绑定了「8967 加绒阔腿裤 + 小红书获客」这个场景。

## 五、边界（没做/没编）

| 项 | 状态 | 说明 |
|---|---|---|
| 真实客户数据 | 未用 | 用 `assets\示范店铺` 演练数据；真实客户数据未授权、未出网 |
| 成交额 / 利润 | NOT_AVAILABLE | 未接订单/收款源，报告不编 |
| 对外发布 | 未做 | 文案停在审批通过，没有发小红书 |
| 图片/封面 | 未做 | 本单只产出文案，不含配图 |
| 知识晋升 validated | 未做 | 新规则是 `draft`，等人工确认 |

## 六、证据文件

| 文件 | 内容 |
|---|---|
| `workbook-meta.json` | 工作册路径、字节、字符、sha256、来源 |
| `data-import-bots.json` | 3 个 Bot 的模型、白名单、workbookPath、instructions 字数/开头 |
| `data-import-log.md` | 创建 Bot/群的真实返回 |
| `parse-reply.md` | 数据解析验证的完整回复 |
| `workflow-run.json` | 4 节点状态、时间戳、完整输出 |
| `run-report.md` | 自动生成的业务复盘报告 |
| `model-usage.json` | 三个 Bot 的 lastUsedModel 与 token |
| `knowledge-before.json` / `knowledge-after.json` / `knowledge-diff.json` | 6→7 条的前后对比 |

> 本单没有使用真实客户数据；日志与证据里不含密钥、手机号、订单号。
