# 鱼鱼 bot 0.6.1 底层逻辑拆解（只读研究，2026-12-05）

> 证据来源：`https://fan-geo.com/plugins-git/yuyu-bot.git` @ `a76cc6d`
> 只读克隆在 `D:\deepseekH\_ref\yuyu-bot`，**不安装、不引用、不复制代码**。

## 一、侧栏挂在哪（关键）

`client.js:45856`：

```js
darwin  → shadow("shell.overlay", { id: "bot-sidebar", order: 20 }, TeamSidebar)
其他平台 → shadow("sidebar.workspaces", { priority: BOT_PRIORITY }, TeamSidebar)
```

- **Windows 上它确实占 `sidebar.workspaces`**（和原生工作区列表同一个座位）
- macOS 因为侧栏折叠会把内容卸载，才改用 `shell.overlay`（注释写明）

## 二、优先级是「越小越优先」

`client.js:45753` 与 `45754`：

```js
const BOT_PRIORITY = -100
function freePriority(entries, { priority, key, id }) {
  const taken = entries.filter(...).map(e => (e.options?.priority ?? 0) - 1)
  return Math.min(priority, ...taken)
}
```

- **-100 意味着排在原生列表之前 → 原生列表被顶掉**
- `freePriority` 还会再“减一”，确保比同槽其它插件更靠前
- 这正是我们那天把界面搞坏的同款机制；**不是 bug，是它的设计选择**

## 三、切换器 = 两套「界面模式」，存在 localStorage

`client.js:15257` 起的 `STORAGE`：

```js
surface: "yuyu-bot:surface"
```

`client.js:28774`：

```js
if (typeof actions.setSurface === "function") actions.setSurface("agent")
```

- 它把界面分成两种模式：**bot 模式（团队侧栏）/ agent 模式（原生 DSH）**
- 模式记在 localStorage，刷新/重启后保持
- 「切换左侧至 DSH 主界面」就是切到 agent 模式，并把团队侧栏卸载
- 关键：**它自己的组件负责挂载/卸载**，不是靠宿主折叠

## 四、Bot 会话怎么建（决定了能不能点开）

`src/host/roster.js:110-126` 注释写得极清楚：

> `dir` 是团队工作区之外的目录。这样的 Session 只由 cwd 决定，**不加入任何 DSH 工作区**，
> 用户自己的项目列表保持原样——除非那个目录已登记为工作区（#710）。

```js
const known = usable ? await ctx.workspaceRegistry.resolveByPath(dir) : undefined
const place = known ? { workspaceId: known.id } : usable ? { cwd: dir } : { workspaceId: await ensureWorkspace() }
const { sessionId } = await ctx.sessionController.create({ ...place, ...preset })
const agent = await ctx.resolveAgent(sessionId)
```

三个要点：

1. 用 **`ctx.sessionController.create`**（不是 `agents.create`）
2. 会话归属可以是 **`workspaceId`**，也就是它维护的「团队工作区」
3. 建完用 **`resolveAgent(sessionId)`** 拿 agent，**不 resume**（resume 会抢写锁）

## 五、点成员开会话：先查列表再开

`client.js:82433`（`listedOpener`）：

```js
const listed = () => list.getSnapshot().byId?.[target] !== undefined
if (listed()) { open(target); return }
// 不在列表 → 进入 waiting，refresh，超时后才报错
```

- 它**不会盲调 openSession**
- 不在当前列表时，它等（并 refresh），因为目标可能属于另一个工作区，需要先切换

## 六、它凭什么能跳成功（和我们的差别）

| 环节 | 鱼鱼 | 我们 |
|---|---|---|
| 会话创建 | `sessionController.create` + 团队工作区 id | 曾用 `agents.create`（不在任何工作区） |
| 侧栏 | 占用 `sidebar.workspaces`，priority -100 | 注册了但优先级方向搞反 → 不显示 |
| 切换 | 自有 surface 模式 + localStorage | 没有切换器，靠浮层开关 |
| 开会话 | 先查 `sessions.list`，再 open，等不到就报错 | 直接 open → 跳默认页 |

## 七、结论（给我们的三条）

1. **它没有魔法**：占了同一个槽、用同一批宿主 API，只是把「归属」「优先级」「切换」三件事都做对了
2. **想整栏替换，必须同时做**：`priority < 原生` + 自己的「切换至 DSH」按钮 + 模式持久化
3. **不想冒主区风险**，就只能用浮层（`shell.overlay`）——macOS 分支就是这么干的，代价是左栏被盖住

## 八、我们下一步该怎么选（未定，等主公拍板）

| 方案 | 做法 | 风险 |
|---|---|---|
| A 学鱼鱼整栏 | sidebar.workspaces + priority -100 + 切换器 + 模式存储 | 主区曾坏过，需先验证「有切换器时主区是否正常」 |
| B 学 macOS 浮层 | shell.overlay + 切换器 | 盖住原生左栏，但主区安全 |
| C 不占左栏 | 只留底栏入口 + 工作台页 | 最安全，但不像鱼鱼 |

**共同前提：先写一个「切换器 + 模式持久化 + 卸载干净」的最小验证，跑通再谈样式。**
