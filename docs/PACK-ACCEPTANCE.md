# 编制包验收状态

日期：2026-12-02　结论：**静态六项全绿，动态一项待验（环境限制）**

---

## 静态（六项）✅ 全绿

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| 1 | 导出过滤 draft | ✅ | 全 draft 时 `knowledge: []`；晋升一条后变 1 条（带 provenance） |
| 2 | Bot 名冲突拒绝 | ✅ | 「Bot 已存在：文案（不覆盖）」 |
| 3 | 版本不兼容拒绝 | ✅ | 「要求 9.9.9，当前 0.2.0，拒绝导入（不降级）」 |
| 4 | 旧格式兼容转换 | ✅ | `schemaVersion:0` 旧包 → 转新格式 → 新建 Bot 1、群 1 |
| 5 | 引用缺失拒绝整包 | ✅ | 「工作流「引用缺失测试」不合法：节点 a 指定的 Bot 不存在」，新建 Bot 0 |
| 6 | YAML 往返一致 | ✅ | `parse→normalize→normalizedToYaml→parse→normalize` 两次 deepEqual 相同；approval / policy / decision_authority / knowledge 全部安全往返 |

---

## 动态（一项）⬜ 未验

**判据**

```
导入到真干净环境后：
□ botCount 与包内声明一致
□ 跑一条 approval 工作流能挂起、/pass 能继续
```

**状态**：环境限制——无第二台干净机器，**待换机时补验**。

> **"待验"不是失败，是诚实。** 不让"看起来验了"变成"以为验了"。

---

## 封口声明

编制包这条线到此收尾。除以下两种情况，**不再回头改动**：

1. 换机时动态验挂了
2. 发现静态判据本身有漏洞（如某条检查可被绕过）

---

## 附：实现要点留档

| 项 | 位置 | 说明 |
|---|---|---|
| `mode: team \| pack` | `hive_team_export` | 缺省 team，向后兼容 |
| 双格式导入 | `hive_team_import` | 有 `pack.version` 走新格式；否则旧格式转新格式 |
| 四条校验 | 同工具 | 版本 / 冲突 / 引用 / 结构，任一不过整包拒绝 |
| draft 过滤 | 导出侧 `filter(confidence === 'validated')` | 导入侧 `adoptValidated` 再挡一次 |
| YAML 序列化 | `normalizedToYaml`（纯函数） | 老定义没存 yaml 也能导出 |
| 规则晋升 | `hive_knowledge_promote` | 主公审批动作，Agent 不能自己升 |
