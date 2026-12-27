# TurnSieve

**Find the failed tool call, its retry and the tokens spent along the way.** Drop exported Codex CLI rollouts or Claude Code transcripts into the browser to find long commands, repeated work and failed calls. Follow a retry to the result that fixed it. Compare two runs or check a token budget in CI.

[Open the demo](https://cobalt-otter.github.io/turnsieve/) · [Watch the quick tour](https://cobalt-otter.github.io/turnsieve/tour/) · [Download offline HTML](https://github.com/cobalt-otter/turnsieve/releases/latest/download/turnsieve-0.1.0.html) · [简体中文](README.zh-CN.md) · [Data coverage](docs/coverage.md) · [Safe report](docs/privacy.md) · [Contributing](CONTRIBUTING.md)

[![The token timeline with a failed command and a direct link to its retry](assets/explorer.png)](https://cobalt-otter.github.io/turnsieve/)

Open the standalone HTML in a browser for offline analysis. No CLI installation is needed. Verify the release and checksum before opening sensitive transcripts. To make your own copy, run `npm run build:offline` after installing dependencies and open the HTML in `portable/`.

## Try a recording

The viewer opens on two **synthetic** versions of a checkout bug fix. Select the first red diamond on the timeline, follow **Retried here**, then **Recovered on retry**. The inspector shows the original input, result and source lines. **Compare** puts the second implementation beside the first.

- Switch **Tokens / Tools** to see token changes or call spans. The duration metric counts overlapping tool time once.
- Search messages, arguments and results with `/`. Press `Enter` for the next match or `J` and `K` to move between events. Filter to errors, retries, possible loops or incomplete calls.
- Open **Insights** for cache reads and writes, the largest token measurement, time by tool and links to the supporting records.
- **Import runs** opens already-exported UTF-8 JSONL files. Drop multiple files anywhere, then switch recordings using the title. Each file should contain one run.
- **Safe report** previews exactly what Copy JSON and Download JSON produce. Review the numbers before sharing.

## Run from source

Use Node.js 22.13+ and npm. The initial dependency install needs registry access. The compiled CLI has no third-party runtime dependencies.

```sh
git clone https://github.com/cobalt-otter/turnsieve.git
cd turnsieve
npm ci --ignore-scripts
npm run build
npm run preview
```

Open [the local viewer](http://127.0.0.1:4173/turnsieve/) or the address printed by Vite. The static build is in `site/` and expects the URL prefix `/turnsieve/`. For development, use `npm run dev` with synthetic files. For sensitive data, use a reviewed production build on a trusted machine.

## Use the CLI

For a ready-to-use CLI, [download the package](https://github.com/cobalt-otter/turnsieve/releases/latest/download/turnsieve-0.1.0.tgz). In an empty folder run `npm install --offline --ignore-scripts ./turnsieve-0.1.0.tgz`, then `npx --offline turnsieve --help`. The examples below use a source checkout.

```sh
node dist/cli.js summary fixtures/claude-checkout.jsonl
node dist/cli.js diff fixtures/claude-checkout.jsonl fixtures/codex-checkout.jsonl --json
node dist/cli.js check fixtures/claude-checkout.jsonl --max-tokens 300000 --max-errors 3 --max-retries 3
node dist/cli.js summary fixtures/codex-checkout.jsonl --json > safe-report.json
```

The example comparison reports 11 fewer tool calls, 2 fewer errors and 63,045 fewer observed tokens. Both runs are invented. These figures say nothing about relative model performance.

To install the CLI from this checkout, run `npm pack` then `npm install --global ./turnsieve-0.1.0.tgz` with a user-owned npm prefix. Use `turnsieve --help` for the complete syntax. The package also exposes [typed ESM functions](docs/coverage.md#typed-api).

| Command | Result |
| --- | --- |
| `summary FILE` | Aggregate counts and durations. With `--json`, the same report as the viewer. |
| `diff BEFORE AFTER` | Two summaries and change calculated as after minus before. Unknown deltas stay null. |
| `check FILE` | Inclusive upper bounds with `--max-tokens`, `--max-duration-ms`, `--max-calls`, `--max-errors` and `--max-retries`. |

All commands support `--json` and `--strict`. Strict mode rejects any diagnostic. Exit **0** means success, **1** means a budget was exceeded, **2** means invalid arguments, invalid input, a strict-mode warning or insufficient data. Missing measurements never pass a requested check. See [machine output and reliability rules](docs/coverage.md#ci-contract).

## Privacy and limits

TurnSieve reads only the files you choose. The production app processes them in a local worker and keeps recordings in tab memory. No account, telemetry, external runtime resources or upload endpoint. Reload or clear local runs to discard them. The hosting provider can see ordinary page requests. The inspector can display sensitive prompts, commands and outputs. Keep screenshots private.

The [v1 export schema](docs/report.v1.schema.json) permits only fixed aggregate numbers and nulls. It excludes paths, names, IDs, absolute timestamps, model names and transcript text. Exact counts may still be identifying. TurnSieve never executes transcript commands and skips structured hidden reasoning. It cannot detect secrets embedded in visible text. It does not estimate prices or infer missing token counts.

Each file is limited to 32 MiB, 120,000 lines and 50,000 visible events. The viewer accepts up to eight local recordings and 64 MiB total. Invalid or oversized lines are skipped with diagnostics. Text is capped for inspection. Claude uses the latest linked main branch when possible. Codex cumulative snapshots take precedence over per-event counts. Check [formats, assumptions and limitations](docs/coverage.md) before relying on comparisons.

## Verify and contribute

```sh
npm test
npx playwright install chromium
npm run test:e2e
npm run test:offline
```

See the [review checklist](CONTRIBUTING.md) for fixture generation, accessibility checks, package inspection and manual Pages deployment. Please report bugs with minimal synthetic logs only.

MIT © 2026 cobalt-otter · [Third-party notices](public/NOTICES.txt)
