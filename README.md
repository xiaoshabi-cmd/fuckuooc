# fuckuooc

## 验证码登录（本地维护版）

复制 config/config.txt.example 为根目录的 config.txt，填写 USERNAME 为本人手机号，清空 PASSWORD，并确保未设置 UOOC_PASSWORD 环境变量。运行 node start.js --login-only，只打开登录流程。首次请用同一号码完成官网验证，关闭窗口可以取消，保存成功后窗口自动关闭。再次执行可检查会话是否有效。

正常运行 node start.js 或 GUI 时，密码留空会打开可见窗口并复用会话，失效后需重新验证。填写密码仍走原密码流程。会话仅供本项目使用，不会同步到日常浏览器。data/手机号/session.json 含明文登录 Cookie，请勿分享。关闭项目后删除该文件即可清除本机记录。

## 讨论区

先运行 npm run discussion:preview。程序只检查有讨论分值且未达标的课程，显示候选帖编号和字数，不发帖、不写回复历史，也不启动视频或作业。普通模式启用评论后会公开发布，沿用原项目从现有回复或主帖选取文字的方式。请先核对课程规则和内容使用权限。

| 配置项 | 作用 |
| --- | --- |
| DISCUSSION_SCAN_PAGES | 每个分区每轮最多扫描页数，默认 1 |
| DISCUSSION_INTERVAL_MS | 两次评论请求间最短间隔，默认 65000 毫秒 |

讨论没有累计条数或轮数上限。每次成功回复后刷新成绩，达到讨论满分立即停止。无分值的课程跳过。若本轮无可回复的新帖、无法确认进度或成绩异常，暂停本课讨论，不视为满分。成绩更新有延迟时，可能多发回复。

同一次运行跨页、跨区按帖号去重。跳过已关闭、禁用、删除、本人发布，以及本地记录或当前详情页显示本人已回复的帖子。连续失败 5 次或收到限流提示时停止本课讨论。回复记录保存在 data/手机号/discussion_课程ID.json，文件损坏时暂停，避免重复发送。运行 npm run test:discussion 使用模拟接口测试。

## 断点与查漏

每次启动从目录开头检查官网尚未完成的章节。若本地记录与官网冲突，优先复查官网未完成的视频。闯关锁定、加载失败或测验无法确认时，程序继续检查其他可访问章节，并在 data/手机号/pending-课程ID.json 中记录待处理项。处理前置任务后再次启动即可复查。

## 视频调试

运行 node start.js --video-debug，只处理课程中心显示“开始学习”或“继续学习”的课程。此模式关闭评论和作业，章节测验会记入待处理清单，视频内弹题等待手动处理。关闭项目启动的浏览器即可停止。普通模式仍使用原有测验逻辑。

