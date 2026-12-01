# Hive 面板设计（v1 · 只读状态面板）

日期：2026-12-01　状态：**骨架已挂载，数据未接入**

---

## 一、现状

`client.js` 已注册到 `sidebar.right.pane.tab`（`key: 'hive'`, `order: 120`），
渲染品牌头 + 四张使用指引卡。它能出现，证明「插槽挂载」这条管线通了。

**它现在不显示任何实时数据。** 本文档定义第二步：把 Host 的真实状态接进来。

---

## 二、v1 的边界

| 做 | 不做 |
|---|---|
| 只读展示：Bot 列表、队列计数、告警、工作流运行 | 任何写操作（建 Bot / 发消息 / 取消任务） |
| 5 秒轮询 + 断线自动恢复 | WebSocket 推送 |
| 单页单栏，宽度自适应 | 自定义主题、动效 |

**为什么只读**：写操作需要确认与错误处理，放到 v2；先把「看得见」这件事做完。

---

## 三、数据契约（Host → Client）

### 路由

```
GET /hive/status        → 200 JSON
```

只读、无副作用、不鉴权（走 `ctx.connection` 的同源通道，不经公网）。

### 响应

```jsonc
{
  "ts": 1796123456789,              // Host 侧生成时间
  "bots": [
    { "name": "选品", "status": "idle", "online": true, "pending": 0, "inflight": 0 }
  ],
  "counts": {
    "pending": 0, "inflight": 0, "delivered": 0,
    "failed": 5, "orphan": 16, "settled": 57,
    "merged": 18, "discarded": 1, "cancelled": 0
  },
  "alerts": [
    { "kind": "inflight-stuck", "detail": "task-xxx 已 inflight 140s", "at": 1796123400000 }
  ],
  "workflows": [
    { "runId": "run-xxx", "name": "电商上新", "state": "running", "nodes": { "settled": 2, "total": 5 } }
  ],
  "statsSince": 1796120000000        // 统计基线时间，可空
}
```

### 错误

| 情况 | 返回 |
|---|---|
| Host 未就绪 | `503 { error: "not-ready" }` |
| 意外异常 | `500 { error: "internal", message }` |

**契约约束**：字段只增不删；新增字段必须同步更新 `src/shared/rpc.ts` 与本文档。

---

## 四、组件结构

```
HivePanel
├─ Header          「Hive · 蜂巢」+ 最后刷新时间 + 手动刷新按钮
├─ AlertBar        有告警才出现，红底，最多显示 3 条
├─ BotList         每个 Bot 一行：名字 · 状态灯 · pending/inflight
├─ QueueSummary    六格：pending / inflight / failed / orphan / settled / discarded
└─ WorkflowRuns    最近 3 条运行：名字 · 状态 · 节点进度
```

**渲染约定**：
- 不引入 UI 库，用 `h('div', {...})` 原生元素 + 行内样式；
- 颜色只用 CSS 变量或继承宿主主题，不写死深色值；
- 状态灯：`running` 绿闪、`idle` 灰、`offline` 暗红、`cold` 空心圈。

---

## 五、刷新策略

| 场景 | 行为 |
|---|---|
| 面板可见 | 每 **5 秒** `fetch('/hive/status')` |
| 面板隐藏（切到别的标签） | 暂停轮询（`document.visibilityState`） |
| 连续 3 次失败 | 停止轮询，显示「连接中断，点击重试」 |
| 恢复可见 | 立即拉一次，再恢复轮询 |

**不用 WebSocket 的理由**：5 秒延迟对这个面板够用；WS 要处理重连与背压，收益不匹配。

---

## 六、Host 侧实现要点

1. 用宿主 web 服务注册只读路由（`GET /hive/status`），handler 内**只调用**：
   - `queue.counts()`、`queue.statsSince()`
   - `bots.list()`
   - `guard.snapshot()`
   - `alerts`（巡检数组）
   - `workflows.list(3)`
2. **不得**在该路由里触发任何状态变更（不 pump、不清零、不写盘）。
3. 路由注册与插件生命周期绑定（卸载即摘除）。

---

## 七、验收标准

| # | 判定 |
|---|---|
| 1 | 右侧栏 Hive 标签页显示 Bot 数量，与实际 `hive_bot_list` 一致 |
| 2 | 发一条群消息后 5 秒内，`pending` 数字变化可见 |
| 3 | 制造一个 `inflight-stuck` 告警（pump 故障注入），AlertBar 5 秒内出现 |
| 4 | 断网/停 Host 后显示「连接中断」，恢复后自动重连 |
| 5 | 切到别的标签 30 秒，网络面板无新请求（轮询已暂停） |

---

## 八、实现清单（下次照做）

- [ ] `src/host/status-route.js`：注册 `/hive/status`
- [ ] `index.js`：注入路由，挂到 `ctx.effect` 生命周期
- [ ] `client.js`：替换骨架为真面板（Header / AlertBar / BotList / QueueSummary / WorkflowRuns）
- [ ] `docs/RPC.md`：补一节「面板 HTTP 路由」
- [ ] 按第七节逐条验收，结果写进 `BENCHMARK.md`
