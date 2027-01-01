# 使用手册

[← 返回项目首页](../README.md)

[启动](#startup) · [工作区](#workspace) · [能力画像](#capability-profiles) · [知识图](#knowledge) · [Command Map](#command-map) · [终端](#agent-terminals) · [配置与模型](#configuration) · [会话恢复](#recovery) · [数据与接口](#data) · [本地验证](#development)

Echidna 的本地会话工作台。在同一个窗口中对话、检查模型请求、查看 token 用量和编辑 Core Memory。Web 端独立维护，通过已安装的 Echidna CLI 接入项目。

![离线工作台中的对话、任务活动和请求响应](readme/workspace.png)

<a id="capability-profiles"></a>

## 能力画像与离线演示

将两个仓库的 `main` 分别检出到同一父目录的 `echidna-agent` 与 `echidna-web`。在 Node.js 22.16+ 环境中，从 Web 仓库运行以下命令。首次下载构建依赖需要网络，演示使用本地合成数据和回环服务。

```sh
cargo build --locked --manifest-path ../echidna-agent/Cargo.toml
npm ci
ECHIDNA_BIN="$PWD/../echidna-agent/target/debug/echidna" npm run demo:capabilities
```

打开终端打印的本机地址。演示使用随机空闲端口和独立临时项目，按 Ctrl+C 退出并移除该项目。合成样例只用于检查界面与计算规则，不能据此评价真实模型。

1. 在 **Profiles → Invoice total** 查看 98/100 格式通过、15/20 已核对正确、20/100 核对覆盖。展开 **By model** 查看输入、授权和同条件样本。未核对的 80 项没有真值。
2. 比较同名的 **paper**。primary 和 archive 分别保留各自的时间、状态和配置。archive 的上次成功已过期。**paper-light** 只登记了 ID。
3. 在 **Invoice A-018 → Evidence** 展开两份原件核对，金额分别为 268.00 与 286.00。**A-019** 仅有模型输出，仍待核实。
4. 在 **Changes** 输入快照号 `2` 后点 **Compare**，查看 A-017 从 180.00 更正为 108.00 的来源和受影响的业务。点记录标题返回画像。

日常使用时从工作区、快捷搜索或普通对话框进入。可输入 `/capabilities`、`/capabilities document:A-017` 或 `/capabilities --since 2`。这些操作在本地打开只读视图，不把证据副本放进对话。刷新只读取本地状态，服务观测会按时间失效。

真实项目直接从普通工作台打开 **Capabilities** 或 **Terminal**。本机工作台面向单人使用，能访问该本机地址的进程也能使用这些功能。合成演示也可以查阅画像和回执。

在 **Command Map** 选中主控或子会话后，打开 **Capabilities** 查看该会话的配置及所属工作项目的目录与渠道观测。运行中的会话使用已生效的配置，离线会话读取保存的配置。相同工作项目下多次轮换的会话共享项目统计。目录中的模型 ID 与经过核实的服务端修订号分开显示。只有两边都提供的字段才并排比较，其余能力按目录声明和本地配置分组。实际可用性仍以有时效的服务观测为准。

**Terminal → Agent terminals** 只展示当前会话中的 Agent 终端。在会话树中切换即可分别查看主控、子会话与历史记录。**Command history** 展示同一会话里的一次性命令。查看 Command Map 不会切换普通 Chat，也不会连接或操作其他会话的进程。

`GET /api/capabilities` 仅接受可选的 `subject` 与 `since`，项目和配置由当前工作台确定。原生端统一生成总览、证据和差异。单独的原件核验与质量样本来自可信本地导出，没有导出时仍可查看模型与服务观测。详见[原生查询与来源格式](https://github.com/F0und-icu/echidna-agent/blob/main/guides/capabilities.md)。

<a id="startup"></a>

## 启动

<a id="installation"></a>

### 自动安装 Harness 和 Web

[Web 安装入口](../scripts/install.sh) 调用同一份
[Harness 安装器](https://github.com/F0und-icu/echidna-agent/blob/main/scripts/install-workbench.sh)，
面向 macOS/Linux。先准备 curl、Bash、Git、Rust/rustup、Node.js 22.16+、npm 和 C
编译工具（macOS Command Line Tools / Linux 构建工具）；Rust 使用 Harness 仓库
固定的工具链。安装器直接下载两个公开仓库，不需要 GitHub 登录或访问令牌。

```sh
curl -fsSL https://raw.githubusercontent.com/F0und-icu/echidna-web/main/scripts/install.sh -o install-echidna.sh && bash install-echidna.sh
```

安装流程为：下载两个仓库 → 锁定依赖构建 → 检查本地运行依赖 → 一起切换版本。
这版从源码构建，需要本机编译工具，不是预编译下载包。安装期间不会请求模型，
也不会自动启动演示、重启已有工作台或修改项目配置。Windows 原生不在这版支持范围。

| 路径 | 内容 |
| --- | --- |
| `${XDG_DATA_HOME:-$HOME/.local/share}/echidna-workbench/releases/` | 每次安装的 Harness、Web 和源码版本记录。 |
| 安装目录下的 `current` | 指向当前配套版本；检查通过后才切换。 |
| 安装目录下的 `cache/` | Cargo 构建缓存，供后续更新复用。 |
| `~/.local/bin/echidna`、`~/.local/bin/echidna-web` | 命令入口；安装器不修改 shell 配置。 |

重新运行 `bash install-echidna.sh` 更新。旧版本会保留，运行中的服务继续使用原版本，
由你结束任务后再重启。安装失败不会把 `current` 切到半成品；遇到不属于安装器的
同名命令会报错，请改用 `--bin-dir`，不会覆盖原有程序。项目、认证、Session 和账单
仍由原有项目及状态目录维护，不放进版本目录。

```sh
bash install-echidna.sh --prefix "$HOME/Apps/Echidna" --bin-dir "$HOME/bin" \
  --harness-ref main --web-ref main
```

两个 ref 可指定分支、标签或提交；默认取各自 `main`，安装记录保存实际提交。
需要复现或回到已验证组合时，明确传入两边的提交号。安装器不声称任意混搭版本都兼容。
可运行 `bash install-echidna.sh --help` 查看安装参数。

### 启动已安装的工作台

安装完成后，启动离线演示：

```sh
"$HOME/.local/bin/echidna-web" --demo
```

打开 [本地工作台](http://127.0.0.1:8765)。演示会创建临时写作项目，自动运行一次“总结现场笔记”。CLI、文件读取、HTTP 请求和记忆写入均实际执行，模型回答与用量由本机测试服务给出。退出服务会清理演示项目和归档。

接入自己的已初始化项目时，指定项目目录和原有 Provider 配置，再从侧栏新建或恢复会话。

```sh
"$HOME/.local/bin/echidna-web" --project /path/to/project --config /path/to/provider.toml
```

不带参数运行 `echidna-web` 只显示启动说明；真实项目需要显式传入 `--project` 和 `--config`。
安装器已绑定配套 CLI；可用 `--port` 修改监听端口。服务仅监听本机回环地址。

按 Ctrl-C 关闭服务。若 CLI 正在处理一轮任务，服务会等待它完成持久化并退出，耗时取决于当前请求或工具。

### 从开发目录启动

需要 macOS 或 Linux、Node.js 22.16+ 和支持 `chat --debug --output-format jsonl`、`model_request` / `model_response` 展示事件、`/model reload` 及 `auth select-model --apply-available-capabilities` 的 Echidna CLI。使用 nvm 时，可先在仓库根目录运行 `nvm use` 切换到 Node 22。

```sh
npm ci
npm run build
export ECHIDNA_BIN=/path/to/echidna
npm start -- --demo
```

也可从开发目录接入自己的已初始化项目：

```sh
npm start -- --project /path/to/project --config /path/to/config.toml
```

如 `echidna` 已在 PATH 上，可省去 `ECHIDNA_BIN`。也可用 `--binary` 选择可执行文件，或用 `--port` 修改监听端口。服务仅监听本机回环地址。

<a id="architecture"></a>

## 代码结构

浏览器和本地服务都使用严格模式 TypeScript。浏览器端按面板组织，服务端由 Fastify 提供 HTTP/SSE，由 Echidna CLI 管理会话和执行任务。

| 目录 | 职责 |
| --- | --- |
| [src/](../src/) | `client.ts` 连接工作台状态、各面板和账单页。会话、请求检查器、用量账单、记忆编辑器和布局各自维护渲染与交互。 |
| [shared/](../shared/) | 前后端共用的会话消息、用量、请求和记忆文档类型。 |
| [server/http/](../server/http/) | 同源路由、SSE 状态通知、图片上传和静态资源。 |
| [server/cli/](../server/cli/) | CLI 进程、JSONL 事件、活动会话及历史恢复。 |
| [server/storage/](../server/storage/) | SQLite 展示归档、Memory 文档读取、Core Memory 编辑和子命令输出。 |
| [server/demo/](../server/demo/) | 临时项目与确定性的本地 Responses 服务，供演示和回归使用。 |

[main.ts](../server/main.ts) 管理启动与关闭，[workbench.ts](../server/workbench.ts) 协调活跃会话和面板操作。`npm run build` 将前端 ES 模块编译到 `public/assets/`，将本地服务编译到 `dist/server/`。工作台沿用原有 SQLite 表、CLI 文件格式和浏览器布局键。

<a id="workspace"></a>

## 工作区

**收放侧栏**　桌面端点击侧栏底部的双箭头可收成图标栏。点击顶栏左侧的侧栏图标或按 ⌘B / Ctrl+B 可完全隐藏侧栏，再次操作会恢复之前的宽度。浏览器记住桌面选择。手机上同一按钮打开抽屉，轻点遮罩或按 Esc 收起。

**[快速切换](quick-switch.png)**　点击顶栏的放大镜，或按 ⌘K / Ctrl+K。选择 **Pages** 查找页面，选择 **Chats** 查找对话，选择 **Map** 直达任务地图下的页面和主、子会话。可以输入多个词匹配标题或 Session ID。按 ↑ / ↓ 选择、Enter 打开、Esc 取消。用键盘打开 Conversation 后可以直接续写草稿，打开 Requests 后可以直接筛选。

工作台保留前台和最近七个空闲 Chat 的连接。回到最近阅读的对话时，先显示上次的阅读位置，再补上后台新增的内容。较久没看的会话会从本地历史恢复。**History** 标出从记录还原的消息，临时活动和进度提示不会重放。正在运行、需要恢复或有后台进程的会话会保留连接。修改了要求重新打开的配置后，下一次进入该空闲会话会加载新配置。

在对话页切换时，可以立即续写目标会话的草稿。标题栏的 **Preview** 表示正在核对内容，确认后才能发送。等待期间还可以继续点选其他对话。每条对话的草稿各自保留，当前恢复完成后只打开最后选中的会话。从账单等页面首次打开未缓存的会话时，恢复成功后才会离开原页面。

**阅读与输入**　新布局默认进入阅读模式。点 **Edit layout** 后可以移动、缩放面板，已有布局沿用本地设置。向上翻阅对话时，可用 **Jump to latest** 回到底部。回复旁的复制按钮保留原始 Markdown，代码块有独立的复制按钮。Chat 中 Enter 发送、Shift+Enter 换行。Command Map 主控中 Enter 换行、⌘Enter / Ctrl+Enter 发送。

**查看耗时**　原生 CLI 返回计时数据时，对话标题旁会出现秒表。点击查看各阶段的间隔与累计耗时。主流程和任务准备用各自的时钟，可能重叠，不能累加。每个阶段保留最近一次观测。切到下一次输入会清空这些临时数据。

**后台会话**　任务执行中仍可点 **New session** 或打开侧栏中的其他 Chat。切回原会话会接回正在执行的任务，保留各自的输入草稿、请求和用量。点输入框右侧的方形停止按钮只会中断当前任务。需要恢复时请按 CLI 提示操作，切换不会重发输入。

侧栏与快速切换器标出 **Running**、**Done**、**Stopped**、**Review** 或 **Offline**。**Jobs** 表示 CLI 上次返回输入框时还有后台进程或终端任务。切换时工作台会保留原连接，切回来仍可查看或停止这些进程。

[查看两个会话同时运行时的侧栏、草稿和停止按钮（离线演示）](chat-background.png)

关闭浏览器后，只要本地 Web 服务和 CLI 仍在运行，已提交的任务就会继续执行。草稿只保存在当前页面，关页前请另存未发送的文字。同一服务的多个标签页共用前台会话。不同会话共用项目目录，建议分开编辑文件。删除 Chat 前请等待该会话的任务和后台进程结束，其他 Chat 保持连接。仍有记录依赖目标会话时，管理页会列出阻塞原因。普通终端 Chat 仍独占项目，同一个会话只能由一个进程驱动。

### 一次清空整个工作台

从侧栏打开 **Manage Sessions → Reset Project**，核对项目后点击 **Reset permanently**。重置永久清空当前项目的活跃及归档对话、请求与用量、会话配置、项目和 Agent 记忆、原生内部制品及 Command Map 的任务、报告和工作区。所有已连接的工作台标签页会重新加载，未发送的草稿也会消失。此操作不创建备份。

项目工作文件、共享模型配置、共享凭据及项目级 MCP 注册保留。仅在会话中保存的连接及密钥会随会话清除。请先在 Command Map 暂停活跃任务，等待正在执行的回合和后台进程结束。重置完成后可直接新建会话。单条删除和整项目重置应配套使用包含 `session reset` 的新版 CLI。

**定位请求**　按编号、角色、状态或 ID 筛选，回车打开首条匹配记录。选中某次请求后页面会停留在该条记录。点击 **Latest** 清空筛选并继续跟随最新请求。用左右方向键在 **Sent** 和 **Response** 之间切换。

首次读取会话、请求和任务地图时，页面显示占位和状态文字。已有内容会保留到刷新完成。开启系统的“减少动态效果”后，等待提示保持静止，切页、按钮反馈、地图取景和图片显示都会跳过动画。

| View | What you can do |
| --- | --- |
| Conversation | Send text or an image and read streamed replies and code. The **Text model** and **Vision model** icons below the message open settings for that session. Expand **Activity** for model progress and tool output. |
| Request inspector | Switch between **Sent** and **Response** to read the actual captured input, output, reasoning and tool calls. Markdown, expandable sections and **Copy** preserve readable content and role labels. |
| Memory | Switch between project and agent memory, then click a file chip to read `core.md`, `decisions.md`, `failed-paths.md` or `notes/*.md` as Markdown. **Refresh memory** discovers new notes and reloads the selected file. Notes are read-only. Only `core.md` in the current Session's effective scope is editable while idle; **Edit** and **Preview** retain drafts and detect disk conflicts. |
| Billing | **Task bill** opens at `/billing`. Select a task card to see its token receipt and itemized reports. **Unassigned reports** holds usage with no confirmed task. **Daily bill** at `/billing?view=daily` shows the project total for the selected calendar day and 7- or 30-day charts by model. **Session receipt** at `/billing?view=session` shows the active session, with optional filters for its last 10 or 30 reports. |
| Configuration | At `/configuration`, Providers, authentication and Capabilities are shared by Chat and Command Map. Each Session keeps its own models and reasoning effort. Model selections, request limits, compaction and MCP changes apply after the current task completes; updates show their actual application status. Shared connection edits refresh the selected Session’s connections while preserving its model choices. Other Sessions import the connection when explicitly refreshed or selected. Context-budget and prompt-path changes still use **Reopen to apply**. Edited instruction content uses the existing Agent reload flow. |
| Agent content | At `/guidance`, click a category icon to open its Markdown. Categories with several files remember the last one you viewed. External definitions support **Edit** and **Preview**. Built-in definitions open read-only. [Watch the file switcher](agent-content.gif) |
| Command map | At `/missions`, give the persistent commander a goal and acceptance criteria, then continue in its main conversation. Recent sessions nests child Sessions under the commander. Select a child to read its conversation, tool output, results and read-only Markdown memory. |

MCP updates discover tools before applying a new connection. Failed discovery retains the running connections. Project registrations and their tools default to deferred discovery through `tool_search`. Explicit Agent tool declarations take precedence. Remove obsolete declarations and reload the Agent before removing a server that supplies required tools.

**New Session** creates an independent Chat definition and agent memory. The Chat starts with a neutral persona. For a read-only task or a request that forbids file or persona changes, the guide tells the model to keep that persona and skip its setup, validation and reload. This instruction does not change filesystem permissions. On the first task that permits these steps, the guide asks the model to save a relevant `persona.md`, validate it and queue a same-Session reload while completing your task. **Agent content → Persona** shows the saved file. The new persona takes effect only after reload is confirmed. If reload fails, fix the reported problem and use `/agent reload` before sending the next task. Existing Sessions and Command Map roles keep their bound definitions.

Persona authoring covers six practical dimensions: role/scope, decision priorities,
autonomy, observable quality, collaboration and evidence-based adaptation. Rules
should explain what to do in a relevant situation, rather than describe the Agent
with flattering adjectives. One task does not establish a lasting user preference
or lock the Chat into a specialty. Persona holds judgment; Work holds the delivery
contract; Methods holds procedures; Memory holds sourced facts and confirmed
preferences. `agent check` checks the definition, not the quality of its advice.

The [expert working principles](../assets/guidance/expert-methods.md) collect six
attributed primary sources from software, research, design and writing. The
operating guide supplies the installed file's absolute path for on-demand reading;
the entire collection is not injected into each request. Chat and the commander
can use relevant principles for supported revisions; children report proposals
to their commander. Existing personas are not overwritten by this update. A rule's
usefulness still needs evaluation during actual work, without an extra automatic
model turn or a forced rewrite after every task.

New Chats inherit shared provider configuration and the configured model, reasoning effort and runtime defaults. Their own definitions expose general-purpose tools and disable Research and RSI. They load applied project MCP registrations and preserve configured connections. The generated definition leaves inherited MCP tool declarations unchanged. Long historical Sessions still require native recovery validation. **Restoring session** reports the operation without starting a model task.

If a child’s default configuration cannot be synchronized, its error remains visible after a service restart. Correct the reported file error, then have the commander repeat `worker.configure` with the saved selection before opening or dispatching that child.

<a id="knowledge"></a>

## Knowledge · 项目知识图

在 **Command Map** 里选定一个 Mission，顶部的 **Task graph**、**Knowledge graph** 和 **Reasoning map** 分别展示执行依赖、证据关系和决策经过。在任务详情点 **Related knowledge** 查看相关条目，在 **Provenance** 返回来源任务。侧栏的 **Knowledge** 提供项目总览。选择 **Reviewed project library** 可以单独看允许复用的记录。

| 视图 | 用法 |
| --- | --- |
| **Graph** | 左侧看原件，中间看观察与事实，右侧看问题与假设。选择一张卡，沿高亮连线查看支持证据、修订和来源。窄屏下按同一顺序纵向排列。 |
| **Index** | 按任务、状态或类型筛选，用标题、正文、作者、版本或摘要值查找。图上每列最多显示四项，索引可以继续加载结果。 |
| **Architecture** | 查看五层职责、检索流程和已结算的 Worker 用量。点击 L0 原件、L1 索引、L2 观察、L3 事实或 L4 已审核经验，查看当前范围内的记录。 |
| **Reasoning map** | 逐步查看问题、报告、改道、排除理由和验收。**Open decisions** 列出待处理事项，**Verified path** 仅展示正式验收所引用的任务及其实际依赖。页面只使用显式记录。 |

同一 Mission 的子任务共享知识图。两个 Mission 使用同一文件、标题或 Worker 不会自动关联。主控可用 `knowledge_search` 查项目库，再把已审条目的 ID 放进任务的 `knowledge_refs`。这只指定供参考的材料。检查真实使用情况时，请核对任务报告和验收依据。单个 Mission 的图保留自己的问题、假设、目标和权限。

主控逐任务指定 `context_mode`。**Shared** 沿用当前 Mission 的关联，**Evidence only** 在新 Session 中只接收原件，**Independent** 在新 Session 中独立判断，**Synthesis** 对照有争议的证据。主控可在任一模式下用 `reframe` 开辟独立路线。是否额外调用模型挑选上下文由 `task_selection` 单独决定。各模式都保留用户目标、权限和验收条件。终端由启动它的 Session 持有，需要更换 Session 时会等待该进程结束或使用其他空闲 Worker。

任务详情的 **Related knowledge** 单列 **Requested project sources**，点击编号可核对原件或历史版本。跨 Mission 引用保留在来源图里。任务尚未产出本地记录时，仍可查阅主控指定的来源。**No explicit link found** 表示尚未发现显式引用、共同主题、输入或依赖。共同主题按规范化后的准确拼写匹配，保留大小写差异。词语命中只用于寻找候选。审核通过的假设仍显示 **Unverified**，待审、退回和已被修订的结论保留在历史中。

在普通报告中可以附带至多八条发现。每条指向同一份报告的准确检查项。事实必须有该项引用的文件。主控接受报告时核对提交的文件和保存的原件。同一 Mission 内相同的已引用原件按内容合并，保留各自来源。使用 `supersedes` 纠正同类型、同主题和同版本的记录，只有审核时仍为当前版本的修订才会生效。旧报告按观察展示。

可以用 `condition` 记录适用条件，使用 `relation` 表达支持、反驳或失效。反驳保留双方并标为 **Disputed**。综合比较时双方共同占用六张卡的额度。若指定的资料放不下，主控会收到缩小范围的提示。失效和替代经审核生效，历史仍可查阅。

任务的输入连线按报告、文件路径和内容摘要核对。**L4** 只收录主控或操作者明确确认的经验。详情中分别显示确认者和写入的身份。无法确认作者的旧经验仍可查阅，标为 **Unverified**，不自动提供给模型。

工作台从现有项目记录构建本地索引，对引用文件的前 8 KiB 提取最多 192 个不同词项。Chat 关闭 **Context** 时不自动查找知识。Command Map 默认按显式关联提供资料，主控可让单次工作再使用原有语义选择。每次至多 6 张卡，每卡最多引用 3 份原件。模型通过 `context_read` 读取已核对摘要的受限摘录，下一条输入重新确定可读范围。查看二进制文件或完整正文请点击 **Download original**。只查看知识图、侧栏或原件不会启动任务恢复。

维护知识不单独调用模型。卡片会占用输入预算，模型主动查阅来源后也可能继续请求。**Worker activity** 汇总已经结束的子任务。**First output** 包含首次可见的工具调用、摘要、图片或文字，**First delta** 只计算文本或推理增量。两项都从准备请求开始计时，各自只对有观测的请求取平均。卡片比例按选中与提供的 UTF-8 字节数计算。旧记录缺少的测量会标为破折号。

<a id="command-map"></a>

## Command Map

在任务图中使用 **Fit** 查看全图。画布获得焦点后按 **M** 可放大或还原，按 **Esc** 退出放大。缩小时先保留每项任务的标题和状态。点选节点可阅读任务要求与证据。

主控可以直接用 `worker_create`、`model_apply`、`task_launch` 建立第一批工作。子会话用 `task_claim` 原子认领，完成后单独提交 `report_submit`。主控按验收条件审核后，可以用 `task_advance` 把已接受的证据作为下一层任务的依赖。需要检查进程或用量时，在控制 CLI 使用 `inspect --summary --worker ID --session ID`，无需读取完整对话。

审核通知可直接附上报告引用的完整文本副本，限执行者项目内的 Markdown、TXT 或 CSV 文件，每份最多 4 KiB，单次合计最多 8 KiB。副本与提交时的摘要校验一致。主控仍需逐份审核，接受时会再次检查当前文件。

确认所有验收条件后，主控单独调用 `mission_finish`，将最终答复写入 `report`。服务端检查每项证据并确认完成后，本轮直接结束。任务概览显示最终报告，原生提交报告的主控会话也可在 **Results** 中查看。已有任务继续按其保存的配置运行。

新建任务时可在 **Permissions and limits** 填写明确边界。展开任务标题下的 **Mission brief** 可核对原始目标、限制和逐项验收条件。这些文字记录用户要求，运行时的实际工具权限仍由原有配置控制。

当原计划的前提可疑时，主控可以提出完全不同的判断。用 `task_advance` 设置 `reframe: true`，说明改换思路的原因和独立检查，任务详情标为 **Independent route**。没有引用时传 `reports: []`。此时旧报告只解释转向，原有工作和未决问题仍需处理。最终完成路径只沿正式验收引用的报告与实际依赖展开。

若要结束一条已有审核结果的分支，单独调用 `task_advance`，提供报告编号、理由和 `stop`，省略 `tasks` 和 `reframe`。可标为 `excluded`、`resolved` 或 `blocked`。已排除的分支不能作为最终验收依据，仍有阻塞时不能完成任务。

[Task map](readme/command-map.png) · [Main conversation](command-main-session.png) · [Child Session](command-sessions.png) · [Results](command-results.png) · [Memory](command-memory.png) · [Command output](command-output.png) · [Sent prompts](command-requests.png) · [Scoped pages](command-navigation.png) · [Mobile](command-mobile.png)

The main Session plans a shared dependency graph, designs a small pool of child
personas and methods, chooses their models, then publishes the nodes. Eligible
children use `task_claim` to take one reserved node directly. After checks they
call `report_submit` alone. Success closes their turn. The main Session receives pending
reports together, verifies the cited evidence and uses `report_review` for each
decision. Acceptance unlocks dependent nodes. Children reuse their Sessions and memory without
idle model polling or one manual dispatch message per node. The main model and
effort remain your selection. [Protocol and diagrams →](task-graph.md)

The commander can call `model_apply` with
`{"worker":"reader","input":"image"}` before publishing a screenshot task.
It checks the current or named child model, configures the image route in
the same edit and confirms the running selection. Use `input:"text"` for
ordinary file work. An applied selection confirms configuration. The actual
task still has to demonstrate that the service works and the answer is correct.

`model_preflight` inspects a choice without editing it. `model_recommend`
compares up to five results, taking account of current restrictions, service
observations, verified results for an exact optional `activity` and latency.
Unknown authorization and missing measurements stay visible. Catalogs may
be queried through saved connections. No inference probe is sent. Pass the
chosen provider, model, effort and both returned revisions to `model_apply`.
Only an idle child can be changed. The main Session remains under your control.

Set `input_modality` to `image` for visual interpretation, or `text` for file
operations such as renaming a PNG. A PNG or JPEG input path implies image
work when the field is omitted. Use `min_context` for a required token window.
The coordinator checks these requirements at publication and rechecks the
running configuration and local service evidence immediately before delivery.
The latest complete catalog can rule out a delisted model, a withdrawn reasoning
effort or a reduced context window. If a queued task loses its route, the
commander receives the reason and can correct the selection before publishing
again. A blocked follow-up
leaves the original attempt waiting for an explicit reply.

The **Session pool** strip opens each child's conversation or memory. It scrolls
independently of the map so more identities do not shrink the task graph. Task
nodes show readiness, waiting reasons, claims and reports; the task inspector
links dependencies and the actual attempt's historical conversation. Icon chips
highlight ready, working, review, waiting and completed work.

The **Recent sessions** tree keeps the main commander above its child Sessions.
Click a child to switch readers; **Main conversation** returns to the commander
and preserves its unsent draft. User messages go through the main Session;
messages submitted while it is working wait for its next input boundary.
Historical Sessions remain selectable without restarting a worker.

**Manage Sessions** is available beside Chat history and in the Command Map toolbar and Session history picker. **Archive** moves a Session out of the usual lists; **Archived → Restore** returns it without starting the CLI. Restoring the latest Mission Session also restores its current selection when no newer Session is selected, so it can be continued explicitly. **Delete permanently** requires typing the exact Session ID and removes its conversation, request/response capture, usage and Session configuration. Idle connections in the same Project disconnect first. Running work and active mission dependencies block removal. Agent identities, persona/memory, Project files and independent mission reports remain. Native Echidna validates typed Research, Session summary and evolution references while holding its Session leases; Memory history is preserved. Unrelated history does not block deletion; dependent records are listed with their source and reference. Corrupt history or lock failures remain visible errors. If Native facts were already removed using the CLI, deletion can still clear the Session's remaining Web data. An interrupted deletion remains visibly unavailable and can be retried explicitly from Archived, including after restarting the workbench.

The commander can also reclaim children on your instruction or when its plan no
longer needs them. `worker.close` releases an idle child's process and display
caches while keeping its Session and experience for `worker.open` to reuse.
`session.archive`, `session.restore` and `session.delete` manage an exact child
Session through the existing lifecycle checks; each records a reason, and
permanent deletion requires the exact Session ID in both `session` and `confirm`.
These commands cannot target the main Session. There is no automatic idle timer.
The commander first reviews reports, retains useful lessons and resolves pending
work. It can cancel an exact obsolete queued host/agent message with
`message.cancel`, including a stale notification addressed to itself; the original
message and cancellation reason remain recorded. User messages and sent or unknown
deliveries cannot be cancelled. Pending work blocks closure; unfinished missions also block
archival or deletion. Closing releases runtime resources, while deleting removes
the selected conversation and its private records. Neither removes the entire
worker, its persona/memory, Project artifacts or independent reports. Current
main Sessions receive this guidance with their next ordinary input; saved
personas need not be overwritten to discover the new control commands.

An idle prompt may still own a background Job/PTY. When closing, archiving the
current Session or deleting any Session would close a connected process, the
host first confirms its native release boundary. Background work, stopped/cancelled turns, required recovery and
unresolved model/configuration/Agent reloads must be handled explicitly first.
Archiving a historical Session leaves the current process running.

When the commander is busy, your messages wait for the next idle input boundary,
ahead of ordinary queued host/agent notifications. Exact native `/resume`,
`/context` and `/agent reload` controls run first; each priority class keeps FIFO
order. Already delivered input and running turns are not interrupted or replayed.
Messages do not expire automatically, and the durable queue history keeps its
original order. The commander checks current facts before cancelling an obsolete
automated message; it cannot discard your messages or cancel unfinished work just
to make a Session removable.

The Command map marks Sessions [awaiting recovery](#recovery) in amber. For a child that
has entered context recovery, the commander can explicitly request a summary
with `worker.send` and the exact message `/compact`. Resolve any unknown
execution outcome first. A child's message to the commander retains its
attribution and cannot trigger this action.

The icon submenu under **Command map** opens Conversation, All sessions,
Requests, Configuration, Instructions, Memory, Billing and Experience as separate
pages. Icon buttons show the main/child identities directly. **Session history**
opens a tree of the main Session, its children and each identity's saved Sessions.
The selection stays in the URL, including on reload and browser Back. Main Session configuration is
editable; child configuration and instructions are read-only. Unsaved main
configuration and conversation drafts survive navigation within the workspace.

On the map, drag a panel's title bar and resize its edges or corners. Double-click
the title or use its maximize icon for a large reader; restore returns to the
saved layout. **Panels** shows or hides the map, conversation, activity and mission
overview. Desktop and mobile layouts are saved separately; mobile uses a single
column with maximize/restore controls.

The Session reader keeps its identity/status and icon actions in two compact
rows. Its empty composer uses one line and expands while typing. Main Session
management opens separately so it does not displace the conversation. Maximize
also increases the panel height and brings it into the visible workspace.

**Requests** shows the selected Session's request list, captured inputs and
decoded responses, using the same inspector as Overview. Both API-key and
subscription connections use native CLI observations. **Sent** includes the
instructions, messages, tool results and request context actually prepared for
that attempt; incremental requests show only their prepared incremental portion.
**Response** updates as text, reasoning, public summaries and tool calls arrive.
It also shows actual HTTP status, returned error content and explicit omission
reasons. Failed or interrupted attempts retain their observed partial content. Capturing
a prepared request does not prove that the service received it. Omitted image
payloads and opaque request/SSE continuation fields are labeled. Historical records
without captured content remain explicitly unavailable. Usage stays in **Billing**.

Switch missions with the stacked cards beside **New mission**. The front card
shows the current mission; click it to open a card grid with full titles, status
and short goals. The current mission appears first, and selecting a card closes
the grid. On narrow screens the cards use a scrollable single column.
Result files show their relative paths to distinguish repeated names, and
JavaScript `.mjs` / `.cjs` results support text previews.

任务按照依赖层级从左到右排列。罗盘标记主 Session，卡片显示负责人、就绪原因和报告检查结果。点任务可突出显示前置任务、后续依赖和对应的子 Session。点子 Session 可查看它已领取和可领取的任务。进度环按已验收的任务数计算，活动连线指向运行中的任务。

| 操作 | 使用方法 |
| --- | --- |
| 切换任务 | 打开右上角的任务卡叠，按方向键浏览，用 Home 或 End 跳到首尾。按 Enter 打开，Esc 返回。 |
| 管理窗口 | 打开 **Panels**，点图标卡片显示或隐藏对应窗口。按 Esc 收起菜单，点 **Reset layout** 恢复默认布局。 |
| 复盘目标如何完成 | 点 **Path** 按层看每步的问题、发现和选路理由。并行验证放在同一层。完成后可选择验收条件查看证据来源，展开 **Other branches** 查看旁支。点卡片定位原任务，点 **Map** 或按 Esc 返回。 |
| 查看一条任务路径 | 选中任务或报告，点 **Fit path** 把关联任务放进视野。在最大化地图或手机上，点 **Inspect** 进入详情。 |
| 查找和筛选 | 在 **Find a task** 输入任务标题、ID、目标或负责人。用 Enter / Shift+Enter 顺向或逆向定位。点 **List** 切换列表，可配合状态筛选。点一行回到图上，按 Esc 关闭列表。 |
| 调整视野 | **Active** 定位当前工作，**Selection** 回到所选节点，**Fit** 显示整张图。大图默认聚焦到可读的卡片。可拖动画布、滚轮缩放或双指缩放。宽屏还可点击或拖动右下角小地图。 |
| 键盘操作 | 聚焦画布后，按 `/` 搜索，方向键平移，`+` / `−` 缩放，`0` 查看全图，`F` 聚焦当前工作，`P` 查看所选路径。用 Tab 定位节点，按 Enter 或空格选中。 |

可拖动节点调整位置，用 **Reset node positions** 恢复排列。实时刷新时保留手动视角、节点位置和子 Session 栏的滚动位置。移动节点只影响浏览器中的展示。任务详情可跳转到对应尝试的原始对话和报告。

Session output uses the same conversation renderer as Overview: Markdown replies,
grouped Activity, expandable commands, separate stdout/stderr and exit codes,
with original records available. Generated task handoffs start collapsed.
Expanded output stays open during live updates, including when inspecting
historical Sessions through their own Project's retained output records.
The **Results** tab shows that Session's task reports, checks, reviews and retained
attachments. Text attachments up to 256 KiB preview inline, with Markdown rendered
as a document; all attachments remain downloadable. Clicking a report node opens
its originating Session's results. The reader is a resizable map panel; the
Conversation page opens it maximized. Escape restores a maximized panel.

Mission **Memory** lists the selected worker's Agent and Project memory documents.
Click a file chip to read its Markdown; **Refresh** discovers new notes and reloads
the selected file. All documents here are read-only, with no editor or save action.
The Agent maintains them through the existing native memory/lesson path. The
separate Overview memory editor keeps its existing Core editing behavior.

Each task sent through Chat or Command Map also carries an Agent operating guide:
the native binding, authoring paths for persona/work/methods and Research prompts,
and the correct inspect, edit and reload workflow. Source files are distinguished
from the Session's durable loaded instructions and RSI revisions. Saving a file
does not reload a running Session. In ordinary Chat, the Agent can request a reload
through the local endpoint supplied in its operating guide. It returns immediately
and applies the existing native `/agent reload` after the current turn completes.
The commander uses `worker.send` to queue that exact control for itself or a child.
Neither route interrupts tools or changes an in-flight request. Check the native
reply before claiming application; queued or sent is not applied. Manual
`/agent reload` remains available in the same conversation when idle. Built-in research has no editable
source directory until explicitly exported. Unavailable authoring files are
reported without preventing a durable Session from continuing.

**Operating guide** in Agent content and Command Map Instructions shows that same
platform guidance as read-only Markdown, including the current source paths and
the update procedure. It previews the guide for subsequent ordinary input, not
an old request or the Session's loaded persona. **Refresh source** only rereads
the displayed file; it does not send `/agent reload`. The RSI labels describe the
source settings; accepted RSI persona/method revisions can differ from those files.

Chat and the commander proactively consider focused persona or method improvements
when actual failures, user corrections or verified reusable procedures justify
them. Preserve the user's role, task contract, model choices and fixed rules.
Children report improvements to the commander. Source edits remain saved-only
until a compatible reload. This ordinary file-update and
reload workflow does not enable RSI or trigger its diagnostic/comparison calls.
A built-in definition must be
exported before source editing. Enabling RSI on a previously non-RSI identity
requires a new Session; disabling RSI on a retained RSI-enabled Session does too.
The operating guide reports that mismatch rather than claiming its text disabled
the durable binding. This workflow does not silently enable RSI or migrate history.
Native RSI changes persona/methods, not the work contract. No useful change is a
valid outcome, and writing a revision does not prove better task performance.

**Command map → New mission** starts the built-in commander using the selected
text model and reasoning effort. The commander uses native tools and a local
control CLI to create specialist identities, assign work, observe events and
review reports. The operator manages the main Session; the commander designs each
child's persona and working methods before choosing its model/effort and dispatching
work. Child configuration, instructions and memory are read-only in the browser.
The main conversation uses the same text/vision picker as Overview. A model change
during execution applies at its next input boundary. Worker settings also become
the defaults for its next Session. Profiles remain in TOML.

Workers have independent persistent Projects because the native runtime permits
one Chat process per Project. Their stable Agent IDs own their scoped memory;
the same Session can be reused, or a new Session can retain the identity and
memory. Generated definitions optionally enable native RSI. Existing definitions
must use the same stable ID, agent-scoped memory and an exposed `run_command`.
Instruction source edits require explicit `/agent reload` to update a saved
Session binding; changing RSI availability or active improvement requires a new Session.

The coordinator starts only explicitly dispatched tasks whose dependencies have
been accepted, while respecting declared exclusive resources and the mission's
parallel-worker count. Tasks stay pending review after report submission. The
commander accepts each report against its checks; artifacts are
retained as report attachments, hashed on submission and rechecked against their
working files on acceptance. Later edits do not replace earlier report attachments;
previous attempts retain their downloadable reports in the task history. The final mission report maps
each goal criterion to accepted reports. A completed native turn alone never
accepts a task. Resource declarations coordinate workers; they are not a sandbox.

The page offers a task map, all coordinator/worker Sessions, report details,
recent events and an experience view. Sourced lessons are written through the
existing native Core Memory file owner. Attempt comparisons retain observed
usage/time and the author's comparability limits; they do not prove general
model improvement or automatically adopt a new method.

Every Session has **Instructions**, **Configuration** and **Billing** entry
points, including from a selected map node. Instructions render Markdown first;
only the main Session offers source editing. The map keeps its selected node and
camera when the detail window closes. Source/configuration views identify the
current persistent identity; they do not claim to reconstruct historical prompts.
Receipts are scoped to the selected Session and reuse the existing usage ledger.
Missing price or usage fields are not converted into invented monetary charges.
[Map configuration](command-configuration.png) ·
[Child Session receipt](command-billing.png) ·
[Mobile configuration](command-mobile-configuration.png)

**Pause dispatch** holds queued inputs and new tasks while running work continues.
**Request stop** uses native SIGINT; **Resume after stop** explicitly sends
`/resume`. Restarting the Web service leaves the mission paused and does not
replay interrupted tasks. Inspect an unknown attempt's Session and resolve it
before dispatching again. Stable operation IDs make a repeated control request
return its recorded outcome; an unconfirmed operation remains explicit.

Coordinator facts live in `command/missions.sqlite3` beneath the existing local
Web archive. Worker Projects, definitions, per-Session settings and per-input
configuration snapshots remain beside it. Native execution facts remain in each
worker Project. The coordinator adds no dependency or native AgentLoop.
[Architecture and verification](mission-workspace.md).

In `--demo`, a deterministic local Provider drives a two-worker sample through
real CLI tools and report review. It demonstrates the control path with labeled
sample artifacts; it does not perform or evaluate an arbitrary real mission.

<a id="configuration"></a>

## 配置与模型

新会话从启动配置继承模型与运行默认值，每个会话的设置另存到该项目的本地 Web 归档。Web 新建 Chat 使用独立的通用定义，引导模型根据首个任务编写人格；不会继承默认漏洞研究人格。切换或重启工作台后，恢复会话仍使用自己的配置。首次从 CLI 导入的旧会话没有 Web 配置快照，其模型设置取本次启动的默认值。手动配置的外部人格和方法文件可被多个会话共用。编辑同一文件会更新共享定义；已有会话保留自己绑定的版本，可用 `/agent reload` 显式载入。同一人格换文件路径时使用 `/agent reload <path>`，改用另一人格时使用 `/agent use <path>` 开新会话。

Under **Configuration → Context budget**, drag a slider or enter an exact percentage to two decimal places. Entering 12.34% writes 1234 basis points to the session’s TOML. **Reset** restores the default for that field. For item and byte limits, tap **−** or **+** to change the count by one, or type the exact value. [Context budget](context-budget.png) · [Agent content](agent-content.png)

New Providers use **New text defaults** unless you select an existing capability mapping. Saving creates a separate editable mapping with a 1,048,576-token context window, text/streaming/tool calls/usage enabled, and image/structured output/incremental input disabled. Reasoning effort and maximum output remain at the service default. New mappings use the same initial values. These are editable configuration defaults, not a guarantee of the model's capacity; adjust them to the service's declared capabilities. Existing mappings and Session selections are preserved.

**Configuration → Self-improvement (RSI)** shows the selected Agent source’s RSI enablement, persona/method scopes, active improvement switch, fixed rules and manifest path. These switches live in `[rsi]` in `agent.toml`, not the Provider configuration. This page shows the source configuration, not proof of the current Session's RSI binding. The view is read-only. Changing RSI availability or active improvement requires a new Session; a compatible source revision can be applied with `/agent reload`. The native result determines whether a change was applied.

Open **Configuration → MCP servers**. **Session connections** lists servers added here and servers the Agent registered with `"scope":"session"`. They return when you reopen this Chat and stay out of other Chats. **Project MCP servers** lists shared registrations and is also available when no Session is open. A Session registration takes precedence over a shared server with the same name.

For a private connection, ask the Agent to register and reload the server with `"scope":"session"`. The reload option `"session":"current"` selects the Chat to update and leaves storage scope unchanged. To share a new registration, use `"scope":"project"`.

**Refresh** reads saved registrations and the last Session report without starting a process, contacting a server or discarding drafts. **Applied** means a registration has taken effect on disk. **Ready** and the tool count come from the selected Chat’s latest report. If a change is pending, ask the Agent to run `mcp_reload` for that server and scope. The current connection stays visible until the change takes effect.

Under **Session connections**, choose **Add server** or **Edit server**. Select **Stdio** for a command, arguments, environment and working directory, or **HTTP** for an endpoint and optional bearer credential reference. **Test connection** runs Echidna’s native discovery using the displayed settings and timeouts, including unsaved edits. A Stdio test starts the configured process. The test reads the tool list. Existing argument and environment values stay masked. Finish the dialog and use **Save changes** to write the configuration for this session. [MCP server dialog](mcp-server.png)

<a id="subscription"></a>

### 订阅登录

Under **Providers**, choose **ChatGPT subscription** or **Codex subscription** and click **Sign in ↗**. Complete authorization in the new browser tab. If the browser blocks the tab, click **Open sign-in page**. When the CLI reports the final result, the workbench closes its sign-in tab and returns to Configuration. Successful authorization refreshes the shared account connection; select it in a Session’s model picker to use it. Unsaved configuration edits are retained. The workbench supplies the service endpoint, account label, and private credential directory, and reuses an existing subscription binding. [Subscription login](subscription-login.png)

If no callback arrives, **Cancel sign-in** releases the pending login so you can start again. A failed or canceled attempt does not install a new provider connection.

Connected accounts show **Sign out**, with the email, name and plan supplied by
the native Codex subscription status when available. The local account label is
shown separately; it is not the account name. Display claims never authorize
access. Sign-out uses native `auth logout`, clears the displayed profile and
reports if local credentials were cleared without confirmed remote revocation.

<a id="models"></a>

### 模型目录与思考档位

在 **Configuration → Providers → Add provider** 中选择自定义连接或预设。DeepSeek、Moonshot AI、OpenRouter、SiliconFlow、LM Studio 和 Ollama 预设只填写新连接的基础地址与 Chat Completions 协议。请核对所在地区和服务的实际地址，填入模型 ID 和 API Key 或环境变量名。保存前可以直接看到完整的 POST 路径。订阅保留原登录流程，使用 Responses 协议。

粘贴含 `/chat/completions` 或 `/responses` 的完整地址时，点 **Use base URL** 可以拆分地址并匹配协议。保存连接后，点击 **Browse models** 读取目录。超过八个模型时，可按模型名称或 ID 筛选，按 Enter 将第一项填入草稿，按 ↓ 移到下拉框继续选择。没有目录的服务可以直接输入模型 ID。对于只在本机使用且明确忽略 API Key 的服务器，请填入专用的非敏感值，不要复用云服务密钥。

[查看连接配置](configuration-providers.png) · [选择推理档位](composer-effort.png)（离线演示）

Chat Completions 连接需支持流式函数调用，关闭 **Incremental input** 和 **Hosted image generation**。根据服务能力核对 **Capabilities** 中的上下文窗口、视觉、JSON 输出与用量报告。不同服务的模型能力各异。接入文字模型时，若当前视觉路由固定为 **Use text model**，可先在 **Vision model** 中选 **Automatic**。配套 CLI 的协议配置见 [Echidna 接入指南](https://github.com/F0und-icu/echidna-agent/blob/main/guides/setup.md)。

对话中点击文字或视觉模型，可按 ID、显示名称和连接名称搜索，或筛选单个连接。选择会即时保存，运行中的任务在正常结束后应用。目录失败仅影响对应连接，刷新可重新读取。API 连接还可以点 **+ ID** 输入私有部署名，沿用该连接的能力声明与预设思考档位。

思考选项跟随当前模型实际公布的级别。未公布的已存值保留显示，**Provider default** 让服务自行决定。**Show thinking** 仅控制返回的推理与摘要如何显示。

**Configuration → Providers → Catalog client
version** sets `codex_subscription.catalog_client_version`; leave it empty to
use the native CLI default. Save the setting before refreshing the model picker
to request a newer catalog. This compatibility version does not replace or
upgrade the Echidna binary.

On macOS, startup inherits enabled system HTTP/HTTPS proxy endpoints for native
OAuth, catalog and model requests. Explicit proxy environment variables take
precedence. Local callbacks and workspace requests bypass the proxy. PAC scripts
and automatic SOCKS discovery are not implemented; use explicit proxy variables
for those environments. Restart the workbench after changing system proxies.

[任务账单](task-bill.png) · [每日账单](daily-usage.png) · [会话收据动画](billing-receipt.gif)（离线演示） · [使用示例数据的 Agent 活动设计预览](agent-activity.html)

The startup configuration is the shared provider and capability library for both entrances. Saving a shared preset does not change an existing Session's applied model. Selecting a connection imports it into that Session's private configuration; other Sessions and historical snapshots stay independent. A retained connection removed from the library remains visible as **Session only**. New connections use the selected wire protocol and receive an independent capability mapping unless you choose an existing one.

Ordinary tasks carry a labeled model context containing the actual applied selection, available shared presets and usage guidance. It contains no credentials or connection URLs. The conversation collapses this context for readability; Requests retains the sent content. The commander reads current control help, designs each child's persona and methods, then discovers and applies a model using both Session and shared-resource revisions. Users continue to choose the main Session's own models.

Write your task, then use **Text model** and **Vision model** below the message to choose a model and its **Reasoning effort** in the same picker. Search model names and IDs or filter by connection. A dedicated vision provider keeps its own effort setting. When images use the text model, both roles use that model’s effort. **Automatic** routes images to the text model when it supports them, then to the configured vision provider if available. Selections preserve the message draft and attachment. During a task, **Update queued** keeps the current models in place until normal completion. Idle changes apply immediately. Use **+ ID** to enter a private deployment on an API-key connection. [Text model](composer-model.png) · [Vision model](composer-vision.png) · [Vision reasoning effort](composer-vision-effort.png)

From the model search field, press **↓** to focus the first available card. Use **←** and **→** to move between adjacent cards or **↑** and **↓** to move within a column. Press **Enter** to select the focused model.

Model updates keep the current CLI process and conversation open. At an idle boundary, the CLI validates and applies the new model configuration without exporting or replaying the Session history. The next model request uses a fresh ProviderSession; old provider continuation IDs are not transferred. A rejected update leaves the running model intact and the saved configuration visibly pending.

The picker reuses the server's model catalogs for five minutes while the shared configuration is unchanged. Connections load independently. **Refresh models** requests fresh listings. For text and vision, selecting an advertised model and effort can reuse the listing you just opened. The CLI validates the resulting configuration before saving it. Manually entered IDs use the connection’s explicit capabilities. Media selections use their own capability mapping.

You can keep typing in Chat or the Command Map composer while a model change is saving. You can also switch Chats. The running model stays visible until the CLI confirms the change. If the current turn is still running, **Update queued** means it will apply at the next idle boundary.

A dedicated vision model requires declared text, image and streaming support. JSON mode is optional: when it is not declared, the vision request uses the same explicit JSON instructions and strict result validation without sending an unsupported format parameter. **Automatic** uses only the chosen text and vision connections; select a dedicated provider explicitly before expecting it to receive images.

### 图片与音频

媒体功能需要配套支持媒体协议的 Harness；旧版二进制不提供生成和转写能力。
文字、视觉与媒体模型使用同一 Provider 配置库，每个 Session 保存独立选择；媒体设置不会改动文字模型。主控由用户选择，子 Session 由主控通过 `worker.settings` / `worker.configure` 管理。能力来自当前配置的明确声明，不能从模型名称或视觉输入能力推断。

**生图默认跟随当前会话的主连接。** 在 **Configuration → Capabilities** 中确认对应映射已开启 **Hosted image generation**。支持该功能的 API Key Responses 连接显示 **Images · Text model**。**Unavailable** 会说明当前连接或会话配置缺少哪项能力。

**Images · Built-in** 表示该会话使用 Codex 订阅。直接在对话里描述想生成的图片即可，生成会使用订阅额度。配套 Harness 通过订阅图片接口调用 `gpt-image-2`，每次生成一张 PNG。编辑还需要开启 **Image input**。要发送参考图，在 **Vision** 里选择 **Use text model**，再粘贴或拖入图片。图片目录仅在展开 **Third-party image model** 或主动刷新时读取。实际可用额度和账号权限以服务返回为准。

需要专用图片服务时，展开 **Third-party image model**，选择模型并点击 **Use third-party model**。连接和兼容能力映射复用已有配置；已配置第三方时优先使用它，失败不会自动改走文字模型。仅支持编辑的第三方选择会显示 **Edit only** 并明确提示不能生成新图，即使文字模型支持生图也不会自动切换。点击 **Use text model** 移除第三方选择并恢复自动规则；旧 Session 如果保存了图片模型覆盖值，也会显示说明及同一重置入口，点击后恢复服务默认图片模型。

语音和转写也可直接选择已验证预设模型。普通候选只显示服务目录中实际存在的媒体预设；**Advanced** 保留连接、能力映射、自定义 ID 和完整目录搜索。完整目录里的文字模型不会被当成普通图片候选。目录复用五分钟缓存，**Refresh models** 可刷新；异步加载、刷新或保存失败会保留草稿与焦点。配置仍沿保存、排队、原生确认流程生效，未确认的修改不能视为已经应用。

Chat 和 Command Map 主控输入框都支持选择、粘贴、拖入一张 PNG/JPEG；启用转写后也可附加音频。每次最多一个文件，图片上限 32 MiB、音频上限 25 MiB，发送前可预览和移除。主控忙碌时，附件与文字一起等待下一个输入边界。成功持久化的图片、语音和转写文字直接显示在对话中，无需展开 Activity；音频播放不会因普通轮询重置。重开会话继续读取原生保留的媒体；图片可打开原图，媒体均有下载入口。浏览器不支持的音频格式可下载原件。

收到图像生成或编辑的开始事件后，对话里会出现等待画框。图片载入前先按 16∶9 预留空间，解码后按原比例显示。点击图片可打开原图。如果预览失败，点 **Retry** 只会重新读取该图片，不会重新提交生成或编辑任务。

Markdown 图片支持普通 HTTP/HTTPS 地址、当前项目内的本地路径，以及 `artifact:ID` 引用。项目文件按实际内容缓存；原生 Artifact 按会话归属和内容 hash 验证。外部图片由浏览器直接读取，失效或不可达的地址仍可能无法显示。

**Requests** 将专用媒体操作的实际请求、响应、失败和未知结果单独展示。**Billing → Media operations** 保留服务端实际返回的 usage；没有返回就显示未报告，不把缺失用量填成零，也不把文件大小换算成费用。远端完成与本地媒体持久化是两个状态；只有后者会成为可重开的对话产物。

<a id="interaction"></a>

## 布局与输入

进入 **Edit layout** 后，拖住卡片标题即可跨行移动，放在空白处或叠在另一张卡片上。其余卡片保持原位。拖动中按 Esc 可取消，从任意边缘或角落拖动可调整大小。键盘用户可在标题手柄上用方向键移动，在右下角手柄上用方向键缩放。桌面和窄屏分别记住位置与尺寸。要找回移出视野的卡片，可滚动画布，或在 **Add panel → Restore default layout** 恢复默认布局。

在 **Activity → run_commands** 中，展开某一条命令即可查看直接进程结果和输出预览。stdout 与 stderr 分开展示，完整的空流会收起，部分输出标明实际保留的字节数。**Original record** 显示记录预览，**Batch details** 提供批次入参和结果预览。普通 `run_command` 也支持展开查看。在离线演示输入 `Run the two release checks and show the JSON result.` 即可试用。

输入框支持选择、粘贴或拖入单张 PNG / JPEG（最多 32 MiB），可在发送前预览和移除。提交时 CLI 会检查当前配置能否接收图片。若 Provider 在可观察的 Responses 事件流中提供公开推理摘要，**Activity** 会随当前会话展示；其他连接仍可查看 CLI 报告的采样阶段。

选择任务上下文时，顶栏显示 **Selecting context**，对话输入框上方会显示流动进度条。选择结束后可在 **Activity** 查看结果。开启系统“减少动态效果”时，工作台使用静态指示条。

![实际会话中选择任务上下文时的进度提示](task-selection.gif)

<a id="agent-terminals"></a>

### 命令历史和 Agent 终端

Agent 向交互程序发送输入后，`input_pty` 回执显示写入字节数、观察期间的新输出和进程状态。默认观察 200 毫秒。写入确认后停止等待会保留回执，后续可继续使用原终端。写入途中中断或超时后，程序可能已收到部分内容，运行时不会自动重发。

Chat 输入框右侧的 **Context** 开关决定是否请求模型选择相关历史。每个 Chat 单独保存，默认开启。首条任务没有可选资料或缺失来源时，工作台直接请求主模型。先查看 `/context` 不影响这条规则。有历史、记忆或相关知识时仍会进行选择。忙碌时改动会排队，当前回合结束并收到原生确认后生效。关闭后仍保留当前任务、可验证的历史和必要约束。上下文预算和压缩继续生效，运行中的终端不会关闭。

发送图片前，输入区会检查视觉模型。Command Map 主会话忙碌时，下一条输入将使用排队生效的设置。仅重开生效的更改会等到重开后再采用。若图片暂时无法发送，可直接点 **Choose vision model**，已有文字和附件会保留。

Command Map 由主控逐条决定。任务目标清晰或延续当前工作时默认用本地上下文。需要从多段历史中辨别相关工作时，主控可以在 `task_launch`、`task_advance` 的单个任务、`task.create` 或给子会话的普通 `worker.send` 指令上指定 `task_selection: true`。每条新指令独立选择，无需改写子会话配置。任务的 **Execution details** 显示派工和后续指令的选择。主控的审核通知和规划提醒默认使用本地上下文。

**Capabilities → Runtime** 显示该会话最近上报的终端、MCP 连接、工具数量和上下文选择方式。此页不探测服务器或保存终端原始输出。打开 **View terminals** 可查看输出。Profiles 另外列出有记录的模型、文档和活动。

Unix 上，Agent 可用 `start_pty({"argv":["sh","debug.sh"],"script_terminal":true})` 启动脚本。脚本内可执行一次 `"$ECHIDNA_BIN" terminal -- python3 -m pdb example.py`，相关文件应包含在启动时声明的资源中。调试器在原启动目录获得独立终端，仍由同一会话的 Agent 控制。工作台收到观测后自动分屏，窄屏上下排列。**Split view** 可收起或并排查看两个窗口。启动入口不能接管外部 Terminal。

如果 Chat 已排队更新 Agent 指令，仍有活动的终端或后台作业时可以继续发消息。进程结束后，工作台在下一个正常的空闲边界应用更新。失败或被拒绝的更新保留原有提示。

配套更新 CLI 和 Web 后，打开 **Terminal → Command history**，或在有当前会话时从 **Capabilities → Receipts** 进入。命令历史与 `echidna session commands SESSION_ID --json` 共用版本 2 的原生查询。展开记录可查看证据范围、来源、保存时间和每个流最多 16 KiB 的预览。刷新时按当前会话重新读取，历史回执无法为已结束的终端恢复输入权。

**Call returned** 只表示调用已返回。退出码 0、信号终止、等待超时、未启动和没有结果各有独立标记。成功退出和输出截断可以同时出现。缺少回执或保存失败时不根据输出文字补全结果。切回历史记录和 **Resume** 都不会再次执行命令。

调试时，可以在对话中要求 Agent “在同一个 Python 调试器里暂停，保留断点和变量，等下一个回合继续”。打开 **Terminal → Agent terminals** 查看当前会话的程序、PID、终端标识、启动目录、输出和最近观测时间。没有交互程序时，点 **View command history** 查阅普通命令。

Agent 通过 `tool_search` 搜索 `pty`，用 `list_ptys` 找到本会话仍在运行的进程，再用原来的 `pty_session_id` 读取和输入。只有需要新进程时才使用 `start_pty`。输入、调整终端尺寸和停止程序都由 Agent 的原生工具完成。浏览器只读，可以滚动、回到最新输出、展开查看。切换标签、缩放页面或暂时切到另一个会话都不会改变调试现场。

**Running** 表示原生进程仍在运行，不能据此判断它是否正在等输入。Chat 的 **Stop** 只停止当次回合，后台程序和文件改动可能保留。直接进程退出后，Agent 可用 `poll_pty` 取得最终结果。工作台失去连接后只展示已有记录，缺少最终结果时标注 **Unconfirmed**。历史和 **Resume** 无法恢复已经结束的进程内存。

Command Map 的同一工作会话可以保留调试进程，提交当前结果后再认领下一项任务。调试器的断点和变量留在原进程里，接续任务需要交给同一会话。其他节点只能使用自己的终端。

实时预览最多取最近 32 KiB。历史预览来自已保存的轮询内容或校验过的输出前缀，截断会标注。原生运行时结束后，未保存的输出可能不再可见。界面使用本地打包的 xterm.js 6.0.0 和 FitAddon 0.11.0，随资源提供 MIT 许可。

<a id="recovery"></a>

### 上下文容量与恢复

点击输入框旁的圆环查看可用输入量。**Input breakdown** 展开工具定义、指令、记忆、摘要、历史和当前输入等分项。预算已扣除输出和工具循环预留。原生端会对比逻辑需求与实际待发送的续接估算，两者有重叠，不要相加。图片成本未知，账单仍按服务端上报值计算。

**Automatic compaction** 按会话生效。未配置时默认开启。在 `[runtime]` 中设为 `auto_compact = false` 会关闭压力触发的压缩。历史选择开关 **Context** 和单独启用的 RSI 改进交接各自独立。

Chat 与 Command Map 主控可在面板里调整，正在运行的任务结束后按原生确认生效。子会话只展示自己的观测。热重载成功后旧估算会清除，圆环暂时显示横线。点 **Inspect** 可以立即重新估算。

新版本原生端会在工具批次或回合完成后检查压力。默认达到可用输入量的 80% 时评估压缩，50% 是软目标。长任务中的自动摘要和 **Compact now** 都会使用额外模型请求。只有通过校验且写入成功的摘要才会生效。**Inspect** 仅做本地检查，不会发送草稿。

新版 CLI 报告需要恢复时，Chat 和 Command Map 主会话会在草稿上方显示操作条。

| 当前提示 | 操作 |
| --- | --- |
| **Turn stopped** | 本地预算检查拒绝了输入时，恢复条直接显示超出的 token 数。点容量圆环查看 **Rejected input** 的原因。点 **Resume**（`/resume`）重建模型会话。若只有原续接超限，新估算可能已能放下。已停止的任务和工具不会自动重跑。 |
| **Context limit reached** | 点 **Inspect**（`/context`）查看本地预算估算，再点 **Compact**（`/compact`）请求模型压缩早期历史。 |
| **仍然超限** | 如果必须保留的输入和最新一批工具结果已经超过预算，选择服务明确支持更大窗口的配置。在 **Configuration** 点 **Reopen to apply** 重新打开原会话。 |

点击操作条会保留草稿和附件。也可以单独输入命令，附件会留给下一条任务。恢复后手动发送新指令，已排队的消息会在 CLI 能接收时继续交付。上下文超限期间切换模型会先保存设置，重新打开会话后才生效。使用旧版 CLI 时，请按对话中的提示手动输入命令。

<a id="data"></a>

## 数据与接口

- 后端启动 `echidna chat --debug --output-format jsonl` 并消费 v1 展示事件。会话发现和历史对话分别来自 CLI 的 `session list` 与 `session export`。浏览器通过同源 HTTP 和 SSE 获取数据。
- Overview 连接一个 CLI 会话；Command map 为主控和每个执行者分配独立 Project 与 CLI 进程，以任务和尝试 ID 关联实际 Session 进度。客户端提交任务、读写配置或指引时携带目标会话 ID，工作台检查该 ID 是否仍是活动会话。SSE 的 `change` 通知客户端重新读取状态。
- API key 与订阅连接都由原生 CLI 编码、发送并解码，Web 不再转发模型 HTTP 请求。每次采样和重试通过 CLI 进程标识、原生 request ID 与角色关联请求和响应；不按时间或对话文本猜配。运行配置仍由每个 Session 的私有快照提供，保留原有端点和本机代理。
- 采集内容可能含有对话和项目文本。工作台将请求投影、已解码响应、观察到的用量和会话标题存入 `${XDG_STATE_HOME:-~/.local/state}/echidna-web/<项目路径摘要>/display.sqlite3`，项目归档目录权限为 0700，数据库为 0600。认证头不进入展示事件；请求投影中的图片载荷和不透明续接数据，以及可解析 SSE 拒绝事件中的不透明续接字段会明确省略。HTTP 错误正文与不可解析的 Standard SSE 保留原生既有诊断。旧会话可以恢复对话，但缺失的请求或响应不会从历史重新拼造。
- 请求展示事件标记 `prepared_for_send`：CLI 已准备发出，不代表服务端收到或执行成功。用量携带持久化审计 ID，账单仍按模型上报记录统计。总量为输入加输出，缓存已包含在输入中，推理已包含在输出中。重试和未上报用量的请求可使请求和账单条数不同。
- 每日图按浏览器时区的自然日汇总该项目的所有会话。请求数统计准备发送的请求尝试（包括旧版捕获的 POST），API key 与订阅连接采用同一口径。模型标签取请求或该次运行所选的模型 ID。无法归属的历史报告列在 **Unattributed model**。图表只覆盖本地归档中观察到的活动。
- 保存记忆时使用 CLI 的项目写锁和文档版本，防止覆盖另一个编辑者的改动。保存成功后，Echidna 可在后续任务中读取更新后的文件。

<a id="development"></a>

## 本地验证

将 `ECHIDNA_BIN` 指向支持 JSONL v1 的二进制以运行 CLI 集成用例。浏览器验收使用 Playwright 驱动本机已安装的 Chromium 或 Chrome，可用 `--chrome` 指定路径。集成测试和浏览器验收使用临时项目与回环模型服务。

```sh
npm run typecheck
npm test
npm run test:browser -- --binary "$ECHIDNA_BIN"
```

仅验收终端和回执时，使用 `npm run test:browser -- --suite terminal --binary "$ECHIDNA_BIN"`。该用例使用本地回环服务模拟模型请求，原生 Agent 工具启动真实的 Python 3 调试器，跨回合核对 PID、变量、断点和会话隔离。

仅运行媒体展示、下载错误状态、桌面/手机布局与音频持续播放专项：

```sh
npm run test:browser -- --suite media --binary "$ECHIDNA_BIN"
```

这些用例使用明确标注的离线媒体和回环服务，不代表真实 Provider 的媒体能力或用量验收。
