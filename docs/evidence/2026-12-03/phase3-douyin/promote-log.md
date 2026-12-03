# 蜂后知识管理 · draft → validated

日期：2026-12-03
规则：`rule-run-mx74b9g5-qgwf-1`（8967 小红书文案经验）

## 一、晋升前溯源

`hive_knowledge_trace`：

```text
✅ rule-run-mx74b9g5-qgwf-1｜来源 run=run-mx74b9g5-qgwf（succeeded）｜产出节点=copy
```

规则来源可反查：`run-mx74b9g5-qgwf` 的 `copy` 节点，不是无主规则。

## 二、主公审批签字

`hive_knowledge_promote`：

```text
已晋升 rule-run-mx74b9g5-qgwf-1 → validated
```

审批备注：

```text
主公审批：8967 小红书文案验收通过（工作册依据完整、质检无风险），准予升为已验证规则
```

## 三、状态流转

```json
{
  "ruleId": "rule-run-mx74b9g5-qgwf-1",
  "beforeConfidence": "draft",
  "afterConfidence": "validated",
  "promotedAt": 1796276382229,
  "promotedNote": "主公审批：8967 小红书文案验收通过（工作册依据完整、质检无风险），准予升为已验证规则",
  "rule": {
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
    "confidence": "validated",
    "promotedAt": 1796276382229,
    "promotedNote": "主公审批：8967 小红书文案验收通过（工作册依据完整、质检无风险），准予升为已验证规则"
  }
}
```

## 四、知识库总量

- 晋升前：7 条（含本单抖音新增的 1 条 draft 后为 8 条）
- 晋升后：8 条
- 其中 validated：`rule-run-mx74b9g5-qgwf-1`（本次晋升）
- 抖音规则 `rule-run-mx74jlrh-z8h8-1` 仍是 `draft`，等下一次审批

> 晋升是主公动作，只有 `hive_knowledge_promote` 能把 draft 升为 validated；v1 不允许自动晋升。
