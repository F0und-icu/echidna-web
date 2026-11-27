<p align="center">
  <img src="docs/readme/banner.svg" width="100%" alt="Echidna Web — A local workspace for agent work">
</p>

<p align="center">
  <strong>对话、调度与验收，都在同一个本地工作台。</strong><br>
  从一个 Session 开始，在任务地图中追踪执行、查看输出、审阅结果。
</p>

<p align="center">
  <a href=".nvmrc"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.16-52684c?style=flat-square" alt="Node.js 22.16 or newer"></a>
  <a href="tsconfig.json"><img src="https://img.shields.io/badge/TypeScript-strict-766589?style=flat-square" alt="Strict TypeScript"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/Powered%20by-Echidna%20CLI-93643e?style=flat-square" alt="Powered by Echidna CLI"></a>
</p>

<p align="center">
  <a href="#quick-start">快速开始</a> ·
  <a href="#features">功能预览</a> ·
  <a href="#command-map">任务地图</a> ·
  <a href="#models">模型与配置</a> ·
  <a href="#docs">使用文档</a> ·
  <a href="#development">本地开发</a>
</p>

---

**Echidna Web** 是 Echidna CLI 的本地浏览器工作台。既可以直接在 Chat 中完成任务，也可以让持久化主控 Session 拆分工作、配置执行者并审阅报告。对话、工具输出、请求响应、记忆和用量都能在相应 Session 中查看。

<p align="center">
  <a href="docs/readme/workspace.png"><img src="docs/readme/workspace.png" width="100%" alt="Echidna 工作区：对话与模型选择、请求响应、Markdown 记忆"></a><br>
  <sub>当前界面的本机离线演示。CLI 与工具实际执行，模型回复和用量由确定性的本地测试服务提供。</sub>
</p>

<a id="features"></a>

## 一个工作台，看清任务的每一步

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>💬 Session 对话</h3>
      流式 Markdown、图片输入、可展开的工具输出。保留对话与历史，运行中修改的模型选择在下一条输入时生效。
    </td>
    <td width="50%" valign="top">
      <h3>🗺️ Command Map</h3>
      用不同图形呈现主控、执行者、任务、报告和记忆。拖动、缩放或最大化窗口，点击节点查看对应 Session。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h3>🎛️ 共享连接，独立选择</h3>
      Chat 与 Command Map 共用 Provider 配置。每个 Session 分别选择文本、视觉模型及模型实际公布的思考档位。
    </td>
    <td valign="top">
      <h3>🔎 请求与响应</h3>
      在 Sent / Response 之间切换，阅读捕获的提示词、模型输出、推理摘要与工具调用。失败和中断保留已观察到的内容。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h3>📚 人格、方法与记忆</h3>
      查看 Agent 指引和 Markdown 记忆。主控管理执行者的人格与工作方法；稳定身份可以在后续任务中继续使用。
    </td>
    <td valign="top">
      <h3>🧾 用量与报告</h3>
      按任务、日期或 Session 查看 token 用量。任务报告保留检查项、审阅结论与附件，方便回看结果和依据。
    </td>
  </tr>
</table>

<a id="quick-start"></a>

## 快速开始

**准备环境：** macOS 或 Linux、Node.js **22.16+**，以及已安装的 Echidna CLI。本仓库不包含 CLI 二进制；CLI 需要支持 `chat --debug --output-format jsonl` 和 `model_request` / `model_response` 展示事件。

### 先体验离线演示

```sh
git clone https://github.com/F0und-icu/echidna-web.git
cd echidna-web
npm ci
npm run build

export ECHIDNA_BIN=/path/to/echidna
npm start -- --demo
```

