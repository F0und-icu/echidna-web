# Echidna Web

在浏览器里运行本地 Agent。用 **Chat** 在项目中读文件、改代码、跟进调试。需要分头验证一个问题时，用 **Command Map** 给出目标和验收条件，让主控根据子会话交回的证据决定下一步。

[安装](#start) · [Chat](#workspace) · [地图](#command-map) · [知识图](#knowledge) · [终端](#terminal) · [手册](docs/guide.md) · [更新](CHANGELOG.md)

<a href="docs/readme/command-map.png"><picture>
  <source media="(max-width: 680px)" srcset="docs/readme/verified-mobile.png">
  <img src="docs/readme/command-map.png" width="100%" alt="SDK 升级排查。桌面任务图保留了被排除的导入分支，移动视图列出最终验收引用的四步。">
</picture></a>

**为什么同一个 `timeout = 5`，升级后几乎立刻超时？** 这张图记录了五项检查。上方的导入分支排除了一种解释，下方四步找到了单位变化，并验证了迁移结果。[看完整案例](#command-map) · [手机视图](docs/readme/verified-mobile.png) · [离线截图来源](docs/readme/README.md)

<a id="start"></a>

## 先在本机试用

在 macOS 或 Linux 上准备好 curl、Bash、Git、Rust 和 rustup、C 编译工具、Node.js 22.16+ 及 npm。以下脚本从两个仓库的 `main` 构建并安装 `echidna` 和 `echidna-web`。首次构建需要联网。

```sh
curl -fsSL https://raw.githubusercontent.com/F0und-icu/echidna-web/main/scripts/install.sh -o install-echidna.sh
bash install-echidna.sh
"$HOME/.local/bin/echidna-web" --demo
```

打开 [127.0.0.1:8765](http://127.0.0.1:8765)。演示先在临时项目 **Field notes** 中总结一份笔记。你可以展开 **Activity** 看文件读取，或在 **Command map → New mission** 试跑内置的双执行者示例。模型回复由本机脚本提供，无需账号或 API Key。按 `Ctrl+C` 退出会清理演示项目。

### 换成自己的项目

先按 [模型接入指南](https://github.com/F0und-icu/echidna-agent/blob/main/guides/setup.md#2-配置模型) 准备 `provider.toml` 和对应凭据。停掉演示后，在项目根目录运行以下命令。已有 Echidna 项目跳过 `init`。

```sh
"$HOME/.local/bin/echidna" init
"$HOME/.local/bin/echidna-web" --project "$PWD" --config "$HOME/.config/echidna/provider.toml"
```

服务只监听本机回环地址。工具以你的系统账号运行，远程模型会收到本轮选入请求的内容。工作台在本机保存对话、请求与响应记录，适合单人使用。[数据位置与记录范围](docs/guide.md#data)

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

<a id="workspace"></a>

## 在 Chat 里看清一次请求

在演示对话中输入这句英文，观察 **Activity** 和 **Terminal → Command history**。

```text
Run the two release checks and show the JSON result.
```

这句示例会触发两条本地命令。模型回复中包含一段 JSON，命令历史则分别记录两个进程的退出结果。再打开 **Requests**，就能按编号对照模型请求和响应。

[![Field notes 的初始工作区，上方是笔记摘要和 Context 开关，下方是请求检查器和项目记忆。](docs/readme/workspace.png)](docs/readme/workspace.png)

| 日常操作 | 在哪里做 |
| --- | --- |
| 让一个会话继续跑，切到另一个 | 从侧栏选择对话，或按 `⌘K` / `Ctrl+K` 搜索。各会话保留自己的草稿和模型选择。`⌘B` / `Ctrl+B` 收放侧栏。 |
| 选模型、核对支持的输入 | 在输入框下选择模型和思考强度。到 [Capabilities](docs/guide.md#capability-profiles) 比较配置、服务目录和最近的可用性记录。`Unknown` 表示证据不足。 |
| 减少一次历史选择请求 | 关闭当前 Chat 的 **Context**。本地仍保留相关历史、当前任务和必要约束。忙碌时改动会排队，等本轮结束后生效。 |
| 查耗时和用量 | 点对话标题旁的秒表看各阶段耗时。在 **Billing** 查看服务返回的用量，缺失的数值会保留为未知。 |

[模型与思考档位](docs/guide.md#models) · [订阅登录](docs/guide.md#subscription) · [图片与音频](docs/guide.md#图片与音频) · [项目与会话 MCP](docs/guide.md#configuration)

<a id="command-map"></a>

## 用 Command Map 排查一次超时

把需要共同验收的一组工作放进一个 **Mission**。创建时写清目标、允许的操作和怎样算完成。下面是首页案例的任务说明。

> SDK 升级后，保存的超时值仍然是 5，程序却几乎立刻超时。请查明原因，并给出保持 5 秒超时的配置。只读本地样例，测量结果写入测试目录，不访问网络。验收时给出两版的输入和换算结果，证明它们都得到 5000 ms。

这是为截图单独运行的离线样例。两个示例函数分别按秒和毫秒解释参数，本地脚本安排任务，原生 CLI 执行检查。`--demo` 内置的是另一组任务。

| 检查 | 观测 | 下一步 |
| --- | --- | --- |
| 01　检查导入 | 配置文件和读取结果都是 `5` | 排除解析错误，另开会话检查单位。 |
| 02　核对旧版 | 旧版把 `5` 换算成 `5000 ms` | 保留原始测量，暂不假定新版沿用旧单位。 |
| 03　单测新版 | 新版把 `5` 解释成 `5 ms` | 对照两份结果，检查差异。 |
| 04　比较两版 | 两版的单位相差 1000 倍 | 用毫秒值重试新版。 |
| 05　验证迁移 | 旧版传 `5`、新版传 `5000`，都得到 `5000 ms` | 将验证报告关联到验收条件。 |

**五项检查都通过审核，为什么完成路径只有四步？** 导入检查解释了为什么转向。新路线从原件重新验证，不依赖导入报告。打开 **Task map → Path**，可以沿实际依赖回看第 02 到 05 步，展开 **Other branches** 仍能找到第 01 步。

[查看独立路线的任务详情](docs/readme/session-detail.png) · [查看全部五步及审核记录](docs/readme/reasoning-map.png)

### 主控如何调整计划

你选择主控模型。主控可以核对子会话的模型能力和渠道状态，分配就绪任务。子会话认领任务、运行检查，提交报告和原件。主控审核后可以继续拆分、要求补证，或说明理由后换一条路线。**用户指定的目标、权限和正式验收条件始终保留。**

主控可以逐条决定是否额外请求模型选择历史，也能决定新任务可以参考什么。

- **Shared** 沿用当前 Mission 中相关的工作。
- **Independent** 从新会话开始，只带入任务和原始约束，允许提出不同解释。
- **Evidence only** 用新会话复查选定的原件，避开先前的结论。
- **Synthesis** 把冲突的说法、适用条件和证据放在一起比较。

[任务调度与恢复](docs/guide.md#command-map) · [认领、报告和验收协议](docs/task-graph.md)

<a id="knowledge"></a>

## 从结论查回原件

打开当前 Mission 的 **Task map**，在同一个问题的三个视图之间切换。

| 视图 | 用它回答的问题 |
| --- | --- |
| **Task graph** | 谁在做，谁在等前置任务，哪里需要审核？ |
| **Knowledge graph** | 哪份原件支持这条判断？谁提出过相反意见？ |
| **Reasoning map** | 为什么改变方向？最终验收引用了哪些报告？ |

[![知识图中选中了“两版都按秒解释”的假设。右侧列出支持材料、冲突和来源任务，左侧可追溯旧版与新版的测量文件。](docs/readme/knowledge-graph.png)](docs/readme/knowledge-graph.png)

选中右侧标为 **Disputed** 的假设，可以追到提出它的任务和反驳它的测量。**Reasoning map** 只展示已记录的问题、判断和检查。切到 **Verified path**，就能看到验收采用了哪些步骤。

每个 Mission 维护自己的知识图，内部子任务共享。**Knowledge → Reviewed project library** 是只读视图，打开它不会发起模型请求。要跨 Mission 复用资料，主控先用 `knowledge_search` 找到已审核条目，再通过 `knowledge_refs` 指定新任务可以参考的原件或结论。[知识来源、版本与引用](docs/guide.md#knowledge)

<a id="terminal"></a>

## 在同一会话里继续调试

下面用独立 Chat 复查同一组数据。一个脚本拉起两个 Python 解释器，Agent 在下一轮继续读取先前的变量。两个窗口都执行了断言，分别检验旧版基准和新版换算。

<a href="docs/readme/agent-terminals.png"><picture>
  <source media="(max-width: 680px)" srcset="docs/readme/agent-terminals-mobile.png">
  <img src="docs/readme/agent-terminals.png" width="100%" alt="同一会话的两个只读终端。SDK 2 把 5 换成 5000 后，与 SDK 1 的 5000 毫秒结果一致。">
</picture></a>

- **Agent terminals** 只读展示所选会话持有的进程。切换页面不会停止它们。在 Command Map 里先选主控或子会话，再打开 **Terminal**。
- **Command history** 保留一次性命令的回执。批次逐条显示退出、信号中断、未启动和输出截断。重开历史不会重新执行命令。
- **停止当前回合** 和关闭常驻进程是两个操作。原运行时退出后，恢复对话无法恢复旧进程的内存。

[终端与脚本分屏](docs/guide.md#agent-terminals) · [停止与恢复](docs/guide.md#recovery)

要整理历史，可在 **Manage Sessions** 删除单条会话。[Reset Project](docs/guide.md#一次清空整个工作台) 会永久清空当前项目的对话、任务、记忆和用量，不留备份。项目工作文件、共享配置和共享凭据保留。

<a id="architecture"></a>

## Web 与原生运行时

浏览器通过 HTTP 和 SSE 连接本机的 TypeScript 服务。Web 负责面板、任务调度、知识图与展示记录。[Echidna Agent](https://github.com/F0und-icu/echidna-agent) 负责模型请求、上下文、工具执行和会话恢复。每个原生会话运行一个 AgentLoop，主控和子会话各有自己的历史和进程。

<details>
<summary>查看组件关系图</summary>

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 680px)" srcset="docs/readme/architecture-mobile-still.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/architecture-still.png">
  <source media="(max-width: 680px)" srcset="docs/readme/architecture-mobile.gif">
  <img src="docs/readme/architecture.gif" width="100%" alt="Web 协调主控和独立子会话。原生 CLI 通过 JSONL 发布事件，通过各自的模型配置和工具执行任务。">
</picture>

[桌面静态图](docs/readme/architecture-still.png) · [手机静态图](docs/readme/architecture-mobile-still.png)

</details>

[源码导览](docs/guide.md#architecture) · [本地验证](docs/guide.md#development) · [CLI 展示事件](https://github.com/F0und-icu/echidna-agent/blob/main/guides/chat-events.md) · [反馈问题](https://github.com/F0und-icu/echidna-web/issues)
