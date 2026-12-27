# TurnSieve

**在本地回看 AI 编程过程。** 把已导出的 Codex CLI 或 Claude Code 会话记录拖进浏览器，找到耗时的命令、重复操作和失败的调用。沿着重试记录查看哪次操作恢复了正常，也可以对比两次运行，或在 CI 中检查 token 预算。

[打开演示](https://cobalt-otter.github.io/turnsieve/) · [看分段演示](https://cobalt-otter.github.io/turnsieve/tour/zh.html) · [下载离线版](https://github.com/cobalt-otter/turnsieve/releases/latest/download/turnsieve-0.1.0.html) · [English](README.md) · [数据覆盖范围](docs/coverage.md) · [安全报告](docs/privacy.md) · [参与贡献](CONTRIBUTING.md)

[![TurnSieve 时间线、失败命令和重试入口](assets/explorer.png)](https://cobalt-otter.github.io/turnsieve/)

下载单文件 HTML，用浏览器打开即可离线分析。无需安装命令行工具。处理私密记录前，先用合成样本核对功能，确认下载来源和文件校验值。自行构建时，在安装依赖后运行 `npm run build:offline`，文件会写到 `portable/` 目录。

## 体验演示

打开后可以看到两份**合成**的结账并发问题修复记录。点击时间线上的第一颗红色菱形，依次选择 **Retried here** 和 **Recovered on retry**。检查器会显示原始输入、返回结果和对应行号。点击 **Compare** 可以并排比较两种实现。

- 用 **Tokens / Tools** 切换 token 变化和工具调用时间段。统计工具总耗时时，重叠的部分只计算一次。
- 按 `/` 搜索消息、参数和返回结果。按 `Enter` 跳到下一条匹配记录，用 `J` 和 `K` 切换事件。可以筛选错误、重试、疑似循环或不完整的调用。
- 打开 **Insights**，查看缓存读写、最大的单次 token 记录、各工具耗时，以及指向相关事件的链接。
- 使用 **Import runs** 打开已导出的 UTF-8 JSONL 文件。可以把多个文件拖到页面任意位置，再点击标题切换记录。每个文件应只包含一次运行。
- **Safe report** 会逐字展示复制和下载所用的 JSON。分享前请先核对数值。

## 从源码运行

需要 Node.js 22.13 或更新版本和 npm。首次安装依赖时需要访问 npm 仓库。编译后的命令行工具没有第三方运行时依赖。

```sh
git clone https://github.com/cobalt-otter/turnsieve.git
cd turnsieve
npm ci --ignore-scripts
npm run build
npm run preview
```

打开[本地页面](http://127.0.0.1:4173/turnsieve/)或 Vite 输出的地址。静态站点位于 `site/`，部署路径前缀为 `/turnsieve/`。开发时可用 `npm run dev` 加载合成数据。处理敏感数据时，请在可信设备上使用已审查的生产构建。

## 使用命令行

可[下载已编译的命令行包](https://github.com/cobalt-otter/turnsieve/releases/latest/download/turnsieve-0.1.0.tgz)，在空目录运行 `npm install --offline --ignore-scripts ./turnsieve-0.1.0.tgz`，再运行 `npx --offline turnsieve --help`。以下命令适用于从源码构建的项目。

```sh
node dist/cli.js summary fixtures/claude-checkout.jsonl
node dist/cli.js diff fixtures/claude-checkout.jsonl fixtures/codex-checkout.jsonl --json
node dist/cli.js check fixtures/claude-checkout.jsonl --max-tokens 300000 --max-errors 3 --max-retries 3
node dist/cli.js summary fixtures/codex-checkout.jsonl --json > safe-report.json
```

示例中，第二次运行少调用了 11 次工具，少出现 2 次错误，记录到的 token 少了 63,045 个。这两份记录都是虚构的，不能用来评估模型表现。

如需从源码安装命令行工具，先运行 `npm pack`，再在当前用户有写入权限的 npm 前缀下运行 `npm install --global ./turnsieve-0.1.0.tgz`。用 `turnsieve --help` 查看完整语法。包中也提供了[带类型声明的 ESM 接口](docs/coverage.md#typed-api)。

| 命令 | 结果 |
| --- | --- |
| `summary FILE` | 输出汇总计数和时长。加上 `--json` 后与网页导出的报告完全一致。 |
| `diff BEFORE AFTER` | 输出两份汇总及后者减前者的差值。无法计算的差值保留为 null。 |
| `check FILE` | 通过 `--max-tokens`、`--max-duration-ms`、`--max-calls`、`--max-errors` 和 `--max-retries` 设置上限。等于上限时通过。 |

所有命令都支持 `--json` 和 `--strict`。严格模式下，出现任何诊断提示都会导致检查失败。退出码 **0** 表示成功，**1** 表示超出预算，**2** 表示参数或输入无效、严格模式出现提示，或数据不足。缺失的指标不会自动通过检查。详见[机器可读输出与可靠性规则](docs/coverage.md#ci-contract)。

## 隐私与限制

TurnSieve 只读取你选择的文件。生产版在本地工作线程中解析文件，记录保存在当前标签页的内存中。无需账号，没有遥测、外部运行时资源或上传接口。刷新页面或清除本地记录即可丢弃数据。托管方可以看到普通网页请求。检查器会显示可能包含敏感信息的提示词、命令和输出，请避免分享此类截图。

[第一版导出格式](docs/report.v1.schema.json)只允许固定字段下的汇总数字和空值。路径、姓名、标识符、绝对时间、模型名和会话文本均不导出。精确的统计值仍可能暴露特定运行的身份。TurnSieve 不执行日志中的命令，跳过结构化的隐藏推理内容，无法识别可见文本中的所有秘密，也不会估算价格或猜测缺失的 token 数。

每个文件最多 32 MiB、120,000 行和 50,000 个可见事件。浏览器最多同时载入八份本地记录，总计 64 MiB。无效行和超长行会被跳过并显示提示。检查器会截断过长文本。Claude 在可行时沿最新主分支解析，Codex 优先使用累计快照。对比结果前请查看[格式、假设与限制](docs/coverage.md)。

## 验证与贡献

```sh
npm test
npx playwright install chromium
npm run test:e2e
npm run test:offline
```

[审查清单](CONTRIBUTING.md)介绍合成样本生成、无障碍检查、软件包检查与手动部署 Pages 的流程。反馈问题时只提交最小合成样本。

MIT © 2026 cobalt-otter · [第三方声明](public/NOTICES.txt)
