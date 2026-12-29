<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 680px)" srcset="docs/readme/banner-mobile-still.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/banner-still.png">
  <source media="(max-width: 680px)" srcset="docs/readme/banner-mobile.gif">
  <img src="docs/readme/banner.gif" width="100%" alt="Echidna Web：主控规划共享任务图，复用子 Session 执行，验收后解锁后续任务。流程示意图。">
</picture>

<p align="center"><strong>给主控一个目标，跟踪每次验证、改道与验收。</strong></p>

<p align="center">
  <a href="#start">安装</a>　/　
  <a href="#command-map">任务地图</a>　/　
  <a href="#knowledge">知识与推理</a>　/　
  <a href="#workspace">对话与观察</a>　/　
  <a href="#architecture">架构</a>　/　
  <a href="docs/guide.md">使用手册</a>　/　
  <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="right"><sub>原创流程示意 · <a href="docs/readme/banner-still.png">静态封面</a> · <a href="docs/readme/README.md">图片来源</a></sub></p>

Echidna Web 是运行在本机的个人 Agent 工作台。日常工作可以直接打开 **Chat**。遇到需要多次验证的问题，进入 **Command Map**，给出目标、权限和验收条件。主控可以根据新证据调整计划，最终报告会列出支撑各项结论的工作。

<a id="start"></a>

## 一条命令，安装完整工作台

**macOS / Linux · 同时下载 Harness + Web，从源码构建。**

```sh
curl -fsSL https://raw.githubusercontent.com/F0und-icu/echidna-web/main/scripts/install.sh -o install-echidna.sh && bash install-echidna.sh
```

