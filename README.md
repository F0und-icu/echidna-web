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

## 工作台

| 入口 | 操作 |
| --- | --- |
| Request inspector | 选择一次请求，按角色阅读实际发送的系统指令、人格设定与对话正文。Copy 复制当前请求里展示的角色和文本。 |
| Billing | 在独立的 `/billing` 页面查看当前会话的 token 流水小票。可切换整个会话、最近 10 条或最近 30 条用量报告，也可以从侧栏选择其他会话对账。展开一行可查看审计 ID 和已关联请求。 |
| Conversation | 发送文字或附图，阅读流式回复，按语言查看和复制代码块。展开 **Activity** 查看模型进度与工具记录。侧栏可恢复会话。 |
| Memory editor | 查看项目和当前 Agent 的 `core.md`，编辑会话绑定的可写作用域。遇到并发编辑时可比较磁盘版本并保留草稿。 |

进入 **Edit layout** 后，拖住卡片标题即可跨行移动，放在空白处或叠在另一张卡片上。其余卡片保持原位。拖动中按 Esc 可取消，从任意边缘或角落拖动可调整大小。键盘用户可在标题手柄上用方向键移动，在右下角手柄上用方向键缩放。桌面和窄屏分别记住位置与尺寸。要找回移出视野的卡片，可滚动画布，或在 **Add panel → Restore default layout** 恢复默认布局。

在 **Activity → run_commands** 中，展开某一条命令即可查看退出码和返回内容。stdout 与 stderr 分开展示，完整的空流会收起；部分输出标明实际保留的字节数。**Original record** 可查看原始记录，**Batch details** 保留整批入参和结果。普通 `run_command` 也支持展开查看。在离线演示输入 `Run the two release checks and show the JSON result.` 即可试用。

输入框支持选择、粘贴或拖入单张 PNG / JPEG（最多 32 MiB），可在发送前预览和移除。提交时 CLI 会检查当前配置能否接收图片。若 Provider 在可观察的 Responses 事件流中提供公开推理摘要，**Activity** 会随当前会话展示；其他连接仍可查看 CLI 报告的采样阶段。

选择任务上下文时，顶栏显示 **Selecting context**，对话输入框上方会显示流动进度条。选择结束后可在 **Activity** 查看结果。开启系统“减少动态效果”时，工作台使用静态指示条。

![实际会话中选择任务上下文时的进度提示](docs/task-selection.gif)

## 数据与接口

- 后端启动 `echidna chat --output-format jsonl` 并消费 v1 展示事件。会话发现和历史对话分别来自 CLI 的 `session list` 与 `session export`。浏览器通过同源 HTTP 和 SSE 获取数据。
- 对使用 API key 的 Responses 连接，工作台为本次 CLI 进程创建私有配置副本。检查器从回环转发器收到的每次 POST 中提取提示词。展示的角色文本来自该次请求，增量请求只显示本次发送的部分。转发器在尝试连接上游之前归档原文，因此连接失败也会留下记录。原始配置留在原处，Authorization 仅用于所选上游。订阅认证固定使用官方地址，检查器只显示 CLI 报告的采样及状态。
- 如果 Provider 连接依赖 HTTP 或 HTTPS 代理，转发器沿用环境中的 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 和 `NO_PROXY`。本机回环端点始终直连。
- 原文可能含有对话和项目内容。工作台将请求原文、观察到的用量和会话标题存入 `${XDG_STATE_HOME:-~/.local/state}/echidna-web/<项目路径摘要>/display.sqlite3`，项目归档目录权限为 0700，数据库为 0600。只在 CLI 中运行过的旧会话可恢复对话，原文从工作台开始观察时留存。
- JSONL v1 的用量携带持久化审计 ID，实际 POST 没有对应的共同 ID。检查器逐次显示 POST，账单按模型上报的用量记录统计。总量为输入加输出，缓存已包含在输入中，推理已包含在输出中。重试和未上报用量的请求可使请求和账单条数不同。
- 保存记忆时使用 CLI 的项目写锁和文档版本，防止覆盖另一个编辑者的改动。保存成功后，Echidna 可在后续任务中读取更新后的文件。

## 本地验证

将 `ECHIDNA_BIN` 指向支持 JSONL v1 的二进制以运行 CLI 集成用例。浏览器验收使用 Playwright 驱动本机已安装的 Chromium 或 Chrome，可用 `--chrome` 指定路径。集成测试和浏览器验收使用临时项目与回环模型服务。

```sh
npm run typecheck
npm test
npm run test:browser -- --binary "$ECHIDNA_BIN"
```
