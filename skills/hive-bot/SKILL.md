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

## 五、常见故障（按出现频率）

| 现象 | 原因 | 处置 |
|---|---|---|
| `MISSING_CREDENTIAL` | 当前 profile 没有模型凭据 | 让用户在界面里登录或写入 API Key；**不要替用户读凭据文件** |
| 发消息后 1ms 就 `settled`、无回复 | Bot 会话是空壳/未起来 | 查 `hive_bot_list` 状态与 `hive_queue_status`；这是已知缺陷，如实上报，别粉饰 |
| `orphan > 0` | 重启残留任务 | 用 `hive_queue_orphans` 看原文，再决定 retry 或 discard |
| 插件详情页只有 1 个组件 | 客户端半边未加载 | 先开一个会话看右侧栏；仍无则上报，不要用 CSS 遮挡宿主 |
| 导入被整包拒绝 | 版本/重名/引用/结构四类校验之一 | 把 errors 原文贴给用户，不要"改改再试" |

**永远不要把"没有报错"当成"功能正常"。**

---

## 六、红线

1. 不 push、不发布、不改 `src/`、不改用户 profile
2. 不读、不复制 `.credentials.yaml`
3. 不把客户数据写进编制包（包只带"怎么干活"）
4. 不承诺"全自动""绝不出错"
5. 失败就贴原始错误并停，不自行绕过

---

## 七、交付验收（给客户前）

- [ ] `hive_hello` botCount 与包内一致
- [ ] `hive_workflow_validate` 四类输入正常（合法/成环/不可解析/空）
- [ ] 真实问答四问通过（含禁区转人工）
- [ ] 出厂三件套：版本信息、自检输出、回滚方式

详细文档见仓库 `docs/`：`换机复活手册.md`、`记忆官-SOP.md`、`证据链清单.md`。
