# Echidna Web

Echidna 的本地会话工作台。在同一个窗口中对话、检查模型请求、查看 token 用量和编辑 Core Memory。Web 端独立维护，通过已安装的 Echidna CLI 接入项目。

![工作台的离线写作会话，展示了三次实际请求、用量、对话和项目记忆](docs/workspace.png)

## 启动

需要 macOS 或 Linux、Python 3.11+ 和支持 `chat --output-format jsonl` 的 Echidna CLI。前端使用原生浏览器模块，安装 Python 依赖即可运行。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
export ECHIDNA_BIN=/path/to/echidna
.venv/bin/python server.py --demo
```

打开 [本地工作台](http://127.0.0.1:8765)。演示会创建临时写作项目，自动运行一次“总结现场笔记”。CLI、文件读取、HTTP 请求和记忆写入均实际执行，模型回答与用量由本机测试服务给出。退出服务会清理演示项目和归档。

接入自己的已初始化项目时，指定项目目录和原有 Provider 配置，再从侧栏新建或恢复会话。

```sh
.venv/bin/python server.py --project /path/to/project --config /path/to/config.toml
```

如 `echidna` 已在 PATH 上，可省去 `ECHIDNA_BIN`。也可用 `--binary` 选择可执行文件，或用 `--port` 修改监听端口。服务仅监听本机回环地址。

按 Ctrl-C 关闭服务。若 CLI 正在处理一轮任务，服务会等待它完成持久化并退出，耗时取决于当前请求或工具。

## 工作台

| 面板 | 操作 |
| --- | --- |
| Request inspector | 选择一次请求，按角色阅读实际发送的系统指令、人格设定与对话正文。Copy 复制当前请求里展示的角色和文本。 |
| Token usage | 按模型上报的用量查看输入、输出及缓存命中，切换统计范围。缓存输入已包含在输入总量内。 |
| Conversation | 发送单行或多行消息，阅读助手的流式回复。CLI 命令结果和恢复提示会单独标明。侧栏可恢复项目中的既有会话。 |
| Memory editor | 查看项目和当前 Agent 的 `core.md`，编辑会话绑定的可写作用域。遇到并发编辑时可比较磁盘版本并保留草稿。 |

进入 **Edit layout** 后，用面板标题旁的手柄拖动换位，用右下角手柄调整大小。两种手柄均支持方向键。**Add panel** 控制显示哪些面板或恢复默认布局。布局保存在当前浏览器中，窄屏可从侧栏单独打开面板。

## 数据与接口

- 后端启动 `echidna chat --output-format jsonl` 并消费 v1 展示事件。会话发现和历史对话分别来自 CLI 的 `session list` 与 `session export`。浏览器通过同源 HTTP 和 SSE 获取数据。
- 对使用 API key 的 Responses 连接，工作台为本次 CLI 进程创建私有配置副本。检查器从回环转发器收到的每次 POST 中提取提示词。展示的角色文本来自该次请求，增量请求只显示本次发送的部分。转发器在尝试连接上游之前归档原文，因此连接失败也会留下记录。原始配置留在原处，Authorization 仅用于所选上游。订阅认证固定使用官方地址，检查器只显示 CLI 报告的采样及状态。
- 如果 Provider 连接依赖 HTTP 或 HTTPS 代理，转发器沿用环境中的 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 和 `NO_PROXY`。本机回环端点始终直连。
- 原文可能含有对话和项目内容。工作台将请求原文、观察到的用量和会话标题存入 `${XDG_STATE_HOME:-~/.local/state}/echidna-web/<项目路径摘要>/display.sqlite3`，项目归档目录权限为 0700，数据库为 0600。只在 CLI 中运行过的旧会话可恢复对话，原文从工作台开始观察时留存。
- JSONL v1 的用量携带持久化审计 ID，实际 POST 没有对应的共同 ID。检查器逐次显示 POST，图表按收到的用量记录统计。重试和未上报用量的请求可使两者条数不同。
- 保存记忆时使用 CLI 的项目写锁和文档版本，防止覆盖另一个编辑者的改动。保存成功后，Echidna 可在后续任务中读取更新后的文件。

## 本地验证

将 `ECHIDNA_BIN` 指向支持 JSONL v1 的二进制即可运行 CLI 集成用例。浏览器检查需要本机 Chromium 或 Chrome，可选用 `--chrome` 指定路径。

```sh
.venv/bin/python -m unittest discover -s tests -v
node --test tests/prompt.test.mjs
.venv/bin/python tests/browser_smoke.py --binary "$ECHIDNA_BIN"
```
