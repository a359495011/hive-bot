# 数据导入日志 · 8967 小红书获客

- 工作册：`D:\deepseekH\hive-bot\assets\示范店铺\工作册-8967.md`
- 字节 2083 / 字符 876 / sha256 `18a6bacbcc2ecce6af7f4f31b0825feb4cb129645512f27508a0c5987a54959e`
- 来源：`assets\示范店铺\客服-data.json` + `knowledge\products.json` + `knowledge\faq.md`（演练数据，不含真实客户信息）
- 注入方式：`hive_bot_create` 的 `workbookPath`，由 BotManager 读取后追加到 instructions 尾部；超过 8000 字或文件缺失会直接拒绝。

## 创建记录

```text
hive_bot_create 小红书选品
→ bot-de610a84 / session-25eb0eea-b501-4ed8-8359-452d844ad3c7
→ deepseek-official / deepseek-flash / allowedTools 0 / instructions 930 字

hive_bot_create 小红书文案
→ bot-7112a354 / session-9bfb7a54-aa34-4e6e-8a0d-1a68036df072
→ deepseek-official / deepseek-v4-pro / allowedTools 0 / instructions 957 字

hive_bot_create 小红书质检
→ bot-6872c80b / session-b81a81ce-8240-473c-9cdc-8f336ec34aa9
→ deepseek-official / deepseek-flash / allowedTools 0 / instructions 951 字
```

## 团队

```text
hive_group_create 8967小红书获客
→ group-db6b981b
→ 成员：小红书选品、小红书文案、小红书质检
```

## 读入校验

`data-import-bots.json` 里每个 Bot 都带 `workbookPath`，且 `instructionsChars` 比基础人设多出约 870 字——与工作册 876 字吻合，说明内容确实进了系统提示，而不是只记了个路径。
