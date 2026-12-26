<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 680px)" srcset="docs/readme/banner-mobile-still.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/banner-still.png">
  <source media="(max-width: 680px)" srcset="docs/readme/banner-mobile.gif">
  <img src="docs/readme/banner.gif" width="100%" alt="Echidna Web：主控规划共享任务图，复用子 Session 执行，验收后解锁后续任务。流程示意图。">
</picture>

<p align="center"><strong>给主控一个目标，让任务图串起计划、执行与验收。</strong></p>

<p align="center">
  <a href="#start">安装</a>　/　
  <a href="#command-map">任务地图</a>　/　
  <a href="#workspace">对话与观察</a>　/　
  <a href="#architecture">架构</a>　/　
  <a href="docs/guide.md">使用手册</a>
</p>

<p align="right"><sub>原创流程示意 · <a href="docs/readme/banner-still.png">静态封面</a> · <a href="docs/readme/README.md">图片来源</a></sub></p>

**试用分支 · [能力画像与离线演示](docs/guide.md#capability-profiles)**

点开 **Capabilities** 查看模型配置与目录声明、当前渠道的最近观测、文档核验和结论变化。
试用需配套同一分支的原生程序。下方默认安装入口使用主分支。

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

<details>
<summary>接入真实项目 / 从源码开发</summary>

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

只需要原生 CLI？[三平台 Release →](https://github.com/F0und-icu/echidna-agent/releases/latest)

</details>

<a id="command-map"></a>

## 01 / 一张任务图，一组可复用的 Session

<a href="docs/readme/command-map.png"><img src="docs/readme/command-map.png" width="100%" alt="当前 Command Map 的离线界面示例：五个依赖任务、两个可复用子 Session、任务状态与归属。"></a>

<p align="center"><strong>主控规划 → 发布任务 → 子 Session 领取 → 汇报 → 主控验收 → 解锁依赖</strong></p>

主控先设计子 Agent 的人格与工作方法，再选择模型和思考强度。子 Session 读取同一张图领取就绪任务，完成后汇报，保留人格与记忆继续接单。

遇到原因未明的问题，主控可以先验证几个假设，再引用已验收的报告派生下一轮任务。例如确认导入数据完整后，继续排查过滤条件，修复后用原始数据复核。点 **Path** 查看各步的发现和选路理由。任务完成后可按验收条件回看整条推进路径，其他分支保留在 **Other branches**。

选择任务后，点 **Fit path** 看前置任务和后续依赖，点 **Inspect** 在大图或手机上打开详情。用 **List** 按状态筛选，点列表里的任务可回到地图定位。

<p align="right"><sub>隔离离线示例 · <a href="docs/task-graph.md">任务图协议与验收记录 ↗</a> · <a href="docs/guide.md#command-map">调度与恢复 ↗</a></sub></p>

<a id="workspace"></a>

## 02 / 点开任意 Session，看见完整过程

<a href="docs/readme/session-detail.png"><img src="docs/readme/session-detail.png" width="100%" alt="当前任务地图的离线界面示例：选择任务后打开子 Session 的对话，阅读 Markdown 表格、代码与工作报告。"></a>

对话、工具输出、发送的提示词和模型响应都可以查看。任务地图中的对话窗口可移动、放大，也能进入独立 Session 页面。

Chat 运行时可以打开其他会话继续工作，侧栏会显示后台任务的进度和完成状态。各会话保留自己的草稿和模型选择。支持 Responses 和流式 Chat Completions，模型可按连接筛选、搜索或手动填写部署 ID。

按 **⌘B / Ctrl+B** 隐藏或恢复侧栏，按 **⌘K / Ctrl+K** 在页面、Chat 和任务地图之间快速切换。工作台保留前台和最近三个空闲 Chat 的连接，运行中的任务单独保留。回到最近的对话时会先显示上次阅读的位置，确认连接后即可继续输入。

在对话标题旁点秒表查看本轮各阶段耗时，在 Requests 中可按编号、角色或状态筛选并切回 **Latest** 跟随最新请求。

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

## 03 / Web 管调度，Harness 管执行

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
