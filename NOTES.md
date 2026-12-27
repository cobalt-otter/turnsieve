**Follow a failed command to its retry, compare two runs and check token budgets in CI.**

[Try the synthetic runs](https://cobalt-otter.github.io/turnsieve/) · [简体中文](https://github.com/cobalt-otter/turnsieve/blob/v0.1.0/README.zh-CN.md)

1. Download `turnsieve-0.1.0.html` and open it offline in a desktop browser.
2. Import a Codex CLI or Claude Code JSONL export. Inspect the timeline or compare two recordings.
3. Preview the aggregate-only report before sharing. It excludes transcript strings. Exact numbers can still identify distinctive runs.

For the Node.js CLI, download the attached package and run these commands from an empty directory.

```sh
npm install --offline --ignore-scripts ./turnsieve-0.1.0.tgz
npx --offline turnsieve --help
```

The site ZIP contains the static web build for the `/turnsieve/` path. Verify downloads with `SHA256SUMS.txt`. Use synthetic data when reporting problems. Read the coverage notes before interpreting incomplete or branched logs.
