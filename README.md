# Lexer tokenization with PingRoom

Turn a command source export into a lossless token stream after its language owner chooses the documented keyword case rule through PingRoom. Code recognizes a fixed language subset, preserves source spans and trivia, and reports the first lexical error with the unprocessed suffix.

Use this between a source exporter and a parser or diagnostic viewer. It never parses, evaluates or executes the source.

## Try it offline

Choose **Use this template**, clone your copy and use Node.js 22 or newer:

```sh
npm ci
npm test
npm run demo
```

The demo covers case-sensitive, ASCII-insensitive and Unknown choices. Tests and demos use the published `@pingroom/sdk` **0.9.0** with local mock transports. After installation they require no credentials or network and send no live pings. The dependency is pinned in the lockfile; `.npmrc` requests a 14-day release age where supported by npm.

## Prepare the source

```sh
cp examples/source.json source.json
cp config.example.json config.json
npm run preview
```

`source.json` has exactly these fields:

| Field | Contract |
| --- | --- |
| `sourceId` | 1–40 characters: lowercase letter first, then lowercase letters, digits, `_` or `-`. |
| `title`, `context`, `reference` | Nonempty trimmed single lines, at most 40, 80 and 80 UTF-16 units. Reference the language guide that establishes keyword case. |
| `source` | Exact source text, including whitespace; empty is allowed. At most 8,192 UTF-16 units, with no unpaired surrogates. |

Metadata rejects control and formatting characters. Extra or missing fields fail validation. The encoded input and CLI input file must fit 64 KiB; the Question must fit 500 UTF-16 units. Preview the request and shorten metadata if needed. Source is never trimmed or normalized.

## Fixed token rules

The scanner uses [longest-match tokenization](https://westes.github.io/flex/manual/Matching.html) for this subset. It accepts no caller-supplied regular expressions or executable grammar.

| Token | Rule |
| --- | --- |
| Identifier | `[A-Za-z_][A-Za-z0-9_]*`. Consume the entire identifier before checking keywords: `ifx` stays an identifier. |
| Keyword | `let set if else true false null and or not`. Case-sensitive mode recognizes only these lowercase spellings. ASCII-insensitive mode also recognizes their case variants. Both retain the exact original lexeme. |
| Integer | One or more ASCII digits. Leading zeros and arbitrarily large values within the source bound stay as text; there is no numeric conversion. |
| String | Double-quoted printable ASCII. A backslash may be followed only by double quote, backslash, `n`, `r` or `t`. Quotes and escapes are retained, not decoded. Raw line breaks, tabs, other controls and non-ASCII inside strings are errors. |
| Operator | `== != <= >= && \|\| -> = ! < > + - * / % ( ) { } [ ] , ; : .`. Two-character operators win over their one-character prefixes. |
| Whitespace | A contiguous run of space, tab, CR or LF. Other whitespace is unsupported. |
| Comment | `//` through the next CR, LF or end of source. Printable ASCII and tab are allowed; the newline belongs to the next whitespace token. Comments take precedence over `/`. |

Whitespace and comments remain in the output. Unicode outside this ASCII subset produces a lexical diagnostic; malformed Unicode fails input validation before a Question is sent.

Lexical success does not establish valid syntax. `1.2` produces integer, dot, integer tokens; it is not a supported fractional literal. `/*x*/` produces operators and an identifier; it is not a block comment. This starter supplies no parser or language semantics.

## Connect and choose keyword case

Install [PingRoom](https://pingroom.io/i), then:

```sh
npm run connect
npm run inspect
```

Approve pairing and grant a standard private room containing the language owner, with room-list and Question create/read permissions. Verify the person in the app and enter their exact member UUID and a label in `config.json`. Names alone do not establish identity.

For an existing granted connection, copy `.env.example` to `.env` and set **both** `PINGROOM_TOKEN` and `PINGROOM_ROOM`. Blank or partial pairs are rejected; credential sources cannot be mixed.

```sh
npm run preview
npm start
# After the owner answers:
npm start
npm run report
npm run export
```

Each invocation creates at most one direct, 15-minute Question or reads the original Question once. The owner consults the referenced language guide and selects **Case sensitive**, **ASCII-insensitive** or **Unknown**. Missing, Unknown, expired, cancelled, invalid or misattributed answers withhold analysis and export. There is no background polling or replacement Question.

PingRoom receives source ID, title/context/reference, owner UUID and input/source/policy hashes. Command text stays local. Keep private source text out of the metadata; hashes do not make guessable data confidential. Preview and local reports contain the full source.

## Read the tokens and diagnostics

`status`, `report` and `export` use local state and need no credentials. `report` writes `.lexer/report.json`, including incomplete answer evidence. After a verified mode choice, `export` writes private `.lexer/tokens.json` with source, hashes, attributed choice and `analysis`.

Each token has `kind`, exact `lexeme`, zero-based half-open `start`/`end` offsets, and one-based `line`, `column`, `endLine`, `endColumn`. Offsets count UTF-16 units. CRLF is one newline; CR and LF also start new lines. A tab advances one column, not a display tab stop.

`analysis.status` is `complete` only if every source unit was consumed. Otherwise it is `lexical_error`; `error` gives the code, failed token's `tokenStart`, offending `offset`, line/column and explanation. An unterminated string points at end of source; a trailing escape points at its backslash. Tokens cover only the successful prefix. `remainder.start` and `remainder.text` retain the entire failed token and everything after it. Concatenating token lexemes and the remainder always reconstructs the original text.

At most 2,048 tokens are emitted, including trivia. A longer stream returns `token_limit` with its suffix intact. `counts` lists token counts by kind. Empty source completes with no tokens.

Top-level `status: "complete"` means the human selected a mode; **inspect `analysis.status` before consuming a complete token stream**. Lexical errors are exportable diagnostics and still return exit code 0. No command executes as a result of either status.

## Adapt and resume

`tokenizeSource(input, 'sensitive')` or `tokenizeSource(input, 'ascii-insensitive')` in `src/model.js` provides the pure scanner. `tokenizationPlan(input, choice)` adds missing/Unknown states. Pure calls bypass the human workflow; CLI export requires the owner's verified answer. Feed the scanner’s output to your diagnostic viewer or parser. Deployment, parsing and execution are not implemented.

Keep `source.json`, configuration, credentials, `.lexer/` and `.pingroom/` private on persistent storage; Git ignores them. Writes are atomic under a local lock, with a 1 MiB output limit. Changed input, owner, room or credentials cannot reuse a session. A refused export preserves older output; consume it only after successful export for the expected source and policy hashes.

A lost creation response leaves `create_unknown` without automatic resend:

```sh
npm run status
npm run find-id
npm run recover -- EXACT-QUESTION-UUID
```

Recover only the original Question. An empty bounded search does not prove creation failed. Resolve or revoke uncertain/expired pairing in Connected Agents before archiving its pending record. Remove a stale `.lock` only after confirming its process stopped. Run commands serially and retain the original source while resolving uncertainty.

Exit codes: `0` complete selection/local result; `1` invalid setup/evidence or refused export; `2` incomplete/Unknown/failed answer; `3` ready/pending/interrupted; `4` uncertain creation. Local status/report return 0 even for incomplete states; inspect their JSON.

Tests cover token and source limits, an independent longest-match oracle, lossless spans, lexical errors, recovery, provenance, pairing and real CLI subprocesses. GitHub Actions checks Node.js 22 and 24. Live phone delivery is not tested. MIT licensed.
