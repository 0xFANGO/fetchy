# Fetchy

Browser extension plus local download core (YouTube, Bilibili, Xiaohongshu, Douyin). Pure ESM (`.mjs`), Node 22+, `node:test`. Setup, commands, commit/changelog format, and release steps live in `package.json` and [CONTRIBUTING.md](CONTRIBUTING.md).

## Security & runtime invariants

- Never commit downloaded media, cookies, tokens, or signed media URLs; place logs and validation output in git-ignored `.local/`.
- `src/page-extract.mjs` is serialized and injected into video pages (`scripts/page-extract-inject.mjs`): keep it self-contained with no closures over module scope (imports are blocked by `test/architecture-boundaries.test.mjs`).
- `src/browser.mjs` never opens pages; it accepts caller-supplied `options.pageMedia` and re-validates identity and CDN hosts before downloading.
- `native/` keeps raw inputs and signed `pageMedia` URLs in memory only; persisted state stores sanitized task results only.
- External subprocesses (`src/process.mjs`) must always pass argument arrays (never shell strings) and bound both runtime and captured output.
- Public errors must be `EngineError` with a stable `code`; never surface raw tool output, which may contain signed URLs.

## Git & release

- Fresh branch from `main` per focused PR; squash merge only. Never rewrite published tags or `main` history unless explicitly asked.
- Tag the merged `main` commit only after the release PR is squash-merged, then publish the GitHub Release.
