# REBUILD：换机 / 重建后的交叉校验

> 用途：一台新机器（或重装系统）上，把「代码 + 数据 + 记忆」三件套同时拉起来，并证明它们对得上。
> 原则：**缺一件不算迁移完成**；四项校验全绿才算。

## 一、三件套

| 件 | 内容 | 来源 |
|---|---|---|
| 代码 | `hive-bot` 指定 commit + desktop profile 依赖 | git 私库 / tgz |
| 数据 | `<DSH_HOME>/hivebot/`：`bots.json`、`memory/`、`ledger/`、`workspace/` | 备份 |
| 记忆 | `docs/` 决策与纪律 + 会话归档（`docs/sessions/`） | git 私库 |

**不含**：`.credentials.yaml`（绝不入库、不随包）、`node_modules`、`dist`。

## 二、重建步骤

1. 装 DSH（版本以 `~/.dsh/profiles/desktop/package.json` 里的 DSH 依赖为准）。
2. 建 profile，装 `@local/hive-bot`（git pin 或 tgz）。
3. 恢复 `<DSH_HOME>/hivebot/`（先停宿主，避免写冲突）。
4. 启动宿主，等 `/hive/status` 可访问。
5. 跑下面的四项校验。

## 三、四项交叉校验（不绿不算完）

| # | 检查 | 命令 | 期望 |
|---|---|---|---|
| 1 | 插件已挂载 | `GET /hive/status` | `brand` 有值，`bots` 数量 = 备份里的一致 |
| 2 | 界面可用 | `GET /hive/ui` | 200，HTML 含「工蜂」 |
| 3 | 账本可读 | `GET /hive/groups` → `GET /hive/groups/log?group=<id>` | 群数一致；历史条数 ≥ 1，正文可读 |
| 4 | 写者租约 | 看 `<DSH_HOME>/hivebot/state.lock` | `pid` = 当前宿主进程，`token` 有值 |

四项全绿后，再做一次写入冒烟：新建一个群（`POST /hive/groups/create`），确认出现在列表里，然后删掉测试群（或留作验收记录）。

## 四、安装后自检

```powershell
node tools/verify-install.mjs --port <port>
```

9 个关键文件 sha（归一化换行）必须与仓库一致；不一致说明装的是别的版本。

## 五、回滚

- 代码：`git checkout <旧 commit>` 后重装
- 数据：用部署前备份（`bots.json.bak-*`）覆盖，再停/启宿主
- 两件事必须先后做：**先回代码，再回数据**；只回一半会读出新写的数据形状

## 六、常见失败

| 现象 | 原因 | 处置 |
|---|---|---|
| `state.lock` 属于旧 pid | 上一个进程没退干净 | 等 60 秒，死 pid 会被接管 |
| `/hive/groups` 有群但历史为空 | 账本没恢复 | 恢复 `ledger/`；没有账本会回退 state |
| bots 数比备份少 | 恢复时宿主在写 | 停宿主后重新拷 `bots.json` |
| 安装自检不一致 | pnpm 缓存未刷新 | 删 `node_modules/@local/hive-bot` 后 `install --force` |
