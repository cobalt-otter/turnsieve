# Contributing to TurnSieve

Use Node.js 22.13 or later. Install with `npm ci --ignore-scripts` and start `npm run dev`. Use synthetic data only. Keep a real transcript outside the repository, issue tracker, discussions, test logs, screenshots and build artifacts. To demonstrate a bug, hand-write a few minimal records and keep their structure while inventing every value.

## Changes

- Keep accounting, pairing and reporting in `src/core/`. Both interfaces must agree. Include an edge-case test for each parser change.
- Update `fixtures/generate.mjs` for demo changes. Regenerate with `npm run fixtures` and review both JSONL files. Never copy private session records into the generator.
- Keep new telemetry or third-party runtime requests out of the viewer. Treat every displayed string as untrusted. Do not add an export path that accepts raw objects. Review the allowlist, machine-readable schema and exact-output fixtures together.
- Keep the English and Simplified Chinese READMEs aligned. Document interpretation changes and known gaps in [data coverage](docs/coverage.md).

## Review every release

1. Review the complete diff, dependency lock, pinned workflow revisions and generated assets. Review the parser and report boundary independently, including missing data, hidden content and adversarial fields. Resolve findings and repeat relevant checks on the final revision.
2. Run the verification sequence below on a clean checkout. Verify a successful and an exceeded budget. Inspect the tarball contents for unexpected files, secrets or fixtures. Check the installed CLI and exact report bytes.
3. Try the production demo and synthetic imports on desktop and a narrow phone viewport. Exercise keyboard navigation, drag and drop, pairing, compare, warnings and copy/download. Verify no external resources or application storage are used. Automated accessibility checks supplement keyboard and visual review.
4. Record the reviewed revision, checks and remaining limitations. Keep release and publication decisions separate from development. The verification workflow runs on main and pull requests with read-only repository access. It does not publish on push.
5. Rebuild the reviewed commit with `npm ci --ignore-scripts && npm run build`. The complete `site/` directory is served at `/turnsieve/` from the root of the `gh-pages` branch. Include the notices and a `.nojekyll` file. CI is read-only and does not publish.

```sh
npm ci --ignore-scripts
npm run fixtures
git diff --exit-code -- fixtures
npm run build
npm test
npx playwright install chromium
npx playwright test
npm audit
npm pack --dry-run
```

For a suspected privacy vulnerability, avoid posting real examples publicly. Use the repository’s private security reporting channel when available. Describe the affected version and include only a minimal synthetic reproduction.

## Check the offline edition

Run `npm run test:offline` after installing Chromium with Playwright. The command builds the single HTML, copies it to a new directory and opens it with networking disabled. The test exercises an actual download and rejects extra requests or browser errors. For release, keep this standalone file separate from the web deployment. Check the file in more than one browser and review its embedded license notices.
