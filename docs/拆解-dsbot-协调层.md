# ds-bot 协调层拆解（works / calls / inbox / waits / ready）

> 只读分析，对象 `src/host/coordination-db.js` 第 247–410 行的建表语句。
> 结论：它把「谁在干什么」落成五张表，消息只是其中一层。

## 一、五张表的关系

```
works（一件工作）──┬── calls（A 调 B 的委派边）
                   ├── inbox（这件工作的收件箱，按 seq 排序）
                   ├── waits（这件工作在等谁/等什么）
                   └── ready（可派发队列，按优先级+入队时间）
```

- `works.work_id` 是主键；`calls.parent_work_id / child_work_id` 外键回它。
- `inbox` 主键 `(work_id, seq)`，序号连续。
- `waits` 主键 `wait_id`，外键 `work_id`。

## 二、核心不变量（表结构强制，不靠代码自觉）

| 不变量 | 实现 |
|---|---|
| 一个 Bot 同时只有一个前台工作 | **部分唯一索引** `idx_works_bot_foreground`（`kind='foreground'` 且未终态） |
| 委派边一旦建立，路由不可改 | 触发器 `trg_calls_immutable_routing`：改 parent/child/return_address 直接 ABORT |
| 一个 call 只能结算一次 | 触发器 `trg_calls_single_settlement`：非 open 状态再改状态即 ABORT |
| 同一工作同类等待只能有一个 | 部分唯一索引 `idx_waits_open_unique (work_id, kind, target_id)` |
| 收件箱幂等 | 唯一索引 `idx_inbox_work_dedup (work_id, dedup_key)` |
| 派发顺序确定 | `idx_ready_dispatch (priority_rank, enqueued_at, work_id)` |

## 三、`works` 的关键字段组

- **身份**：`work_id / work_ref / logical_address / root_work_id / parent_work_id / room_id`
- **状态**：10 态（idle/queued/running/waiting/paused/needs_verification/stopping/done/failed/stopped）
- **优先级**：foreground / interactive / background
- **并发控制**：`revision`（每次变更 +1）+ `claim_token / claimed_revision / claimed_inbox_seq`（认领时锁定版本）
- **投递**：`last_delivered_seq / last_consumed_seq / active_delivery_key / delivery_attempt`
- **停滞检测**：`progress_signature / stagnation_key / stagnation_count`
- **可见性**：`visibility`（private/direct/room）+ `privacy_scoped`
- **执行环境**：`execution_kind`（dsh/local_cli）+ `workspace_dir / workspace_mode`（read/write/isolated）
- **幂等**：`api_idempotency_key` 唯一、`api_run_id` 唯一

## 四、`calls` 的关键字段

`parent_work_id / child_work_id / caller_bot_id / callee_bot_id / return_address / visible_scope / status / delivery_status / target_revision / settled_at`。

`return_address` 是「回给谁」的唯一凭据，结算不靠扫描、不靠猜。

## 五、`inbox` 的语义

`kind` 六种：`request / revise / ask / answer / result / note`。
`body_ref` 存大文本引用，`body_preview` 给人看；`read_at` 为空即未读；`dsh_idempotency_key` 与 DSH 投递对齐。

## 六、`waits` 的语义

`kind` 五种：`call / ask / approval / user_question / secret`。
`required` 区分「必须等」与「等也行」；`resolution_json` 存结算内容。

## 七、我们借什么、不借什么

**借（行为层）**
1. 以 work 为中心，而不是以消息为中心——消息只是 work 的 inbox 项。
2. 用**唯一部分索引**表达「单飞」，比内存 `locked` Set 强（重启不丢）。
3. 路由字段不可变 + 只能结算一次：用约束而不是用检查。
4. `return_address` 显式记录回信地址。
5. 停滞用 `progress_signature + count` 检测，而不是只看时间。

**不借**
- 不引 SQLite 三表实现；我们仍用 JSON + 内存图（当前阶段）。
- 不复制它的 10 态枚举；先从 5 态起步（queued/running/waiting/done/failed）。
- 不做 `local_cli` 执行后端。

## 八、对我们的直接启示

- 我们的 `TurnQueue` 目前是「每 Bot 一个内存队列 + messageId 去重」；重启后靠 orphan 处理。可加一个 `workId` 维度，把「一回合」当成一条 work。
- 我们的 `WaitGraph` 只存 `(from,to,kind)`；建议补 `roomId / callId / returnAddress`，与协议 v2 对齐。
- 我们的 `bot.locked` 是内存 Set；等迁到落盘后，用「同 Bot 未终态唯一」这条约束替代。