需要 curl、Bash、Git、Rust/rustup、C 编译工具、Node.js 22.16+ 和 npm。首次安装需要编译时间。[更新、目录与固定版本 →](docs/guide.md#installation)

```sh
"$HOME/.local/bin/echidna-web" --demo
```

启动离线示例后，打开 **[localhost:8765](http://127.0.0.1:8765)**。

升级时重跑同一安装命令，配套更新两个仓库的 `main`。使用新版的知识图、上下文选择和终端时，请保留配套 CLI。旧版 CLI 可能无法继续读取新版会话。

<details>
<summary>接入真实项目 / 从源码开发</summary>

首次使用空项目，在项目根目录运行一次 `"$HOME/.local/bin/echidna" init`。已有项目直接使用原目录和配置。

```sh
"$HOME/.local/bin/echidna-web" --project /path/to/project --config /path/to/provider.toml
```

安装器已绑定配套 CLI。真实任务使用你配置的模型服务；`--port` 可修改端口。

```sh
git clone https://github.com/F0und-icu/echidna-web.git
cd echidna-web
npm ci && npm run build
export ECHIDNA_BIN=/path/to/echidna
npm start -- --demo
```

查看 [Harness 源码和 CLI 构建说明](https://github.com/F0und-icu/echidna-agent#快速开始)。单独发布的 CLI 压缩包可能早于当前工作台。

</details>

<a id="command-map"></a>

## 01 / 从一个问题开始，逐步验证

<a href="docs/readme/command-map.png"><img src="docs/readme/command-map.png" width="100%" alt="当前 Command Map 的离线界面示例：五个依赖任务、两个可复用子 Session、任务状态与归属。"></a>

<p align="center"><strong>主控规划 → 发布任务 → 子 Session 领取 → 汇报 → 主控验收 → 解锁依赖</strong></p>

主控为子会话选择模型和思考强度，检查输入类型、上下文和渠道状态。子会话原子认领已就绪的任务，提交检查结果和证据。主控审核后，可以继续拆解、退回补证或结束分支。

例如排查月末账差，可先并行核账和开发工具。若重复导出只能解释部分差额，主控可以沿用核账结果追查退款，也可以换一个会话，仅凭原始流水重新判断。改换思路时，用户的目标、权限和验收条件继续生效。

选择任务后，点 **Fit path** 看前置任务和后续依赖，点 **Inspect** 在大图或手机上打开详情。用 **List** 按状态筛选，点列表里的任务可回到地图定位。

<p align="right"><sub>隔离离线示例 · <a href="docs/task-graph.md">任务图协议与验收记录 ↗</a> · <a href="docs/guide.md#command-map">调度与恢复 ↗</a></sub></p>

<a id="knowledge"></a>

## 02 / 在同一个 Mission 里切换三种视图

| 想核对什么 | 打开哪个视图 |
| --- | --- |
| 谁在处理，下一步还缺什么？ | **Task graph** 显示任务、执行者、依赖和审核进度。点 **Path** 查看关键步骤与其他分支。 |
| 结论来自哪里，有没有相反证据？ | **Knowledge graph** 区分原件、观测、事实、假设和待解问题。可按版本追溯修订，从 **Provenance** 回到来源任务。 |
| 为什么换了方向，最终依据是什么？ | **Reasoning map** 展示已记录的判断与检查。**Verified path** 沿每项验收引用的报告和实际依赖回看。 |

同一 Mission 的子任务共用一张知识图。不同 Mission 即使使用同一文件或执行者，也不会自动继承彼此的判断。侧栏 **Knowledge → Reviewed project library** 汇集可复用的已审核资料，主控可指定条目供新任务参考。

主控按任务选择 **Shared**、**Evidence only**、**Independent** 或 **Synthesis**，分别用于沿用关联、只看原件、独立判断或综合比较。是否额外调用模型挑选历史由主控逐条决定。查看图和维护索引本身不产生模型请求。[知识来源、选择范围与验收路径 →](docs/guide.md#knowledge)

<a id="workspace"></a>

## 03 / 切换会话，查看它的模型、终端和结果

<a href="docs/readme/session-detail.png"><img src="docs/readme/session-detail.png" width="100%" alt="当前任务地图的离线界面示例：选择任务后打开子 Session 的对话，阅读 Markdown 表格、代码与工作报告。"></a>

| 入口 | 可以做什么 |
| --- | --- |
| **Chat → Context** | 为当前 Chat 开关额外的历史选择请求。关闭后继续使用本地上下文，正在运行的终端保持连接。 |
| [**Capabilities**](docs/guide.md#capability-profiles) | 对照配置、模型目录、近期服务观测与变更记录。在 **Runtime** 查看所选会话上报的工具、MCP 连接和终端。 |
| [**Terminal**](docs/guide.md#agent-terminals) | **Command history** 逐项显示命令回执。**Agent terminals** 只读展示所选会话的活动进程。Unix 脚本可通过原生入口请求第二个终端，工作台收到观测后自动分屏。 |
| **Command Map → Results** | 查看所选会话的报告、检查和留存原件。主控以原生工具提交的最终答复也保存在这里。 |

Chat 运行时可以打开其他会话继续工作，侧栏会显示后台任务的进度和完成状态。各会话保留自己的草稿和模型选择。支持 Responses 和流式 Chat Completions，模型可按连接筛选、搜索或手动填写部署 ID。

按 **⌘B / Ctrl+B** 隐藏或恢复侧栏，按 **⌘K / Ctrl+K** 在页面、Chat 和任务地图之间快速切换。工作台保留前台和最近三个空闲 Chat 的连接，运行中的任务单独保留。回到最近的对话时会先显示上次阅读的位置，确认连接后即可继续输入。

在对话标题旁点秒表查看本轮各阶段耗时，在 Requests 中可按编号、角色或状态筛选并切回 **Latest** 跟随最新请求。

在 **Manage Sessions** 中可单独删除会话。[Reset Project](docs/guide.md#一次清空整个工作台) 会永久清除当前项目的会话、任务图、记忆和用量，不留备份。项目工作文件、共享配置和共享凭据保留。

<p align="right"><sub>隔离离线界面示例 · <a href="docs/guide.md#workspace">工作区 ↗</a> · <a href="docs/guide.md#models">模型选择 ↗</a></sub></p>

<details>
<summary>独立 Chat：Markdown 输出与请求响应</summary>

<a href="docs/readme/workspace.png"><img src="docs/readme/workspace.png" width="100%" alt="原生 CLI 与本地测试 Provider 的离线 Chat 演示：Markdown 对话、工具过程、模型选择与捕获的响应。"></a>

</details>

<picture>
  <source media="(max-width: 680px)" srcset="docs/readme/capabilities-mobile.svg">
  <img src="docs/readme/capabilities.svg" width="100%" alt="四项能力图解：共享任务图；共享可用模型、每个 Session 独立选择；人格和方法更新重载；请求、响应与用量可查看。">
</picture>

<p align="center"><sub>Chat 与 Command Map 共用 Provider 配置；主控模型由用户选择，子 Session 模型由主控管理。</sub></p>

<a id="architecture"></a>

## 04 / Web 管调度，Harness 管执行

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 680px)" srcset="docs/readme/architecture-mobile-still.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/architecture-still.png">
  <source media="(max-width: 680px)" srcset="docs/readme/architecture-mobile.gif">
  <img src="docs/readme/architecture.gif" width="100%" alt="架构示意：Web 维护共享任务图和显示归档，经进程与 JSONL 连接主控和子 Session；每个原生 Session 各有一个 AgentLoop，负责模型请求、工具和项目文件。">
</picture>

<p align="right"><sub>架构示意 · 静态图：<a href="docs/readme/architecture-still.png">宽屏</a> / <a href="docs/readme/architecture-mobile-still.png">手机</a> · <a href="docs/guide.md#architecture">源码导览 ↗</a></sub></p>

<p align="center">
  <a href="docs/guide.md">使用手册</a>　/　
  <a href="docs/guide.md#configuration">配置与模型</a>　/　
  <a href="docs/guide.md#data">数据与存储</a>　/　
  <a href="https://github.com/F0und-icu/echidna-agent">Harness</a>　/　
  <a href="https://github.com/F0und-icu/echidna-web/issues">反馈</a>
</p>
