# README 截图与图解

[返回首页](../../README.md) · [使用手册](../guide.md) · [CLI 截图与换算脚本](https://github.com/F0und-icu/echidna-agent/blob/main/assets/readme-visuals.md)

## 截图里实际运行了什么

所有截图都来自临时项目，使用 Chromium 直接截取当前界面。模型回复由本机脚本提供。截图展示了本地运行时和界面的行为，无法据此推断在线模型表现、用量或速度。

| 场景 | 截图 | 数据来源 |
| --- | --- | --- |
| Field notes | [工作区](workspace.png) | 工作台内置的 `--demo`。原生 CLI 读取笔记，页面显示对话、请求与项目记忆。 |
| SDK upgrade | [任务图](command-map.png) · [任务详情](session-detail.png) | 本地脚本通过协调接口发布并审核五项任务。一个执行者先后使用四条原生会话，调用工具认领任务、运行示例函数并提交报告。 |
| SDK upgrade | [知识图](knowledge-graph.png) · [全部路线](reasoning-map.png) · [移动版验收路径](verified-mobile.png) | 同一 Mission 重启本机服务后重新读取的记录。首页宽屏展示五项任务，窄屏切到四步验收路径。`Disconnected` 表示没有连接当前对话，历史图仍可查看。 |
| SDK upgrade | [双终端](agent-terminals.png) · [移动分屏](agent-terminals-mobile.png) | 单独的 Chat。Unix 脚本请求配套终端，两个 Python 解释器在多个回合中保留各自的变量。页面按会话展示原生终端输出。 |

## 怎样读这个例子

样例把时间统一换算到毫秒。旧函数返回 `输入 × 1000`，新函数直接返回输入。脚本调用实际的本地函数，比较换算结果，没有计时等待或访问外部 SDK。

1. 导入后仍是 `5`，因此排除解析错误。主控用独立路线重新检查单位。
2. 旧函数输入 `5`，得到 `5000`。新函数在另一个会话中读原件，输入 `5` 得到 `5`。
3. 比较两份结果，保留“两版都按秒解释”这一假设及反驳它的证据。
4. 将新函数的输入设为 `5000`。最终报告引用换算检查，验收路径沿报告依赖回到第 02 步。第 01 步只解释转向的原因。

拍摄时核对了五份原件的摘要、服务重启前后的记录，以及最终路径引用的四项任务。演示脚本控制派工顺序和报告内容。日常启动 `--demo` 会进入 Field notes，内置的双执行者任务与上述 SDK 样例分开。

## 本机重新采集

在 Web 仓库根目录使用配套 CLI、Node.js 22.16+ 和 Chromium。完整浏览器检查还需要 Python 3 和 Unix 终端支持。截图写到新建的临时目录。

```sh
npm ci
export ECHIDNA_BIN=/path/to/echidna
export CHROME=/path/to/chrome
SHOTS=$(mktemp -d)
npm run test:browser -- --binary "$ECHIDNA_BIN" --chrome "$CHROME" --screenshots "$SHOTS"
```

这条命令会生成 `desktop.png` 以及内置的任务图、知识图、命令回执和终端样例。SDK 截图来自独立的本地场景，标准测试不会生成完全相同的记录。相关检查见 [工作区](../../tests/browser/run.ts)、[任务图](../../tests/browser/mission-graph.ts)、[知识图](../../tests/browser/knowledge.ts) 和 [终端](../../tests/browser/terminal.ts)。

## 原创图解

[桌面架构图](architecture-still.png) 和 [移动架构图](architecture-mobile-still.png) 展示 Web、原生会话、模型与工具的职责。动画只说明数据流向。首页根据屏幕宽度与减少动态效果偏好选择图片。旧版 [封面](banner-still.png) 和 [功能图](capabilities.svg) 仍随源码保留。

安装 Chromium 和 ffmpeg 后，从仓库根目录运行以下命令可重新导出 SVG 的首帧和八秒循环动画。

```sh
node docs/readme/render.mjs --chrome /path/to/chrome
```

追加 `banner`、`banner-mobile`、`architecture` 或 `architecture-mobile` 可单独重建相应图解。日常运行 Web 无需安装 ffmpeg。
