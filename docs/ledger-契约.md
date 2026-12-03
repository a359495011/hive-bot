# 账本契约（消息与热状态分离）

> 定位：work 契约之后第二块结构。目标是把群消息从 `bots.json` 里搬出去，state 只留热视图。
> 原则：先双写、再回填、后切读；每步可回滚（`HIVE_LEDGER=0`）。

## 一、为什么

- 现在 `bots.json` 318 KB / 169 条消息，**每次 save 全量重写**。
- 消息只会增不会减，热状态被历史拖着重写，Bot 越多、群越多，写盘越慢。
- ds-bot 的做法：state 只留每群最近 60 行，全文进 append-only 账本。

## 二、文件布局

```
<hiveHome>/ledger/group-<groupId>.jsonl      # 每群一本，只追加
<hiveHome>/ledger/archive/group-<groupId>-<yyyyMM>.jsonl   # 滚动归档
```

- 一行一个事件，UTF-8，`\n` 结尾。
- 删除群：文件移到 `archive/`，不直接删（可追溯）。

## 三、行格式（事件，不是消息快照）

```json
{"v":1,"seq":42,"type":"message","id":"msg-abc","groupId":"group-x","from":{"kind":"human"},"text":"…","route":"invite","mentions":["乙"],"kind":"invite","traceId":"trace-1","at":1796…}
{"v":1,"seq":43,"type":"delivery","messageId":"msg-abc","bot":"乙","state":"settled","at":1796…}
{"v":1,"seq":44,"type":"reply","messageId":"msg-abc","bot":"乙","text":"…","callId":"call-1","at":1796…}
```

- `seq` 每群单调递增，不跳号。
- 投递状态会变：**只追加事件，读取时折叠成最新状态**，不原地改行。

## 四、热视图

- `state.groups[].log` 保留每群最近 **60** 条（折叠后），只供 UI/工具快速读。
- `state.messages` 在切读后**不再增长**；迁移期双写，之后只读账本。
- 单行正文上限 2000 字（与 state 一致），超长只存头 + `length`。

## 五、写入

1. `append(groupId, event)`：`seq` 由账本尾部读到的最大值 +1；同一群串行队列，避免并发交错。
2. 每批写完 `fsync`；失败**不回滚调用方**，但记 `ledgerError` 并让下次重试补 `\n`。
3. 启动时检查末行：不完整（无 `\n` 或 JSON 解析失败）→ 截断到最后一条完整行，记审计。

## 六、迁移三步

| 步 | 动作 | 回滚 |
|---|---|---|
| 1 双写 | `post/recordReply` 同时写 state 与账本 | `HIVE_LEDGER=0` 停账本 |
| 2 回填 | `tools/backfill-ledger.mjs` 把现有 169 条按序写入；校验条数与 seq | 删账本文件 |
| 3 切读 | `history()` 优先读账本尾部；state 只留 60 行 | 关开关回读 state |

**每一步都要备份 `bots.json` + 记 sha256。**

## 七、保留与归档

- 单群账本 > 10 MB 或 > 90 天 → 滚到 `archive/`，热文件保留最近。
- 归档文件不参与 `history()` 默认读取，但可按需查。

## 八、验收

1. 169 条消息回填后**一条不少**，`seq` 连续、无重复。
2. 重启后 `history()` 返回与迁移前一致（条数、顺序、正文）。
3. 崩溃注入：末行截断后能自动修复，旧数据仍可读。
4. 双写期：账本与 state 条数一致。
5. 删除群：文件进 `archive/`，不留孤儿。
6. `HIVE_LEDGER=0` 时行为与今天完全一致。

## 九、暂不做

- 不做 SQLite。
- 不做跨群全局索引（先按群）。
- 不做消息编辑/撤回（只追加，撤回用新事件）。
