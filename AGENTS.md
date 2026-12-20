# Fetchy

CLI, Chromium MV3 extension, macOS desktop app, and Node API for saving videos and posts locally. The platform registry lives in `src/sites/index.mjs`. Pure ESM (`.mjs`), Node 26 LTS (`>=22.13.0` compatible), `node:test`. Setup, commands, commit/changelog format, and release steps live in `package.json` and [CONTRIBUTING.md](CONTRIBUTING.md).

## Security & runtime invariants

- Never commit downloaded media, cookies, tokens, or signed media URLs; place logs and validation output in git-ignored `.local/`.
- `src/page-extract.mjs` is serialized and injected into video pages (`scripts/page-extract-inject.mjs`): keep it self-contained with no closures over module scope (imports are blocked by `test/architecture-boundaries.test.mjs`).
- The extension never opens tabs to read pages (only the help page); it reads the open tab and sends lists, page state, and media addresses while the native worker downloads every file.
- Post pages read for batch entries are parsed only in `src/library/post-pages.mjs`, whether sent by the extension (`libraryPage`) or fetched by the native worker with desktop sign-in. In-tab capture uses `extension/capture-page.mjs`. Site cookies leave the desktop app only through `bin/accounts.mjs` for one site's request and are dropped on cross-origin redirects.
- `src/browser.mjs` never opens pages; it accepts caller-supplied `options.pageMedia` and re-validates identity and CDN hosts before downloading.
- `native/` keeps raw inputs and signed `pageMedia` URLs in memory only; persisted state stores sanitized task results only.
- External subprocesses (`src/process.mjs`) must always pass argument arrays (never shell strings) and bound both runtime and captured output.
- Public errors must be `EngineError` with a stable `code`; never surface raw tool output, which may contain signed URLs.

## Git & release

- Fresh branch from `main` per focused PR; squash merge only. Never rewrite published tags or `main` history unless explicitly asked.
- Tag the merged `main` commit only after the release PR is squash-merged, then publish the GitHub Release.
