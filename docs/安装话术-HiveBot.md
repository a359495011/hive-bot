# HiveBot 安装话术（客户复制版）

> 用途：客户拿到 `hive-bot-<版本>.tgz` 后，把下面整段复制给 DSH，让它自己装并自检。
> 纪律：任一步失败、校验值对不上，**立即停止并回报原文，不许重试、不许跳过**。
> 校验值由发布方填写，客户不需要理解。

## 一、发布方先填三个值

| 占位 | 填什么 |
|---|---|
| `{{VERSION}}` | 例如 `0.3.0` |
| `{{TGZ_URL}}` | 正式下载地址（`https://` 开头；试点可给本机绝对路径，但要标注“仅首次”） |
| `{{SHA256}}` | 整包 SHA-256（`Get-FileHash` / `shasum -a 256`） |

生成方法：

```powershell
Get-FileHash .\hive-bot-0.3.0.tgz -Algorithm SHA256
```

## 二、给客户的话术（整段复制）

```text
请帮我安装 HiveBot {{VERSION}}，严格按顺序执行；任一步失败、命令异常或校验值对不上，必须立即停止并回报原始报错，不许自动重试、不许跳过。

1. 定位 DSH 入口（不写死路径）：
   - 在 DSH 安装目录的 runtime/cli/bin 及相关子目录下查找 dsh 可执行文件，先回报找到的完整路径，再继续。

2. 下载并校验：
   - 地址：{{TGZ_URL}}
   - 预期整包 SHA-256：{{SHA256}}
   - 下载后先算整包 SHA-256，完全一致才继续；不一致立即停止并删除该文件。

3. 安装：
   - 用官方 URL 安装（dsh plugin --profile <你的 profile> add {{TGZ_URL}}）。
   - 装完检查 profile 的 package.json 里 hive-bot 的写法必须是 https:// 开头；若写成 file: 或临时目录，立刻改回 URL 并重装。

4. 自检三条，逐条贴原文（缺一不可）：
   - 版本：dsh plugin list 输出里 hive-bot 的版本号，须等于 {{VERSION}}
   - 落盘一致性：算出 <profile>/node_modules/@local/hive-bot/index.js 的 SHA-256 与文件字节数，并与包内 package/index.js 逐字节比对，贴出两个值和比对结论
   - 页面文件存在：<profile>/node_modules/@local/hive-bot/ 下必须存在 ui.html、home.html、workbench.html、assets/avatar-whale-final.png

5. 重启 DSH 后回报：打开左下 🐳 能否看到「HiveBot」主脑卡。
```

## 三、我们这边的等价自检

客户看不到的细节，我们自己在仓库里跑：

```powershell
node tools/verify-install.mjs --port <宿主端口>
```

期望：9/9 通过 + 4 项「存在」。

## 四、为什么要写这条话术

- 客户不用懂命令行，复制一段就装完
- 每一步都有可核对的值（大小、SHA、三条自检）
- 失败立即停，不留半装状态

## 五、诚实标注

- 发布地址目前**没有公网托管**（`NOT_RUN`），试点阶段只能给本机 tgz 路径
- Windows / macOS 差异未实测（`NOT_RUN`），话术里不写死平台细节
