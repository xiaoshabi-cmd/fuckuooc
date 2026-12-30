# FuckUOOC

面向 UOOC 优课联盟的课程学习工具。使用 Playwright 操作浏览器，支持命令行和 Electron 桌面界面。脚本会查找课程中心里标有「开始学习」或「继续学习」的课程，检查未完成章节，并按账号保存观看记录和待处理清单。

**第一次使用，建议先验证登录，再选择运行模式。** 普通模式可能提交测验。讨论和作业默认关闭，开启后可能公开发言或提交作业。请确认课程允许相关操作，并自行核对结果。

## 选择运行模式

| 目的 | 在项目根目录运行 | 实际行为 |
| --- | --- | --- |
| 验证登录 | `node start.js --login-only` | 只登录并保存会话，成功后自动关闭窗口 |
| 检查视频播放 | `node start.js --video-debug` | 播放视频并记录进度。视频弹题等待手动处理，章节测验记入待处理清单，不运行讨论或作业 |
| 预览讨论 | `npm run discussion:preview` | 显示候选帖编号和字数，不发帖，不启动学习或作业 |
| 正常运行 | `npm start` | 在交互式终端中依次选择学习与测验、讨论、作业，回车采用配置值 |
| 打开桌面界面 | `npm run gui` | 编辑配置、启动或停止任务、查看日志，需要安装开发依赖 |

命令行的三个专用模式不能组合使用。非交互环境或设置 `ENABLE_CONSOLE_MENU=false` 时，普通模式直接使用配置文件中的开关。

## 快速开始

### 1. 安装

需要 Git、Node.js 18 或更高版本和 npm。以下命令以 Windows PowerShell 为例。

```powershell
git clone https://github.com/xiaoshabi-cmd/fuckuooc.git
cd fuckuooc
npm ci
if (-not (Test-Path config.txt)) {
    Copy-Item config/config.txt.example config.txt
}
```

仅使用命令行时，可将 `npm ci` 换成 `npm ci --omit=dev`。默认依次尝试本机 Chrome、Edge 和 Playwright Chromium。若前两者都未安装，可运行 `npx playwright install chromium`。

### 2. 配置账号并验证登录

编辑根目录的 `config.txt`。已有配置可对照[配置模板](config/config.txt.example)补充新字段，无需覆盖整个文件。

```ini
USERNAME=你的手机号
PASSWORD=
```

运行 `node start.js --login-only`，在打开的官网窗口中用同一手机号完成短信验证。看到「已保存 UOOC 登录状态」后，再次运行该命令可检查会话是否复用。

- **验证码登录**：保持 `PASSWORD` 为空，并确保没有设置 `UOOC_PASSWORD` 环境变量。会话失效时需要重新验证。仅登录模式没有倒计时，普通模式等待验证的时限为 5 分钟。
- **密码登录**：填写 `PASSWORD` 后，普通模式使用密码登录。`--login-only` 仍使用验证码流程。

### 3. 配置模型

仅验证验证码登录时无需模型密钥。使用桌面界面或模型答题前，请在 `config.txt` 中填写 `API_KEY`。

```ini
API_KEY=你的密钥
BASE_URL=https://api.deepseek.com/chat/completions
MODEL=deepseek-flash
VISION_MODEL=deepseek-flash
RETRY_MODEL=
```

| 字段 | 用途 |
| --- | --- |
| `MODEL` | 首次处理文字题的模型 |
| `VISION_MODEL` | 处理单题截图的模型。更换服务商时请同时核对模型名和接口地址 |
| `VISION_SUPPORTED` | 留空时自动判断。设为 `false` 可关闭章节测验的图片输入 |
| `RETRY_MODEL` | 默认留空，不自动重做。填写后，官网明确提示未通过时最多重做一次，图片题仍使用图片模型 |

