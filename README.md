# Echidna Web

Echidna 的本地会话工作台。在同一个窗口中对话、检查模型请求、查看 token 用量和编辑 Core Memory。Web 端独立维护，通过已安装的 Echidna CLI 接入项目。

![离线工作台中的对话、请求检查器和项目记忆面板](docs/workspace.png)

## 启动

需要 macOS 或 Linux、Node.js 22.16+ 和支持 `chat --output-format jsonl` 的 Echidna CLI。使用 nvm 时，可先在仓库根目录运行 `nvm use` 切换到 Node 22。

```sh
npm ci
npm run build
export ECHIDNA_BIN=/path/to/echidna
npm start -- --demo
```

打开 [本地工作台](http://127.0.0.1:8765)。演示会创建临时写作项目，自动运行一次“总结现场笔记”。CLI、文件读取、HTTP 请求和记忆写入均实际执行，模型回答与用量由本机测试服务给出。退出服务会清理演示项目和归档。

接入自己的已初始化项目时，指定项目目录和原有 Provider 配置，再从侧栏新建或恢复会话。

```sh
npm start -- --project /path/to/project --config /path/to/config.toml
```

如 `echidna` 已在 PATH 上，可省去 `ECHIDNA_BIN`。也可用 `--binary` 选择可执行文件，或用 `--port` 修改监听端口。服务仅监听本机回环地址。

按 Ctrl-C 关闭服务。若 CLI 正在处理一轮任务，服务会等待它完成持久化并退出，耗时取决于当前请求或工具。

## 代码结构

浏览器和本地服务都使用严格模式 TypeScript。浏览器端按面板组织，服务端由 Fastify 提供 HTTP/SSE，由 Echidna CLI 管理会话和执行任务。

| 目录 | 职责 |
| --- | --- |
| [src/](src/) | `client.ts` 连接工作台状态、各面板和账单页。会话、请求检查器、用量账单、记忆编辑器和布局各自维护渲染与交互。 |
| [shared/](shared/) | 前后端共用的会话消息、用量、请求和记忆文档类型。 |
| [server/http/](server/http/) | 同源路由、SSE 状态通知、图片上传和静态资源。 |
| [server/cli/](server/cli/) | CLI 进程、JSONL 事件、活动会话及历史恢复。 |
| [server/provider/](server/provider/) | 模型请求转发、请求头过滤和公开摘要提取。 |
| [server/storage/](server/storage/) | SQLite 展示归档、Core Memory 读写和子命令输出。 |
| [server/demo/](server/demo/) | 临时项目与确定性的本地 Responses 服务，供演示和回归使用。 |

[main.ts](server/main.ts) 管理启动与关闭，[workbench.ts](server/workbench.ts) 协调活跃会话和面板操作。`npm run build` 将前端 ES 模块编译到 `public/assets/`，将本地服务编译到 `dist/server/`。工作台沿用原有 SQLite 表、CLI 文件格式和浏览器布局键。

## Workspace

| View | What you can do |
| --- | --- |
| Conversation | Send text or an image and read streamed replies and code. The **Text model** and **Vision model** icons below the message open settings for that session. Expand **Activity** for model progress and tool output. |
| Request inspector | Read the sent prompt by role, with Markdown headings, lists, tables and code. **Copy** preserves the role labels and original text. |
| Memory editor | Read project and agent memory as Markdown. Use **Edit** and **Preview** on writable files. If another editor changes the file, compare the disk version and keep your draft. |
| Billing | **Task bill** opens at `/billing`. Select a task card to see its token receipt and itemized reports. **Unassigned reports** holds usage with no confirmed task. **Daily bill** at `/billing?view=daily` shows the project total for the selected calendar day and 7- or 30-day charts by model. **Session receipt** at `/billing?view=session` shows the active session, with optional filters for its last 10 or 30 reports. |
| Configuration | At `/configuration`, use the category icons to edit this session’s providers, authentication, runtime, context budget, prompt paths and MCP servers. Named profiles remain in the TOML configuration; choose the text and vision models in the conversation. The API key field indicates whether a key is configured. **Reopen to apply** loads saved settings when the session is idle. |
| Agent content | At `/guidance`, click a category icon to open its Markdown. Categories with several files remember the last one you viewed. External definitions support **Edit** and **Preview**. Built-in definitions open read-only. [Watch the file switcher](docs/agent-content.gif) |

新会话从启动配置继承默认值，每个会话的设置另存到该项目的本地 Web 归档。切换或重启工作台后，恢复会话仍使用自己的配置。首次从 CLI 导入的旧会话没有 Web 配置快照，其模型设置取本次启动的默认值。外部人格和方法文件可被多个会话共用。编辑同一文件会更新共享定义；已有会话保留自己绑定的版本，可用 `/agent reload` 显式载入。同一人格换文件路径时使用 `/agent reload <path>`，改用另一人格时使用 `/agent use <path>` 开新会话。

Under **Configuration → Context budget**, drag a slider or enter an exact percentage to two decimal places. Entering 12.34% writes 1234 basis points to the session’s TOML. **Reset** restores the default for that field. For item and byte limits, tap **−** or **+** to change the count by one, or type the exact value. [Context budget](docs/context-budget.png) · [Agent content](docs/agent-content.png)

**Configuration → Self-improvement (RSI)** shows the selected Agent source’s RSI enablement, persona/method scopes, active improvement switch, fixed rules and manifest path. These switches live in `[rsi]` in `agent.toml`, not the Provider configuration. The view is read-only: source edits require a new session; reopening or `/agent reload` does not change an existing session’s RSI binding.

Under **Configuration → MCP servers**, choose **Add server** or **Edit server**. Select **Stdio** for a command, arguments, environment and working directory, or **HTTP** for an endpoint and optional bearer credential reference. **Test connection** runs Echidna’s native discovery using the displayed settings and timeouts, including unsaved edits. A Stdio test starts the configured process. The test reads the tool list. Existing argument and environment values stay masked. Finish the dialog and use **Save changes** to write the configuration for this session. [MCP server dialog](docs/mcp-server.png)

Under **Providers**, choose **ChatGPT subscription** or **Codex subscription** and click **Sign in ↗**. Complete authorization in the new browser tab. If the browser blocks the tab, click **Open sign-in page**. When the CLI reports the final result, the workbench closes its sign-in tab and returns to Configuration. Successful authorization reloads the account state and connects the provider to this session; unsaved configuration edits are retained. The workbench supplies the service endpoint, account label, and private credential directory, and reuses an existing subscription binding. [Subscription login](docs/subscription-login.png)

If no callback arrives, **Cancel sign-in** releases the pending login so you can start again. A failed or canceled attempt does not install a new provider connection.

[Task bill](docs/task-bill.png) · [Daily bill](docs/daily-usage.png) · [Receipt animation](docs/billing-receipt.gif) · [Agent activity design preview with sample data](docs/agent-activity.html)

Write your task, then use **Text model** and **Vision model** below the message to choose a model and its **Reasoning effort** in the same picker. Models appear in a flat list; connection names only distinguish identical model IDs. A dedicated vision provider keeps its own effort setting. When images use the text model, both roles use that model’s effort. **Automatic** routes images to the text model when it supports them, then to the configured vision provider if available. Selections preserve the message draft and attachment. While a task is running, changes are marked **Next** and apply before your next message; the current task continues with its original models. Idle changes apply immediately. For a custom model ID, type the ID for the selected connection and press Enter. [Text model](docs/composer-model.png) · [Vision model](docs/composer-vision.png) · [Vision reasoning effort](docs/composer-vision-effort.png)

进入 **Edit layout** 后，拖住卡片标题即可跨行移动，放在空白处或叠在另一张卡片上。其余卡片保持原位。拖动中按 Esc 可取消，从任意边缘或角落拖动可调整大小。键盘用户可在标题手柄上用方向键移动，在右下角手柄上用方向键缩放。桌面和窄屏分别记住位置与尺寸。要找回移出视野的卡片，可滚动画布，或在 **Add panel → Restore default layout** 恢复默认布局。

在 **Activity → run_commands** 中，展开某一条命令即可查看退出码和返回内容。stdout 与 stderr 分开展示，完整的空流会收起；部分输出标明实际保留的字节数。**Original record** 可查看原始记录，**Batch details** 保留整批入参和结果。普通 `run_command` 也支持展开查看。在离线演示输入 `Run the two release checks and show the JSON result.` 即可试用。

输入框支持选择、粘贴或拖入单张 PNG / JPEG（最多 32 MiB），可在发送前预览和移除。提交时 CLI 会检查当前配置能否接收图片。若 Provider 在可观察的 Responses 事件流中提供公开推理摘要，**Activity** 会随当前会话展示；其他连接仍可查看 CLI 报告的采样阶段。

选择任务上下文时，顶栏显示 **Selecting context**，对话输入框上方会显示流动进度条。选择结束后可在 **Activity** 查看结果。开启系统“减少动态效果”时，工作台使用静态指示条。

![实际会话中选择任务上下文时的进度提示](docs/task-selection.gif)

## 数据与接口

- 后端启动 `echidna chat --output-format jsonl` 并消费 v1 展示事件。会话发现和历史对话分别来自 CLI 的 `session list` 与 `session export`。浏览器通过同源 HTTP 和 SSE 获取数据。
- 目前每个工作台同时连接一个 CLI 会话。客户端提交任务、读写配置或指引时携带目标会话 ID，工作台检查该 ID 是否仍是活动会话。SSE 的 `change` 通知客户端重新读取状态。后续接入多任务分发时，可复用会话 ID 与配置，再为每个任务分配独立 ID，将其关联到实际 CLI 进度事件。
- 对使用 API key 的 Responses 连接，工作台为本次 CLI 进程创建私有配置副本。检查器从回环转发器收到的每次 POST 中提取提示词。展示的角色文本来自该次请求，增量请求只显示本次发送的部分。转发器在尝试连接上游之前归档原文，因此连接失败也会留下记录。原始配置留在原处，Authorization 仅用于所选上游。订阅认证固定使用官方地址，检查器只显示 CLI 报告的采样及状态。
- 如果 Provider 连接依赖 HTTP 或 HTTPS 代理，转发器沿用环境中的 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 和 `NO_PROXY`。本机回环端点始终直连。
- 原文可能含有对话和项目内容。工作台将请求原文、观察到的用量和会话标题存入 `${XDG_STATE_HOME:-~/.local/state}/echidna-web/<项目路径摘要>/display.sqlite3`，项目归档目录权限为 0700，数据库为 0600。只在 CLI 中运行过的旧会话可恢复对话，原文从工作台开始观察时留存。
- JSONL v1 的用量携带持久化审计 ID，实际 POST 没有对应的共同 ID。检查器逐次显示 POST，账单按模型上报的用量记录统计。总量为输入加输出，缓存已包含在输入中，推理已包含在输出中。重试和未上报用量的请求可使请求和账单条数不同。
- 每日图按浏览器时区的自然日汇总该项目的所有会话。请求数取自工作台捕获的 POST，订阅直连只有用量报告。模型标签取请求或该次运行所选的模型 ID。无法归属的历史报告列在 **Unattributed model**。图表只覆盖本地归档中观察到的活动。
- 保存记忆时使用 CLI 的项目写锁和文档版本，防止覆盖另一个编辑者的改动。保存成功后，Echidna 可在后续任务中读取更新后的文件。

## 本地验证

将 `ECHIDNA_BIN` 指向支持 JSONL v1 的二进制以运行 CLI 集成用例。浏览器验收使用 Playwright 驱动本机已安装的 Chromium 或 Chrome，可用 `--chrome` 指定路径。集成测试和浏览器验收使用临时项目与回环模型服务。

```sh
npm run typecheck
npm test
npm run test:browser -- --binary "$ECHIDNA_BIN"
```
