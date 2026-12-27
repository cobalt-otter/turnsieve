# Sharing boundary

The browser has one report mode. A new object is built from an explicit list of measurement names. Each value must be a nonnegative safe integer or null. The only other field is the constant schema version. No transcript object, user-controlled key or arbitrary string is spread into the report. The [schema](report.v1.schema.json) forbids extra properties at both levels.

The report includes elapsed and union tool time, token totals and cache subsets, counts of calls, outcomes, errors, retry and loop signals, messages, skipped records and diagnostics. It excludes source provider, paths, file names, tool names, model names, absolute timestamps, IDs, usernames, prompts, commands, outputs, snippets and raw diagnostics. Inspect the preview. Copy and download both use the same JSON string, including the final newline. The download name is always `turnsieve-report.json`. No sharing service is called.

Exact numbers can identify unusual runs. An attacker controlling an input could encode information in numbers. This is a constrained report format, with no differential privacy or anonymity guarantee. Check whether sharing aggregate activity is appropriate in your environment. Use only the plain summary report for external sharing.

## Processing boundary

- No history scanning, credential discovery, shell execution, transcript HTML, Markdown rendering, URL fetching, analytics or application storage. The browser file reader transfers an ArrayBuffer to a bundled worker. Production CSP disables network connections. Page assets, including fonts, are bundled with the site.
- The hosting service can observe normal site requests. A site operator can change the served code. Use a locally reviewed production build for sensitive records. Development mode uses Vite’s live-reload connection.
- Treat the inspector, search field, browser memory and the full parsed run as sensitive. Untrusted strings can be misleading, including bidirectional or invisible characters. Never paste commands from a transcript into a shell without independent review.
- Reloading or clearing local runs releases application references. This cannot guarantee immediate erasure from memory, OS caches or crash dumps. Browser extensions, screen capture, clipboard history, downloads and system backups are outside the application’s control.
- The CLI reports aggregate metrics and fixed error messages. Your shell and CI runner may log paths and options separately. Do not place secrets in arguments or publish raw exports as CI artifacts.

## Regression checks

The tests use synthetic canaries in file names, paths, IDs, names, arguments, outputs and extra fields. They compare the exact schema fixture and serialized bytes, exercise every CLI mode, and compare the browser preview, clipboard and downloaded file byte for byte. Both the hosted build and disconnected single-file build are tested against analysis-marked content from both providers. The checks inspect the rendered text and search results, including when an unmarked command mirror precedes or follows a private result block. The Chromium test also checks for attempted network requests after loading, browser storage, CSP violations and injected DOM elements.
