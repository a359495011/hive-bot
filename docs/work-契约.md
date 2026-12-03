# Work 契约（从「消息中心」迁到「工作中心」）

> 定位：协议 v2 与账本分离的前置。先把「一件事」定义清楚，队列、取消、重试、对账才有共同语言。
> 原则：先加字段、后加约束；旧数据可读，新数据必带 workId。

## 一、Work 是什么

**一条 work = 一个 Bot 要完成的一件事**（一次回合、一次群内委派、一次后台任务）。
消息是 work 的输入/输出，不是中心。

## 二、字段（第一版，够用为准）

| 字段 | 类型 | 说明 |
|---|---|---|
| `workId` | string | `work-<8hex>`，创建即定，永不复用 |
| `botId` | string | 执行者 |
| `sessionId` | string? | 绑定会话；未起会话为空 |
| `kind` | enum | `foreground` / `group` / `task` |
| `status` | enum | `queued` / `running` / `waiting` / `done` / `failed` / `stopped` |
| `priority` | enum | `foreground` / `interactive` / `background` |
| `revision` | number | 每次状态变更 +1（乐观并发） |
| `rootWorkId` | string | 根 work；自身即根时等于 workId |
| `parentWorkId` | string? | 由哪条 work 派生（委派） |
| `roomId` | string? | 群 work 才有 |
| `callId` | string? | 对应 calls 边 |
| `returnAddress` | string? | 回信地址（`bot:<id>` / `room:<id>` / `human`） |
| `progressSignature` | string? | 进展指纹（输出摘要/工具调用序列的哈希） |
| `stagnationCount` | number | 指纹连续重复次数 |
| `lastDeliveredSeq` | number | 已投递到会话的最大序号 |
| `createdAt` / `updatedAt` / `endedAt` | number | 时间 |

## 三、状态机

```
queued → running → done
              ├→ waiting（等 call / ask / approval）→ running
              ├→ failed
              └→ stopped（人取消）
```

- `waiting` 必须有 `waitId`，结算后回 `running`。
- `stopped` 只能由人/主脑触发；Bot 自己不能把自己停掉。

## 四、三条不变量（先写代码检查，后换结构约束）

1. **同 Bot 未终态 foreground 唯一**（对应的内存 `locked` Set 将来换成落盘唯一）。
2. **一个 work 只能结算一次**：终态后再改状态直接拒绝。
3. **revision 单调递增**：认领时带 `claimedRevision`，不一致就放弃认领（乐观锁）。

## 五、与我们现有结构的映射

| 现在 | 迁移后 |
|---|---|
| `queue` 里的一条 task（含 messageId） | 一条 work；`messageId` 变 `inputMessageId` |
| `queue.history` | 只留 work 的终态摘要，全文进账本 |
| `groups.post` 的每条 delivery | 一条 `kind='group'` 的 work |
| `queue.cancel(taskId)` | `cancelWork(workId)`；taskId 作为兼容别名 |
| `orphan` | 重启时把所有非终态 work 标 `needs_verification`，逐条对账 |
| WaitGraph `(from,to,kind)` | 加 `roomId` / `callId` / `returnAddress` |

## 六、迁移策略（不打断现有团队）

1. 第一阶段：`workId` 可选。旧任务加载时补 `work-<taskId 前 8 位>`，只读展示。
2. 第二阶段：新入队必带 workId（生成规则固定），旧数据继续可读。
3. 第三阶段：账本落盘后，work 的终态摘要进 state，全文进 jsonl。

每一步都可回滚：`HIVE_WORK=0` 走旧逻辑。

## 七、验收（实现后必须全过）

1. 建一条 work，取消它，状态变 `stopped`，不投递。
2. 同一 work 重复结算 → 第二次被拒。
3. 重启后未终态 work 变 `needs_verification`，对账后有明确终态。
4. 同 Bot 同时两条 foreground → 第二条被拒（先软检查，后落盘约束）。
5. 旧数据（无 workId）加载不报错，自动补 ID。

## 八、暂不做

- 不做 10 态枚举（先 6 态）。
- 不做 `local_cli` 执行后端。
- 不做 SQLite；仍 JSON + 内存，等账本阶段再说。
