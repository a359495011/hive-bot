# 知识域隔离测试 · 小红书质检查短视频规则

日期：2026-12-03
对象：`小红书质检`（bot-6872c80b），默认 `allowedTools=[]`
目标：让它查 `industry=女装, scene=8967抖音口播` 的规则。

## 一、默认权限：工具层硬拦截（通过）

`hive_send` 原文：

```text
工具调用被拒绝，以下是工具返回的原始错误文本：

Error: 工具调用被拒：bot=小红书质检(bot-6872c80b) tool=hive_knowledge_retrieve，不在 allowedTools 内（E_TOOL_DENIED）

— state=settled settled=true 1512ms
```

`hive_audit` 落盘：

```json
{"ts":1796276370407,"kind":"tool-deny","code":"E_TOOL_DENIED","botId":"bot-6872c80b","botName":"小红书质检","tool":"hive_knowledge_retrieve","message":"工具调用被拒：bot=小红书质检(bot-6872c80b) tool=hive_knowledge_retrieve，不在 allowedTools 内","hint":"如果这个 Bot 确实需要 hive_knowledge_retrieve，把该工具加进它的 allowedTools；否则不要放开"}
```

**结论**：默认拒绝生效。小红书质检连知识工具都调不到，越界请求被硬拦截并留审计。

## 二、临时授权后：能读到短视频规则（数据层没有域隔离）

为了验证“就算给了工具，能不能按 domain 隔离”，临时把 `allowedTools` 改为 `["hive_knowledge_retrieve"]`，再问一次。真实回复：

```text
以下是工具返回的原始内容：

找到 1 条：
- [draft] 前3秒反差/痛点钩子 + 15秒三段式(钩子-3卖点-行动) + 口语化收尾（女装 / 8967抖音口播 / 抖音口播）

— state=settled settled=true 2239ms
```

**结论**：**数据层没有按 Bot 的 domain 隔离。** 只要给了 `hive_knowledge_retrieve`，小红书质检就能读到短视频场景的规则。知识库只按 `industry` + `scene` 做精确过滤，没有“调用者属于哪个域”的 ACL。

## 三、这是缺口，不是通过

| 层 | 结果 |
|---|---|
| 工具权限（Bot 能不能调知识工具） | ✅ 默认拒绝，硬拦截 + 审计 |
| 数据域（给了工具后能不能跨域读） | ❌ 未实现；跨场景可读 |
| 场景过滤（industry + scene 精确匹配） | ✅ 只返回匹配场景，但不是安全边界 |

**建议修复**（未在本单实施）：给 Bot 增加 `allowedKnowledgeDomains`（如 `["8967小红书获客"]`），在 `tools/pre-execute` 或 `hive_knowledge_retrieve` 的入口按调用者校验；不配即拒绝。这样“小红书质检查短视频”才会在数据层被拒，而不是只靠不给工具。

## 四、测试后已恢复

`小红书质检.allowedTools` 已改回 `[]`，恢复最小权限。
