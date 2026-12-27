# Data coverage and interpretation

TurnSieve 0.1 reads already-exported UTF-8 JSON Lines. Each line is a JSON object with a string `type`. LF, CRLF, blank lines, a UTF-8 BOM and an unterminated final line are supported. Input order determines conversation order. The viewer and CLI use the same TypeScript parser. These are best-effort adapters for evolving formats. A clean import cannot prove that an upstream exporter captured the entire run.

## Supported records

| Source | Read | Deliberately omitted |
| --- | --- | --- |
| Codex CLI | `session_meta`, `turn_context`, `response_item` user and assistant messages, `function_call` and `custom_tool_call` with matching output, `event_msg` token counts, selected lifecycle, error, message and command records | System and developer instructions as distinct roles, reasoning items, analysis channels, compaction summaries, media, web-search lifecycle and most other internal events |
| Claude Code | Top-level `user` and `assistant` records with `message.content` as text or typed blocks. Text, `tool_use`, `tool_result`, `message.usage` and flagged API errors | Meta messages, sidechains, thinking and redacted thinking blocks, media, progress text and other internal metadata |

The parser checks `type`, `channel` and `phase` on the outer record, provider payload or message, and individual content blocks. It skips `analysis`, `reasoning`, `thinking`, `redacted_thinking` and `encrypted_content` markers before building events and the search index. An excluded record also omits any usage attached to that record. For Codex, exact message mirrors with the same role and text and tool records sharing a hidden call ID are suppressed in either order.

Before pairing results, TurnSieve checks for hidden blocks across all copies of each tool result. If a result has private blocks, the inspector can still show public sibling blocks from that structured result. It withholds flattened copies, including command stdout and stderr. A private structured command input also suppresses the mirrored input and output text for that ID. Explicit outcome metadata can still indicate success or failure. For privacy, anonymous records share a suppression rule if a hidden block lacks an ID. They are never paired by position. These rules can hide repeated visible text and cannot reliably identify copies under unrelated IDs.

Plain text and tool arguments can still contain instructions, code or quoted reasoning. A tool result may be a string or a list of recognized text blocks. Other result content is omitted. Tool-only objects in vendor-specific shapes may have no visible text. Model names in the header are the last recognized value, even when the run changes model.

The [Codex protocol](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs) and [response item definitions](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/models.rs) inform the Codex adapter. The [Claude prompt caching guide](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) describes the usage fields. The checked-in [Claude](../fixtures/claude-checkout.jsonl) and [Codex](../fixtures/codex-checkout.jsonl) fixtures are generated from invented inputs and outputs. They are examples of the accepted shapes, without any claim of full protocol compatibility.

### Branches, duplicates and pairing

- Keep one run per file. Mixed providers and multiple explicit main session IDs are rejected. Files lacking identifiers cannot be checked for concatenated runs.
- For Claude, discard `isSidechain: true` records and keep the first occurrence of a UUID. In flat transcripts, all parents are omitted or null. If links are present, start at the last main message and walk `parentUuid` through available records, including progress nodes. Only an explicit null parent ends a reliable walk. Missing, malformed, dangling or cyclic links produce an ancestry warning and block all budgets. Other UUID-bearing messages outside the traversed chain are excluded. If the latest message lacks a usable UUID, retain the flat transcript with a warning. This may omit history after compaction or include disconnected entries in incomplete exports. There is no branch picker.
- A repeated Claude message ID may carry additional blocks. Identical text with the same role and ID is deduplicated. Choose the last non-null usage for each message ID before validating it, so superseded partial measurements produce no warnings. Without a message ID, each assistant line is independent.
- Codex keeps file order and prefers canonical response records over matching message mirrors or command starts with the same call ID. Exact role and text matches suppress message mirrors. An edited mirror can appear separately. Forked rollouts can include inherited totals. There is no attempt to reconstruct missing ancestry.
- Match calls and results within one run using `call_id` or Claude `tool_use.id` and `tool_result.tool_use_id`. Keep the first start and first result for each nonempty ID. A duplicate result may supply missing text or outcome. Conflicting outcomes remain unknown, even if another duplicate follows. Each ID-less start counts separately. Missing IDs are never paired by position. Open calls and unmatched results remain visible. Overlapping calls are allowed.

### Counts and timing

