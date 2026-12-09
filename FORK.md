# 仓库关系与上游同步

本仓库是三层 fork 链的最外层。上游由他人维护，本仓库只做**选择性吸收**，不做整体合并。

## 一、拓扑

```
YusongXiao/fuckuooc    源头（source）  原版，仍有维护
        │
        ▼
btop251/fuckuooc       父仓库（upstream）新增评论 + 作业；2026-09 后停止维护
        │
        ▼
xiaoshabi-cmd/fuckuooc 本仓库（origin）新增 Electron GUI、无窗口启动、打包
        │
        ▼
本地工作区
```

## 二、远端

| remote | URL | 用途 | 会推送吗 |
|---|---|---|---|
| `origin` | https://github.com/xiaoshabi-cmd/fuckuooc.git | 自己的 fork | 是（仅自己） |
| `upstream` | https://github.com/btop251/fuckuooc.git | 父仓库，**: 只 fetch** | **否** |
| `source` | https://github.com/YusongXiao/fuckuooc.git | 源头，**只 fetch** | **否** |

> 本仓库已设为**私有**。`config.txt` 已被 `.gitignore` 忽略且不再跟踪，
> 但历史提交里仍有早期凭据，账号密码与 API Key 必须自行轮换。

## 三、当前基线（2026-12-09）

| 引用 | 提交 | 说明 |
|---|---|---|
| `origin/main` | `d5f4108` | 已合入（两个提交都是 config.txt / REPORT.md 脱敏） |
| `upstream/main` | `d8c2853` | 父仓库最后一笔只改了 README 标题，**无功能价值** |
| `source/main` | `ec472a0` | 源头最新，领先本地约 11 个提交 |

## 四、同步 SOP

### 1. 网络（必要时）

本机代理端口为 7897，git 的 schannel 后端在受限环境下会报
`schannel: AcquireCredentialsHandle failed`，改用 openssl 后端即可：

```powershell
git -c http.sslBackend=openssl -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 fetch --all --prune
```

也可以把这三项写进本仓库的局部配置（不影响其它项目）：

```powershell
git config --local http.sslBackend openssl
git config --local http.proxy http://127.0.0.1:7897
git config --local https.proxy http://127.0.0.1:7897
```

### 2. 看上游多了什么

```powershell
git log --oneline HEAD..source/main        # 源头有、本地没有
git log --oneline HEAD..upstream/main      # 父仓库有、本地没有
git log --oneline source/main..HEAD        # 本地独有（GUI 等）
```

### 3. 只 cherry-pick，不 merge

```powershell
git cherry-pick -n <sha>     # -n 便于先看冲突再决定
git diff --staged
git commit -m "..." -m "(cherry picked from commit <sha>)"
```

冲突是常态：本地 `login.js`、`quiz.js`、`module.js` 已与上游明显分叉。
冲突时**优先保留本地结构**，只把上游的语义搬过来，并在 commit message 里注明来源。

## 五、已评估的上游提交

| 提交 | 内容 | 处置 |
|---|---|---|
| `a6c0709` | `.gitignore` 加 config.txt、新增模板 | 已用更彻底的方式实现（停止跟踪 + 内置模板 + 打包排除） |
| `d871f66` | 验证码延迟、测验成功弹窗 | **已移植** `confirmQuizSubmission`；`handleCaptcha` 未改（本地已有提前成功判定，上游版本反而更慢） |
| `8121b02` | 刷新后重试课程发现 | **已移植**（课程发现重试 3 次） |
| `8083ac0` | 重试时直连课程中心 | **已移植**（`gotoCourseCenter`） |
| `ec472a0` | 按模型配置 reasoning effort | **已吸收**进统一请求层（推理模型不带采样参数、thinking 按供应商开关） |
| `52895fa` | 填空 / 简答题型 | 未移植：本地 `quiz.js` 已有 `recognizeTextAnswers` / `fillTextAnswers`，需人工对比后择优 |
| `6a63af4` | 接入 OpenAI SDK | 未移植：统一请求层已消除重复，且不引入新依赖 |
| `d8c2853` | 父仓库 README 吐槽 | 跳过 |

## 六、注意

- 不要向 `upstream` / `source` 推送。
- 不要 `git merge source/main`：会把上游结构与本地 GUI 层揉在一起。
- 拉取后先跑 `npm run doctor` 与 `npm run verify`。
