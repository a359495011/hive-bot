# 面板排障记录（A 阶段闭环）

日期：2026-12-01　里程碑：`v1.1-panel-live`

一次真实的、从「假象」到「根因」的排障。记录它，是因为下一次同类问题 5 分钟能定位，而不是半小时。

---

## 现象

面板骨架已挂进右侧栏，但数据一直不出现。直接探接口：

```
GET http://127.0.0.1:64246/hive/status  →  HTTP 404
```

**看起来像「桌面版不支持自定义路由」**——README 里确实写着：

> It serves browsers only; Electron loads dist over `file://` and carries fetch over an IPC bridge.

按这条线索走，结论会是「此路不通，改走 IPC」，然后一头扎进 typert。

---

## 诊断

加了一个工具 `hive_diag`，只回答三个问题：

```
webServer=true  ·  route=no-webserver  ·  bots=12  ·  pending=0
```

这一行直接否定了上面的假象：

- `webServer=true` —— **服务当时是在的**（工具执行时读到的）
- `route=no-webserver` —— **注册那一刻读不到**（插件 `apply` 时记下的）

两个值矛盾 → 唯一的解释是**时间差**：插件 `apply` 早于 `webServer` 服务就绪。

---

## 根因

`index.js` 原来的写法是「apply 时读一次，读不到就永久放弃」：

```js
const webServer = ctx.get('webServer')
if (webServer !== undefined) { /* 注册 */ }
else { log.info('宿主没有 webServer 服务') }   // ← 这句是错的
```

`else` 分支的判断错了：不是「没有」，是「还没出现」。cordis 的插件加载顺序不保证
`webServer` 先于我们的插件，靠一次 `ctx.get()` 判定能力存在与否，本身就是错的。

---

## 修复

```js
if (webServer !== undefined) {
  registerRoute(webServer)
} else {
  // 等依赖出现再注册，随插件卸载自动清理
  ctx.inject(['webServer'], inner => registerRoute(inner.webServer))
}
```

关键点两个：

1. **`ctx.inject`** 是 cordis 的依赖就绪回调，依赖出现时才执行，不会漏；
2. **注册必须包在 `ctx.effect(() => server.register(...))` 里**，返回的 disposer 保证插件卸载时路由被摘除——否则会留下悬挂路由，重载后重复注册直接抛错。

---

## 验证

```
hive_diag                →  webServer=true  ·  route=registered
GET /hive/status         →  HTTP 200
  bots=12  alerts=0
  counts: pending=0 inflight=0 failed=8 orphan=16 settled=96
  前 3 个 Bot: 小周(offline), 老王(cold), BotA(cold)
```

---

## 教训（写给下次的自己）

1. **两个来源矛盾的读数，比一个错误读数更有价值**——它直接框定了根因范围。
2. **`ctx.get(x) === undefined` 不等于「没有 x」**，可能只是「x 还没来」。cordis 里判断依赖要靠 `ctx.inject`，不靠一次读取。
3. **诊断工具要早做**。这次如果没有 `hive_diag`，我会按 README 的暗示去啃 typert/IPC，花掉半天且可能白费。
4. **注册类副作用一律进 `ctx.effect`**，这是插件不泄漏的唯一保证。

---

## 现在的面板能力边界

| 能做 | 不能做 |
|---|---|
| 每 5 秒拉一次真实 `queue.counts()` / Bot 状态 / 告警 | 点击 Bot 跳转到它的会话（需 DSH 会话切换 API，下一轮） |
| 失败/孤儿数值异常时变红黄 | 写操作（建 Bot、发消息、取消任务） |

**实时数据永远以面板为准的前提**：Host 在跑、`route=registered`。若面板显示「状态接口不可用」，先跑 `hive_diag`：

| diag 结果 | 含义 | 处置 |
|---|---|---|
| `route=registered` + 面板仍无数据 | 端口/页面未刷新 | 刷新页面 |
| `route=pending-webserver` | webServer 一直没出现 | 该宿主不支持自定义路由，面板降级 |
| `route=error: …` | 注册抛错 | 按错误改形状 |