`npm run doctor` 检查本地配置，不调用模型。需要验证密钥和接口时运行 `npm run doctor -- --ping`，这会发送一次模型请求。题目文字或截图会发给配置的模型服务商，可能产生费用。

## 运行与进度

### 视频和章节测验

模板默认开启 `ENABLE_LEARNING=true`，包含视频和测验。第一次调试可将 `MAX_COURSES=1`，只检查第一门可学习课程。设为 `0` 不限制课程总数。`COURSE_CONCURRENCY` 控制同时运行的课程数，模板值为 `4`。

每次启动都会从目录开头检查未完成章节。官网仍标记未完成的小节会重新检查，即使本地已有观看记录。遇到闯关锁定，先在官网确认前置视频和测验是否完成。

章节测验遇到已有作答、题图加载失败或无法确定选项时，会继续检查其余题目，并保留整卷待复核。**选项匹配成功不代表答案正确。** 最终成绩和完成状态以官网为准。

### 讨论和作业

- **讨论**（`ENABLE_DISCUSSION=false`）：建议先运行预览。开启后会从现有回复或主帖选取文字并公开回复，请确认内容使用权限。每次成功回复后刷新成绩，无计分要求或已满分的课程会跳过。
- **停止条件**：没有累计回复条数或轮数上限。无新帖可回复、成绩刷新异常、连续失败 5 次或触发限流时，暂停本课讨论。成绩同步延迟可能导致额外回复。
- **讨论间隔**：`DISCUSSION_INTERVAL_MS=65000` 表示两次请求至少间隔 65 秒。`DISCUSSION_SCAN_PAGES=1` 表示每轮扫描每个分区的第一页。
- **作业**（`ENABLE_HOMEWORK=false`）：开启后可能自动提交。用 `HOMEWORK_MAX_TASKS` 限制处理数量，`0` 表示不限。

## 本地数据与排查

源码运行时，以下记录位于 `data/<手机号>/`。根目录的 `config.txt` 和整个 `data/` 已被 Git 忽略。**请勿分享配置文件、会话文件或包含个人信息的日志。**

| 文件 | 用途 |
| --- | --- |
| `session.json` | 本项目使用的登录 Cookie。关闭程序后删除该文件可清除本机会话 |
| `<课程ID>.txt` | 本地视频观看记录 |
| `pending-<课程ID>.json` | 需要复查的章节、题号或失败原因 |
| `discussion_<课程ID>.json` | 讨论回复历史，用于去重 |

| 遇到的问题 | 建议检查 |
| --- | --- |
| 找不到课程 | 确认官网课程中心是否有「开始学习」或「继续学习」。复习、查看成绩和查看课程入口不参与调度 |
| 浏览器无法启动 | 将 `BROWSER_CHANNEL` 留空以自动选择，或指定 `chrome`、`msedge`。验证码登录会打开可见窗口 |
| 任务结束但课程未完成 | 查看对应的待处理清单，核对官网进度，处理前置任务后再运行 |
| 桌面界面提示找不到 Electron | 在项目根目录运行完整的 `npm ci`，再运行 `npm run gui` |

## 开发与反馈

| 命令 | 用途 |
| --- | --- |
| `npm run verify` | 静态检查和单元测试 |
| `npm run test:discussion` | 用模拟接口验证讨论流程，不会真实发帖 |
| `node test/traversal.browser.js` | 在本地模拟页面验证章节遍历，默认使用 Edge |
| `node test/quiz.live.js` | 使用自拟题调用已配置的模型，可能产生费用 |

提交问题时，请在 [Issues](https://github.com/xiaoshabi-cmd/fuckuooc/issues) 中说明运行模式、复现步骤、预期行为和脱敏后的错误信息。

本项目基于 [YusongXiao/fuckuooc](https://github.com/YusongXiao/fuckuooc) 修改。源仓库已不再维护。另见[实现原理](docs/原理.md)、[上游同步说明](docs/FORK.md)和 [MIT 许可证](LICENSE)。
