<p align="center">
  <img src="docs/readme/banner.gif" width="100%" alt="Echidna Web：本地 Agent 工作台。主控、Session、任务与报告之间的数据流示意。">
</p>

<p align="center">
  <strong>本地的 Agent 对话与任务指挥台。</strong>
</p>

<p align="center">
  <a href="#start">开始使用</a>　/　
  <a href="#workspace">工作区</a>　/　
  <a href="#command-map">任务地图</a>　/　
  <a href="#architecture">架构</a>　/　
  <a href="docs/guide.md">使用手册</a>
</p>

<picture>
  <source media="(max-width: 680px)" srcset="docs/readme/capabilities-mobile.svg">
  <img src="docs/readme/capabilities.svg" width="100%" alt="六项能力：Session 对话、Command Map、请求与响应、共享模型配置、人格与记忆、用量与验收。">
</picture>

<p align="right"><sub><a href="docs/readme/banner-still.png">封面静态图</a> · 图中动效为流程示意</sub></p>

<a id="start"></a>

## 开始使用

**macOS / Linux · curl · Bash · Git · Rust/rustup · C 编译工具 · Node.js 22.16+ · npm**

```sh
curl -fsSL https://raw.githubusercontent.com/F0und-icu/echidna-web/main/scripts/install.sh -o install-echidna.sh && bash install-echidna.sh
```

自动下载公开的 Harness 和 Web、锁定依赖构建，再安装成一组，无需 GitHub 登录。首次安装需要编译时间；[安装目录、更新与固定版本 →](docs/guide.md#installation)

安装完成后，启动离线演示：

```sh
"$HOME/.local/bin/echidna-web" --demo
```

打开 **[localhost:8765](http://127.0.0.1:8765)**。`--demo` 使用本机测试 Provider；真实任务使用你配置的模型服务。[环境要求与接入说明 →](docs/guide.md#startup)

<details>
<summary>接入已有项目</summary>

```sh
"$HOME/.local/bin/echidna-web" --project /path/to/project --config /path/to/provider.toml
```

安装器已绑定配套 CLI，无需手工设置路径。`--port` 可修改端口。

</details>

<details>
<summary>从当前源码开发</summary>

```sh
git clone https://github.com/F0und-icu/echidna-web.git
cd echidna-web
npm ci && npm run build
export ECHIDNA_BIN=/path/to/echidna
npm start -- --demo
```

开发模式可用 `--binary` 指定已有 CLI；安装器不会修改开发目录或重启正在运行的工作台。

</details>

<a id="workspace"></a>

## 01 / 对话与观察

<a href="docs/readme/workspace.png"><img src="docs/readme/workspace.png" width="100%" alt="工作区实景：对话、模型与思考强度、工具输出、请求响应和 Markdown 记忆。"></a>

<p align="right"><sub>本机离线演示 · <a href="docs/guide.md#workspace">操作说明 ↗</a> · <a href="docs/guide.md#models">模型选择 ↗</a></sub></p>

<a id="command-map"></a>

## 02 / 把任务展开成地图

<a href="docs/readme/command-map.png"><img src="docs/readme/command-map.png" width="100%" alt="离线双执行者任务地图：主控与子 Session、任务依赖、已验收报告和记忆。"></a>

<p align="center"><strong>主控规划任务图 → 子 Session 领取 → 汇报验收 → 解锁后续任务</strong></p>
<p align="right"><sub>离线示例的完成态 · <a href="docs/task-graph.md">共享任务图 ↗</a> · <a href="docs/guide.md#command-map">调度与恢复 ↗</a> · <a href="docs/mission-workspace.md">设计记录 ↗</a></sub></p>

<a id="architecture"></a>

## 03 / 界面之下

<picture>
  <source media="(max-width: 680px)" srcset="docs/readme/architecture-mobile.gif">
  <img src="docs/readme/architecture.gif" width="100%" alt="架构示意：浏览器通过 HTTP/SSE 连接本地 Web 服务；Web 通过进程和 JSONL 连接 Echidna CLI，并维护 SQLite 归档；模型请求和工具执行由 CLI 负责。">
</picture>

<p align="right"><sub>架构示意 · 静态图：<a href="docs/readme/architecture-still.png">宽屏</a> / <a href="docs/readme/architecture-mobile-still.png">手机</a> · <a href="docs/guide.md#architecture">源码导览 ↗</a></sub></p>

<p align="center">
  <a href="docs/guide.md">使用手册</a>　/　
  <a href="docs/guide.md#configuration">模型与配置</a>　/　
  <a href="docs/guide.md#data">数据与存储</a>　/　
  <a href="docs/guide.md#development">开发与验证</a>　/　
  <a href="https://github.com/F0und-icu/echidna-web/issues">反馈问题</a>
</p>