- **Codex.** Validate both `info.total_token_usage` and `info.last_token_usage` when supplied. Prefer the cumulative snapshot. If a snapshot is unusable and the same record carries last usage, fall back to that reading with a warning. Never add the two families together. The final snapshot governs the summary in a cumulative run. A mixture of snapshot and last-only records produces a warning. In a last-only run, sum readings individually. Repeated last-only counters can overcount. A first inherited snapshot may overstate activity in the first chart interval.
- **Codex subsets.** Treat `cached_input_tokens` and optional `cache_write_input_tokens` as separate portions of `input_tokens`. Preserve a reported zero and leave absent writes null. Never add reads or writes to input or total. This adapter conservatively rejects combined reads and writes above the reported input. An exporter with overlapping categories can trigger a warning. `reasoning_output_tokens` is a subset of output and is never added separately.
- **Codex consistency.** Use `total_tokens` when present or sum observed input and output. A valid total-only snapshot, including zero, supports the token budget. When components are missing, the total still has to cover the observed input and output or their respective known subsets. Reject an invalid supplied counter, arithmetic overflow, impossible subset, or a total that disagrees with complete components. Invalid readings produce a partial-usage diagnostic and cannot pass a token budget.
- **Across readings.** Last usage must fit inside the corresponding cumulative usage. It can repeat and need not equal the most recent chart change. The parser checks overlapping evidence together. For example, if at least 80 of 110 tokens are input and at least 60 of those 110 are outside the read cache, at least 30 must be input outside that cache. A later reading with 80 inputs can then contain at most 50 cache reads.
- **Sparse measurements.** The parser carries these lower bounds forward, then works backward to find one allocation across cache reads, cache writes, other input, reasoning output and other output. Each category must be nondecreasing in file order. The check is bounded and conservative. If it cannot verify an allocation, the token budget returns insufficient data (exit 2). The verification never fills in missing report fields. Chart changes use consecutive consistent readings only, starting from zero. Zero changes, inconsistent intervals and components without a consecutive baseline are omitted.
- **Missing token metadata.** A missing or malformed `token_count.info`, a supplied null counter object, or an empty measurement generates a diagnostic. The one exception is a rate-limit update with omitted or null `info` and a finite, nonnegative `used_percent` in `rate_limits.primary` or `rate_limits.secondary`. It contributes no token sample. A rate-limit update alone is insufficient to check tokens.
- **Claude.** Input includes `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens`. Output is `output_tokens`. Missing cache fields leave their breakdown unknown. Counts include the known parts with a partial-usage warning. Missing base input or output leaves the corresponding total unknown. Missing usage on an entire message also flags partial coverage.
- Counters must be nonnegative safe integers. Unavailable aggregate fields are `null` in JSON. A recorded zero is distinct from missing data. A dash in the viewer denotes unavailable data. Exact pricing, cost, inference time, and token attribution to individual tools are outside scope.
- Accept integer Unix milliseconds or ISO dates with seconds and a timezone. Fractional seconds are truncated to milliseconds. Do not guess a timezone for local timestamps. Elapsed time spans the minimum and maximum usable timestamps among supported timed records, including waiting and idle time. A single distinct timestamp gives a zero observed span, insufficient for a duration budget. Missing timestamps and clock reversals produce diagnostics.
- Call durations run from the start record to the result record. Missing or reversed times yield null. The tool-time metric is the union of valid intervals. Insights sums durations per tool, which can overlap. Time spent by a human, queueing or waiting for approval can be part of a span.
- The chart groups usage in 72 equal time bins. Without a positive time range, it uses line positions. With a time range, untimed events remain in the list. Measured cache reads remain visible even if the input total is missing. A bin with missing cache data shows a known positive subtotal as a lower bound or marks the cache count unknown. A measured zero stays zero. The “Other tokens” segment includes unclassified usage when a breakdown is incomplete. Click a position for the nearest event start. Error diamonds cycle through their bin. Dense tool spans can share a mark. Use the event list for exact records.

### Failures, retries and loops

An explicit Claude API error yields a single error event for each retained record, even if the content is empty or split across text blocks. Two records with the same message ID can describe separate failures. Count both errors but reconcile token usage once for the ID. Repeated transcript UUIDs are still deduplicated before this step.