打开 **[http://127.0.0.1:8765](http://127.0.0.1:8765)**。演示会创建临时写作项目并运行一个示例任务，退出服务后清理演示数据。使用 nvm 时，可在安装依赖前运行 `nvm use`。

### 接入自己的项目

```sh
npm start -- \
  --project /path/to/project \
  --config /path/to/provider.toml
```

使用已初始化的 Echidna 项目和现有 Provider 配置，在侧栏新建或恢复 Session。若 `echidna` 已在 PATH 中，可以省略 `ECHIDNA_BIN`；也可用 `--binary /path/to/echidna` 或 `--port 8766` 指定二进制与端口。

> **本地运行 ≠ 模型离线。** 工作台仅监听本机回环地址；真实任务仍会向你配置的模型服务发送请求。`--demo` 使用本机测试 Provider。

<a id="command-map"></a>

## Command Map：从目标到可审阅的结果

<p align="center">
  <a href="docs/readme/command-map.png"><img src="docs/readme/command-map.png" width="100%" alt="离线双执行者任务地图：主控、Session、任务依赖、报告与记忆"></a><br>
  <sub>地图来自离线示例任务；布局和缩放只改变视图，不改变任务分派。</sub>
</p>

| 步骤 | 工作方式 |
| --- | --- |
| **01 · 提出目标** | 你给出任务与验收标准，选择主 Session 的模型和思考强度。 |
| **02 · 准备执行者** | 主控先设计人格与工作方法，再选择合适的模型、思考强度并派发任务。 |
| **03 · 观察执行** | 调度遵循任务依赖、并发上限和声明的资源约束。点击子 Session 查看交流过程、工具输出、配置和记忆。 |
| **04 · 汇报与验收** | 执行者提交报告后唤醒主控继续处理。主控审阅检查项与产物，再接受结果、继续派发或要求返工。 |

主控和执行者各自拥有独立的 Project 与 CLI 进程。身份与记忆可以复用；**一轮执行结束不等于任务已验收**。报告附件保留提交时的副本，后续修改不会替换旧结果。

用户通过主 Session 交互并管理它的配置。子 Session 的配置、指引和记忆在浏览器中只读，由主控管理。Command Map 的图标子菜单提供独立的对话、Session、Requests、配置、记忆和账单页面。

[查看完整调度、报告与恢复说明 →](docs/guide.md#command-map)

<a id="models"></a>

## 配置一次，在各个 Session 中选用

| 设置 | 生效范围 |
| --- | --- |
| **Providers / Capabilities** | Chat 与 Command Map 共用的连接与能力配置库。 |
| **文本 / 视觉模型、思考强度** | 各 Session 独立选择；运行中的任务保持原选择，变更用于下一条输入。 |
| **Runtime / Context budget / MCP** | 所选 Session 的设置；按页面提示重新打开 Session 后应用。 |
| **Show thinking** | 本地展示偏好，仅控制模型返回的思考内容和摘要是否可见。 |

API-key 与 Codex 订阅连接通过现有 CLI 读取模型目录。思考选项来自所选模型的声明；目录未公布的档位不会被当作支持项。**Provider default** 不发送显式档位，只有模型 ID 的目录保留已有能力配置。

订阅登录成功后，配置页展示可用的账户信息和 **Sign out**。Codex 的 **Catalog client version** 可在配置中修改。新增 Provider 默认创建独立、可编辑的能力映射；初始值需要按服务声明校准。

<details>
<summary><strong>更多配置：视觉路由、MCP、RSI 与 Session 管理</strong></summary>

- **视觉路由**：使用文本模型、独立视觉模型、自动选择或关闭；具体可用项取决于配置的能力。
- **MCP**：支持 Stdio 与 HTTP，使用原生 discovery 检查连接和工具列表。Stdio 测试会启动配置的进程。
- **人格与方法**：外部定义可编辑，内置定义只读；已有 Session 通过 `/agent reload` 显式载入正文修改。
- **RSI**：配置页展示 Agent 源文件中的开关与范围；开关修改需要新 Session，源配置不代表已有 Session 已采用。
- **记忆**：Command Map 中只读；Overview 仅允许在空闲时编辑当前 Session 有效范围内的记忆。
- **Session 管理**：支持归档、恢复和带完整 ID 确认的永久删除。运行任务、依赖及 Research / RSI 历史会限制删除。

[配置手册](docs/guide.md#configuration) · [模型目录](docs/guide.md#models) · [订阅登录](docs/guide.md#subscription)

</details>

<a id="docs"></a>

## 文档与界面导览

| 想了解什么 | 从这里开始 |
| --- | --- |
| 完整操作与设置 | [使用手册](docs/guide.md) |
| Command Map 的设计与验证 | [架构和验收记录](docs/mission-workspace.md) |
| 捕获的提示词、响应及数据存储 | [数据与接口](docs/guide.md#data) |
| 可拖动布局、图片输入与输出展示 | [布局与输入](docs/guide.md#interaction) |
| 按任务与模型检查用量 | [任务账单](docs/task-bill.png) · [每日用量](docs/daily-usage.png) · [账单动效](docs/billing-receipt.gif) |
| 指引、上下文与扩展工具 | [Agent 指引](docs/agent-content.png) · [上下文预算](docs/context-budget.png) · [MCP 配置](docs/mcp-server.png) |

请求、响应和用量以 CLI 实际观察到的内容为准：`prepared_for_send` 表示已准备发送，不证明远端收到。历史缺失内容明确标记不可用；缺少用量或价格时，不补造账单数据。更多存储范围与恢复行为见[数据说明](docs/guide.md#data)。

<a id="development"></a>

## 本地开发

前后端均使用严格模式 TypeScript。Fastify 提供本地 HTTP / SSE，CLI 负责会话、模型请求与工具执行，SQLite 保存本地展示归档和任务协调数据。

```mermaid
flowchart LR
  UI["浏览器 · Chat / Command Map"] <-->|HTTP / SSE| Web["本地 Web 服务"]
  Web <-->|进程 / JSONL| CLI["Echidna CLI · 各 Session"]
  Web <--> Store[("本地展示归档与任务记录")]
  CLI <--> Provider["配置的模型服务"]
  CLI <--> Project["项目文件与工具"]
```

| 目录 | 职责 |
| --- | --- |
| [src/](src/) | 对话、地图、请求、配置、用量与布局交互 |
| [shared/](shared/) | 前后端共享类型 |
| [server/http/](server/http/) / [server/cli/](server/cli/) | 同源接口、事件流与 CLI 进程 |
| [server/mission/](server/mission/) / [server/storage/](server/storage/) | 任务协调、Session 配置与本地归档 |
| [server/demo/](server/demo/) / [tests/](tests/) | 确定性离线 Provider 与回归测试 |

```sh
npm run typecheck
npm test
npm run test:browser -- --binary "$ECHIDNA_BIN"
```

CLI 集成测试需要有效的 `ECHIDNA_BIN`。浏览器验收使用本机 Chromium 或 Chrome，可追加 `--chrome /path/to/chrome`。测试通过临时项目与回环模型服务验证行为。

<p align="center">
  <a href="#quick-start">开始使用</a> · <a href="docs/guide.md">阅读手册</a> · <a href="https://github.com/F0und-icu/echidna-web/issues">反馈问题</a>
</p>