一键全自动完成 [UOOC 联盟](https://uooc.net.cn/) 课程学习，包括视频观看、视频内弹题、测验答题。运行后可最小化窗口，去做自己的事情。该工具修改自[https://github.com/YusongXiao/fuckuooc](https://github.com/YusongXiao/fuckuooc)，添加了自动评论与自动完成作业功能

## ✨ Features

- **自动登录并通过人机验证** — 模拟真人鼠标轨迹，自动完成阿里云智能验证
- **自动扫描待学习课程** — 登录后自动收集所有需要完成的课程
- **三课程并行** — 默认同时进行 3 个课程，多开标签页互不干扰
- **自动完成视频内测验** — 视频播放中弹出的小测验，穷举选项组合自动破解
- **自动完成视频后测验** — 截图题目 → 多模态大模型识图答题 → 自动提交，并通过人机验证
- **测验异常处理** — 无法确认通过时记录待处理项，继续检查后续章节。
- **真正的无人值守** — `node start.js` 之后最小化控制台和浏览器窗口即可，脚本全程自动运行

## 🎬 演示

**自动登录：**

<img src="https://oss.songhappy.cn/fuckuooc/auto_login.gif" width="720" alt="自动登录演示">

**登录后自动同时刷三个课程：**

<img src="https://oss.songhappy.cn/fuckuooc/auto_three_class.gif" width="720" alt="三课程并行演示">

**自动完成视频内测验：**

<img src="https://oss.songhappy.cn/fuckuooc/auto_in_video_test.gif" width="720" alt="视频内测验演示">

**自动完成视频后测验：**

<img src="https://oss.songhappy.cn/fuckuooc/auto_test.gif" width="720" alt="章节测验演示">

## 🚀 快速开始

> **环境要求**：Node.js >= 18（代码使用了原生 `fetch`）

### 1. 克隆项目

```bash
git clone <你的仓库地址>
cd fuckuooc

# 生成本地配置：config.txt 已被 .gitignore 忽略，永远不会被提交
copy config/config.txt.example config.txt
```

### 2. 安装依赖

```bash
npm install
npx playwright install chromium
```

### 3. 编辑配置

打开项目根目录下的 `config.txt`，填写你的信息：

```ini
# UOOC 账号
USERNAME=你的手机号
PASSWORD=你的密码

# LLM 配置（默认走 DeepSeek 官方接口）
API_KEY=你的 DeepSeek API 密钥
MODEL=deepseek-flash
VISION_MODEL=deepseek-flash
RETRY_MODEL=
BASE_URL=https://api.deepseek.com/chat/completions
```

DeepSeek API 密钥获取：<https://platform.deepseek.com/api_keys>

保存后先跑一次自检，它会检查端点、模型名、浏览器通道是否匹配：

```bash
npm run doctor
```

> 章节测验按题分流。文字题使用 MODEL，图片题在内存中截取单题，发送给 VISION_MODEL。DeepSeek 官方默认使用 deepseek-flash，其他端点默认使用主模型。
> 设置 VISION_SUPPORTED=false 可关闭章节测验图片输入。若题图损坏、答案不完整或存在先前作答，程序继续检查后面的题目，保留需复核的题号并停止本卷提交。

### 4. 运行

**命令行模式：**
```bash
node start.js
```

**GUI 模式（推荐）：**
```bash
npm run gui
```

**隐藏 CMD 窗口启动（Windows）：**
```powershell
# 创建桌面快捷方式（首次使用）
powershell -ExecutionPolicy Bypass -File scripts/windows/create-shortcut.ps1

# 或直接双击 scripts/windows/launch-hidden.vbs 启动
```

脚本启动后会自动打开浏览器完成登录、刷课、答题。你可以**最小化窗口**，去做自己的事。

---

## 📋 支持范围

| 类型 | 支持情况 | 说明 |
|---|---|---|
| 视频播放 | ✅ 支持 | 自动进入课程、定位未看视频、2 倍速静音播放并记录进度 |
| 视频中弹出测验 | ✅ 支持 | 穷举选项组合自动提交，直到通过 |
| 视频后测验 | ✅ 支持 | 截图题目 → 多模态大模型识图答题 → 自动提交 |
| 讨论 | ✅ 支持 | 自动复制评论区的其他评论 |
| 考试 | ❌ 不支持 | 不会自动参与或提交考试 |
| 作业 | ✅ 支持 | 自动完成作业内容 |

---

## ⚠️ 注意事项

### 模型要求与限制

默认文字和图片题使用 DeepSeek 官方的 deepseek-flash，通过 OpenAI 兼容的 Chat Completions 接口请求 JSON。图片模型需要支持图片输入。切换到第三方端点时，请同步修改 MODEL 和 VISION_MODEL。

RETRY_MODEL 留空时，测验只尝试一次，不切换模型或自动重交。请求失败、图片损坏或答案数量异常时会记录题号，继续检查下一题，并保留整卷待复核。填写重试模型后，图片题仍使用 VISION_MODEL。

### 配置参考

`config.txt` 支持以下字段（也可通过环境变量设置，config.txt 优先）：

| 字段 | 说明 | 默认值 |
|---|---|---|
| `USERNAME` | UOOC 登录手机号 | （必填） |
| `PASSWORD` | UOOC 登录密码 | 留空使用验证码 |
| `API_KEY` | 大模型 API Key | （必填） |
| `MODEL` | 主模型 | `deepseek-flash` |
| RETRY_MODEL | 仅在官网明确提示未通过时使用，填写后最多重做一次 | 留空，不重做 |
| `BASE_URL` | OpenAI 兼容的 chat/completions 地址（会自动补全路径） | `https://api.deepseek.com/chat/completions` |
| `BROWSER_CHANNEL` | 浏览器通道：`chrome` / `msedge`；留空按 Chrome→Edge→Chromium 回退 | 空 |
| VISION_MODEL | 单独指定图片模型 | DeepSeek 官方使用 deepseek-flash |
| `VISION_SUPPORTED` | 强制声明端点是否支持图像输入 | 按供应商推断 |
| `THINKING_SUPPORTED` | 强制声明是否发送 thinking 参数 | 按供应商推断 |

### 运行须知

- 脚本以**非无头模式**运行（会看到浏览器操作），启动后可最小化窗口，但**请勿手动操作浏览器**
- 视频播放为 2 倍速静音，播放达到 98.5% 或剩余不足 3 秒即判定完成
- 章节测验提交后检查通过提示和目录状态，结果不明确时不再重复提交。
- 讨论、考试、作业不会自动完成，需要人工介入
- 模型答题正确率取决于模型本身的识图和理解能力，无法保证 100% 正确
- 大模型 API 调用会产生费用，请关注用量

---

<details>
<summary><b>🆓 免费获取火山引擎 API Key</b></summary>

火山引擎提供**用户协作计划**，参与后可免费使用 doubao 系列模型。加入条件是同意模型产生的数据可被平台采集用于模型改进。

加入入口：<https://console.volcengine.com/ark/region:ark+cn-beijing/openManagement/rewardPlan>

加入后，前往 API Key 管理页面创建密钥即可：<https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey>

</details>

---

## 🐛 已知问题

### 视频记忆缺陷

脚本通过本地文件记录已播放的视频链接。如果某些视频是用户此前在 UOOC 网页上**手动观看**的（而不是通过本程序），这些记录不会出现在本地文件中。重新运行时，脚本可能会**重复播放**这部分视频。不影响最终学习进度，只是多花一些时间。

### 视频内测验前端小 Bug

视频内弹出测验在自动作答后，前端 UI 可能出现轻微显示异常（如选项高亮状态不一致）。这是 AngularJS 数据绑定层面的问题，**仅影响前端显示，不影响答题结果和后端记录**，可忽略。

---

## 📁 项目结构

```
start.js                 # 命令行入口
config.txt               # 本地配置，不提交
config/                  # 配置模板
data/                    # 各账号的登录状态和学习记录，不提交
docs/                    # 原理、规划、审查报告和上游同步说明
electron/                # 桌面应用及界面资源
utils/                   # 登录、课程、视频、测验和模型调用
scripts/                 # 静态检查和配置诊断
  windows/               # Windows 启动器和快捷方式生成脚本
test/                    # 单元测试、浏览器测试和模型联调
```

如需详细了解实现原理，请移步 [原理.md](docs/原理.md)。

---

## 🛠 开发与自检

```bash
npm run doctor    # 配置自检（加 --ping 可测试 Key 与端点连通性）
npm run check     # 静态检查：语法、疑似密钥、悬空 require、循环依赖
npm test          # 单元测试（node:test，零依赖）
npm run verify    # check + test
```

三个命令都不需要额外依赖，CI 配置见 `.github/workflows/ci.yml`。
与上游仓库的同步策略（只 cherry-pick）见 [FORK.md](docs/FORK.md)。

---

## 💬 反馈与讨论

有任何问题欢迎在 [Issue](https://github.com/btop251/fuckuooc/issues) 中讨论。

---

## ⚖️ 免责声明

- 本项目仅用于浏览器自动化、页面流程分析与个人技术研究，请在遵守学校、平台、课程规则及适用法律法规的前提下使用。
- 使用者应自行承担因使用本项目产生的账号、课程、成绩、纪律、合规与费用风险。
- 章节测验的答案正确率由所配置模型的识图和理解能力决定，无法保证正确率、稳定性或可用性。
- 当模型识别失败、页面结构变化、网络异常、验证码策略变化或平台风控升级时，脚本可能暂停并记录待处理项。
- 大模型接口通常按量计费，截图上传与多次重试都会产生额外费用。

## 📄 许可证

本项目采用 MIT License，详见 [LICENSE](LICENSE)。