On a result, explicit `is_error`, success and failure flags, and integer exit codes take precedence over file contents. Disagreement between explicit signals or duplicated outcomes produces a conflict diagnostic and an unknown outcome. A Claude tool result without an explicit outcome stays unknown. For older Codex results, the parser also recognizes embedded exit codes, specific exit headers and known patch-result prefixes. These text heuristics can be spoofed. Multiple errors can describe one underlying incident.

A retry matches the same tool name and complete input within the previous ten tool starts after the latest user message. Structured calls require a JSON object. An explicit empty object remains valid for a no-argument tool. Missing names, incomplete command data, JSON nulls, arrays and invalid JSON produce a diagnostic and cannot establish a retry. Object key order matters. Codex custom tools accept nonblank free-form text, which is compared verbatim and kept separate from structured calls.

The last matching result before the new start must indicate failure. For overlapping calls, use the order of the first result records, including block order inside a Claude content array. A later mirror cannot reorder the results. A result appearing before its own start can still supply outcome evidence but cannot establish duration, retry or recovery. That ordering blocks retry budgets. The recovery link follows a successful retry, even when an earlier parallel retry failed. Three matching starts with the preceding two completed give a possible loop signal. Repeated checks may be intentional. A recovery indicates the matching tool succeeded, without establishing that the overall task succeeded.

## Resource limits

| Boundary | Behavior |
| --- | --- |
| 32 MiB per file, 120,000 lines, 50,000 visible events | Reject the file |
| 1 MiB per line excluding the LF or CRLF delimiter, malformed JSON, invalid UTF-8 or invalid envelope | Skip and count malformed records |
| 16,384 UTF-16 units per displayed text field, 8,388,608 combined per file | Mark truncated text. Search sees retained text only. Tool and model labels are limited to 160 units. |
| 8 local files, 64 MiB combined, 60 seconds per worker in the browser | Process sequentially, retain successful siblings, report rejected inputs |
| 100 visible events per page | Search and filter the complete retained list. Insights shows up to 20 tool groups and 50 signals. |

The parser scans bytes line by line but retains decoded records during analysis. It is bounded by input size, with no constant-memory guarantee. Structured JSON can expand considerably in memory. Consider exporting a shorter run for constrained devices. Unknown top-level records generate notes. Some unrecognized nested events and metadata are silently ignored. Unsupported-only and empty files fail.

## CI contract

The CLI reads regular files supplied as positional arguments. Pass paths beginning with a dash using a relative prefix. Numeric limits are nonnegative safe integers, inclusive and specified once per flag. `check` needs at least one limit or `--strict`.

- `summary --json` emits the [safe report](report.v1.schema.json).
- `diff --json` emits version 1 with `before`, `after` and `change` objects using the same keys as report totals. Differences can be negative. Unknown operands produce null.
- `check --json` adds `checks` and `exitCode` to the report. Each check has a fixed metric key, actual value, supplied numeric limit and status of `pass`, `over` or `unknown`. These extended formats are for local automation. Only the plain report is offered for sharing.
- Exit 0 indicates success. Exit 1 indicates at least one exceeded budget. Exit 2 takes priority for insufficient data, invalid input, invalid arguments or strict-mode diagnostics. A JSON-mode invocation error returns `version`, `exitCode` and a fixed error message on stdout. Text-mode invocation errors use stderr.
- Any malformed or unsupported record, broken ancestry or absent measurement blocks budget decisions. Token checks also reject partial, mixed or inconsistent snapshot data. Duration checks reject untimed events, clock reversals and zero observed spans. Error and retry budgets require paired, known, non-conflicting outcomes. Retry checks also reject clipped fields, results before their own starts or unusable tool names or inputs. Orphan results prevent a call-count decision. Strict mode rejects any diagnostic including duplicates and excluded branches.

## Typed API

After building, import directly from the checkout or use the installed ESM package name `turnsieve`.

```js
import { readFileSync } from 'node:fs'
import { parse, diff, serializeReport } from './dist/core/index.js'

const a = parse(readFileSync('fixtures/claude-checkout.jsonl'))
const b = parse(readFileSync('fixtures/codex-checkout.jsonl'))
console.log(diff(a, b).change.calls)
process.stdout.write(serializeReport(a))
```

The internal `Run` contains private content. Use `serializeReport` for sharing. `parse` accepts a string or Uint8Array and throws `InputError` for rejected input. Event indices are zero-based in code and one-based in the UI. Source line numbers start at one.
