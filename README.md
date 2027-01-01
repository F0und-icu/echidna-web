<p>
  <a href="docs/readme/banner-still.png"><picture>
    <source media="(prefers-reduced-motion: reduce) and (max-width: 680px)" srcset="docs/readme/banner-mobile-still.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/banner-still.png">
    <source media="(max-width: 680px)" srcset="docs/readme/banner-mobile.gif">
    <img src="docs/readme/banner.gif" width="100%" alt="Echidna Web · 规划有图，协作有迹。沿任务路线从目标走到验收，保留被排除的分支。">
  </picture></a>
</p>

<p align="center"><strong>让多个会话协作，按证据验收任务。</strong></p>

<p align="center">
  <a href="#start">安装</a> ·
  <a href="#workspace">对话</a> ·
  <a href="#command-map">任务</a> ·
  <a href="#knowledge">知识</a> ·
  <a href="#terminal">终端</a> ·
  <a href="#architecture">架构</a>
</p>

<a id="start"></a>

## 在本机试用

**Echidna Web** 是 [Echidna Agent](https://github.com/F0und-icu/echidna-agent) 的浏览器工作台。用 Chat 调试代码，用 Command Map 分头验证问题。[使用手册 ↗](docs/guide.md)

在 macOS 或 Linux 上，从两个仓库的 `main` 安装 CLI 和 Web。演示无需账号。

```sh
curl -fsSL \
  https://raw.githubusercontent.com/F0und-icu/echidna-web/main/scripts/install.sh \
  -o install-echidna.sh
bash install-echidna.sh
"$HOME/.local/bin/echidna-web" --demo
```

首次构建需要联网。请预先安装 curl、Bash、Git、Rust 和 rustup、C 编译工具、Node.js 22.16+ 及 npm。

打开 **[127.0.0.1:8765](http://127.0.0.1:8765)**。演示会在临时项目 **Field notes** 里读一份笔记。展开 **Activity** 看文件读取，或进入 **Command map → New mission** 试跑双执行者示例。本机脚本提供模型回复。按 `Ctrl+C` 退出，演示项目随即清理。

<details>
<summary><strong>接入自己的项目</strong>　指定项目目录与模型配置</summary>

先按[模型接入指南](https://github.com/F0und-icu/echidna-agent/blob/main/guides/setup.md#2-配置模型)准备 `provider.toml` 和对应凭据。停掉演示，在项目根目录运行下列命令。已有 Echidna 项目跳过 `init`。

```sh
"$HOME/.local/bin/echidna" init
"$HOME/.local/bin/echidna-web" \
  --project "$PWD" \
  --config "$HOME/.config/echidna/provider.toml"
```

服务只监听本机回环地址。工具以你的系统账号运行，远程模型会收到本轮选入请求的内容。工作台在本机保存对话、请求与响应记录，适合单人使用。[数据位置与记录范围](docs/guide.md#data)

</details>

<details>
<summary>更新、指定版本或从源码启动</summary>

重跑安装脚本会更新两个组件。正在运行的服务会继续使用原版本，等任务结束后再重启。要复现某个组合，可同时指定 `--harness-ref` 和 `--web-ref`。旧版 CLI 可能无法恢复新版会话。[安装目录与版本选项](docs/guide.md#installation)

开发时可使用独立构建的 [Echidna CLI](https://github.com/F0und-icu/echidna-agent#快速开始)。把 `ECHIDNA_BIN` 换成本机可执行文件的绝对路径。

```sh
git clone https://github.com/F0und-icu/echidna-web.git
cd echidna-web
npm ci
npm run build
export ECHIDNA_BIN=/path/to/echidna
npm start -- --demo
```

</details>

<p>
  <a href="docs/readme/capabilities.svg"><picture>
    <source media="(max-width: 680px)" srcset="docs/readme/capabilities-mobile.svg">
    <img src="docs/readme/capabilities.svg" width="100%" alt="Chat 查看对话与请求，Command Map 负责派工与验收，Knowledge 追溯证据和分歧，Terminal 区分进程与回执。">
  </picture></a>
</p>

<a id="workspace"></a>

## 01 / 在 Chat 里看清一次请求

在演示对话里试试这句话。它会触发两条本地命令。展开 **Activity** 看执行过程，到 **Terminal → Command history** 核对两个退出结果，再从 **Requests** 按编号查回原始请求和响应。

> Run the two release checks and show the JSON result.

[![Field notes 启动后的工作区。笔记摘要与 Context 开关在上方，下方是请求检查器和项目记忆。](docs/readme/workspace.png)](docs/readme/workspace.png)

<p align="right"><sub>Field notes · 内置演示初始画面 · <a href="docs/readme/workspace.png">查看原图</a> · <a href="docs/guide.md#workspace">工作区指南 ↗</a></sub></p>

**让当前会话在后台继续。** 用 `⌘K` 或 `Ctrl+K` 搜索另一条对话，切回来时可以继续编辑草稿。每条会话保留自己的模型选择。`⌘B` 或 `Ctrl+B` 收放侧栏。

<details>
<summary>选模型、切换 Context、查看耗时和用量</summary>

- **模型**　输入框下方可选模型和思考强度。在 [Capabilities](docs/guide.md#capability-profiles) 对照配置、服务目录和最近的可用性记录。`Unknown` 表示证据不足。
- **上下文**　开启 **Context** 时，新 Chat 首轮没有可选资料就直接开始，有历史时再调用模型选择。关闭后由本地逻辑保留相关历史、当前任务和必要约束。忙碌时改动会排队，等本轮结束后生效。
- **容量与压缩**　点击输入框旁的百分比查看剩余空间、超限原因和工具占用。在 Chat 或 Command Map 主控会话里可单独切换 **Automatic compaction**。默认开启，高压力时会额外请求模型生成摘要。详见[容量与恢复](docs/guide.md#recovery)。
- **用量**　点标题旁的秒表看各阶段耗时。**Billing** 展示服务返回的用量，缺失值保留为未知。

[模型与思考档位](docs/guide.md#models) · [订阅登录](docs/guide.md#subscription) · [图片与音频](docs/guide.md#图片与音频) · [项目与会话 MCP](docs/guide.md#configuration)

</details>

<a id="command-map"></a>

## 02 / 任务图与验收路径

**同一个 `timeout = 5`，SDK 升级后为什么几乎立刻超时？** 把排查过程放进一个 Mission，先写清目标、允许的操作和验收条件。

> 只读本地样例，测量结果写入测试目录，不访问网络。找出差异，给出保持 5 秒超时的新配置。验收时列出两版的输入和换算结果，证明它们都得到 5000 ms。

<p>
  <a href="docs/readme/command-map.png"><picture>
    <source media="(max-width: 680px)" srcset="docs/readme/verified-mobile.png">
    <img src="docs/readme/command-map.png" width="100%" alt="SDK 升级排查。桌面任务图保留了被排除的导入分支，移动视图列出最终验收引用的四步。">
  </picture></a>
</p>

<p align="right"><sub>SDK upgrade · 独立离线样例 · <a href="docs/readme/command-map.png">完整任务图</a> · <a href="docs/readme/verified-mobile.png">手机验收路径</a> · <a href="docs/readme/README.md">截图来源 ↗</a></sub></p>

第 01 步确认导入后仍是 `5`，排除了读取错误。主控换了一条路线，从原件重新检查单位。旧版把 `5` 当作秒，新版把它当作毫秒。给新版传入 **5000**，两边才都得到 **5000 ms**。

**五项检查都通过了，为什么验收只用了四步？** 打开 **Task map → Path**。最终报告只依赖第 02 至 05 步。第 01 步解释了为什么换方向，仍可在 **Other branches** 中查到。

<details>
<summary><strong>展开五次测量</strong>　查看独立路线和原始报告</summary>

这个样例用两个本地函数模拟 SDK 的单位变化。本机脚本安排任务和审核，原生 CLI 实际执行检查。`--demo` 内置的是另一组任务。

| 检查 | 观测 | 下一步 |
| --- | --- | --- |
| 01　检查导入 | 配置文件和读取结果都是 `5` | 排除解析错误，另开会话检查单位。 |
| 02　核对旧版 | 旧版把 `5` 换算成 `5000 ms` | 保留原始测量，暂不假定新版沿用旧单位。 |
| 03　单测新版 | 新版把 `5` 解释成 `5 ms` | 对照两份结果，检查差异。 |
| 04　比较两版 | 两版的单位相差 1000 倍 | 用毫秒值重试新版。 |
| 05　验证迁移 | 旧版传 `5`、新版传 `5000`，都得到 `5000 ms` | 将验证报告关联到验收条件。 |

[![任务详情中展示了独立路线、对应的会话和工作报告。](docs/readme/session-detail.png)](docs/readme/session-detail.png)

[查看全部五步及审核记录](docs/readme/reasoning-map.png) · [复现单位换算](https://github.com/F0und-icu/echidna-agent/blob/main/assets/readme-visuals.md#try-the-calculation)

</details>

<details>
<summary>主控如何选择模型、派工和改变计划</summary>

你选择主控模型。主控可以核对子会话的模型能力和渠道状态，分配就绪任务。子会话认领任务、运行检查，提交报告和原件。主控审核后可以继续拆分、要求补证，或说明理由后换一条路线。**用户指定的目标、权限和正式验收条件始终保留。**

主控可以逐条决定是否额外请求模型选择历史，也能决定新任务可以参考什么。

- **Shared** 沿用当前 Mission 中相关的工作。
- **Independent** 从新会话开始，只带入任务和原始约束，允许提出不同解释。
- **Evidence only** 用新会话复查选定的原件，避开先前的结论。
- **Synthesis** 把冲突的说法、适用条件和证据放在一起比较。

[任务调度与恢复](docs/guide.md#command-map) · [认领、报告和验收协议](docs/task-graph.md)

</details>

<a id="knowledge"></a>

## 03 / 沿知识图查回证据

在同一个 Mission 里切到 **Task map → Knowledge graph**。选中标为 **Disputed** 的“两版都按秒解释”，右侧能看到它从哪里来，哪份测量反驳了它。

[![知识图中两版的测量文件指向不同的换算结果，右侧显示有争议的假设及其来源。](docs/readme/knowledge-graph.png)](docs/readme/knowledge-graph.png)

<p align="right"><sub>SDK upgrade · <a href="docs/readme/knowledge-graph.png">知识图原图</a> · <a href="docs/readme/reasoning-map.png">全部路线</a> · <a href="docs/guide.md#knowledge">来源与修订 ↗</a></sub></p>

**每个 Mission 一张知识图，内部子任务共享。** 要看谁在等待前置任务，打开 **Task graph**。要查当时为什么改变方向，打开 **Reasoning map**，沿已记录的问题、判断和检查回溯。**Verified path** 只展示验收引用的路径。

<details>
<summary>如何在两个 Mission 之间引用资料？</summary>

**Knowledge → Reviewed project library** 是只读视图，打开它不会发起模型请求。主控可以用 `knowledge_search` 查找已审核条目，再用 `knowledge_refs` 明确指定新任务可以参考的原件或结论。相同的文件名、标题或执行者不会自动把两张图连起来。

[![五项检查及其转向原因，包含验收路径以外的导入检查。](docs/readme/reasoning-map.png)](docs/readme/reasoning-map.png)

</details>

<a id="terminal"></a>

## 04 / 回到仍在运行的解释器

下面用独立 Chat 复查同一组数据。一个脚本拉起两个 Python 解释器，Agent 在下一轮继续读取先前的变量。两个窗口都执行了断言，分别检验旧版基准和新版换算。

<p>
  <a href="docs/readme/agent-terminals.png"><picture>
    <source media="(max-width: 680px)" srcset="docs/readme/agent-terminals-mobile.png">
    <img src="docs/readme/agent-terminals.png" width="100%" alt="同一会话的两个只读终端。SDK 2 把 5 换成 5000 后，与 SDK 1 的 5000 毫秒结果一致。">
  </picture></a>
</p>

<p align="right"><sub>独立 Chat · 两个 Python 解释器 · <a href="docs/readme/agent-terminals-mobile.png">手机分屏</a> · <a href="docs/guide.md#agent-terminals">终端与脚本 ↗</a></sub></p>

**Agent terminals** 只读显示所选会话的进程。切换页面会保留现场。在 Command Map 里先选主控或子会话，再打开 **Terminal**。

**Command history** 保存一次性命令的回执。批次逐项显示退出、信号中断、未启动和输出截断。查看记录不会重跑命令。停止当前回合与关闭常驻进程是两个操作。原运行时退出后，恢复对话无法还原旧进程的内存。

<details>
<summary>停止、恢复与整理会话</summary>

[停止与恢复](docs/guide.md#recovery)说明了不同操作会影响哪些进程。可在 **Manage Sessions** 删除单条会话。[Reset Project](docs/guide.md#一次清空整个工作台) 会永久清空当前项目的对话、任务、记忆和用量，不留备份。项目工作文件、共享配置和共享凭据保留。

</details>

<a id="architecture"></a>

## 05 / 工作台与原生会话

浏览器通过 HTTP 和 SSE 连接本机的 TypeScript 服务。Web 管理面板、任务调度、知识图和展示记录。主控与每个执行者分别运行 [Echidna Agent](https://github.com/F0und-icu/echidna-agent)，各自持有会话历史和进程。原生 CLI 负责模型请求、上下文、工具和恢复，通过 JSONL 发布展示事件。

<p>
  <a href="docs/readme/architecture-still.png"><picture>
    <source media="(prefers-reduced-motion: reduce) and (max-width: 680px)" srcset="docs/readme/architecture-mobile-still.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/architecture-still.png">
    <source media="(max-width: 680px)" srcset="docs/readme/architecture-mobile.gif">
    <img src="docs/readme/architecture.gif" width="100%" alt="浏览器连接本机工作台。图示主控与两个执行者各运行一条独立的原生会话，每条会话只有一个 AgentLoop。">
  </picture></a>
</p>

<p align="right"><sub>架构示意 · <a href="docs/readme/architecture-still.png">桌面静态图</a> · <a href="docs/readme/architecture-mobile-still.png">手机静态图</a> · <a href="docs/readme/README.md">图片与重建 ↗</a></sub></p>

[源码导览](docs/guide.md#architecture) · [本地验证](docs/guide.md#development) · [CLI 展示事件](https://github.com/F0und-icu/echidna-agent/blob/main/guides/chat-events.md) · [反馈问题](https://github.com/F0und-icu/echidna-web/issues)

---

<p align="center"><sub><a href="#start">回到安装 ↑</a> · <a href="docs/readme/banner-still.png">静态封面</a> · <a href="docs/guide.md">使用手册</a> · <a href="CHANGELOG.md">更新日志</a></sub></p>
