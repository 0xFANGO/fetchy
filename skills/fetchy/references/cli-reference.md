# Fetchy CLI & MCP Reference

All Fetchy CLI commands emit structured JSON when `--json` is passed or stdout is not a TTY. Errors are written to stderr as:

```json
{
	"error": {
		"code": "invalid_url",
		"message": "Human-readable error description"
	}
}
```

## Commands

### `fetchy get` / `fetchy <url>`

Save a video, audio track, social post, or web article to the local library.

```sh
fetchy get <url|share-text> [options]
fetchy get -i <file|-> [options]
```

| Flag                        | Description                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-o, --output <dir>`        | Also write a copy to `<dir>`                                                                                                                           |
| `--audio`                   | Extract audio only (`.m4a`)                                                                                                                            |
| `-b, --from-browser <spec>` | Borrow cookies from a local browser (`chrome`, `chrome:Profile 1`, `safari`, `firefox`, `edge`, `brave`, `arc`, `ego`, `chromium`, `vivaldi`, `opera`) |
| `--no-cookies`              | Ignore stored sessions and access anonymously                                                                                                          |
| `--cookies-file <path>`     | Use an explicit Netscape cookie file                                                                                                                   |
| `--max-height <px>`         | Cap video frame height (e.g. `1080`)                                                                                                                   |
| `--transport auto\|hls`     | Explicit YouTube transport mode                                                                                                                        |
| `--timeout-ms <ms>`         | Per-item timeout in milliseconds (default 30 min)                                                                                                      |
| `-i, --input <file\|->`     | Batch input: newline-delimited URLs or JSON string array (`-` reads stdin)                                                                             |
| `--allow-local`             | Allow loopback HTTP URLs for local testing                                                                                                             |
| `--json`                    | Always emit raw JSON                                                                                                                                   |

**`get --json` output shape (video/audio):**

```json
{
	"platform": "bilibili",
	"id": "BV1xx411c7mD",
	"title": "Example Video",
	"filepath": "/path/to/library/media/<sha256>.mp4",
	"offlinePage": "/path/to/library/works/bilibili-BV1xx411c7mD/index.html",
	"taskId": "uuid",
	"status": "added",
	"bytes": 12345678,
	"validation": {
		"width": 1920,
		"height": 1080,
		"durationSeconds": 120,
		"videoCodec": "h264",
		"audioCodec": "aac"
	}
}
```

**`get --json` output shape (post/article):**

```json
{
	"platform": "x",
	"id": "1234567890",
	"title": "Example Post",
	"kind": "post",
	"engine": "article",
	"filepath": "/path/to/library/works/x-1234567890/index.html",
	"offlinePage": "/path/to/library/works/x-1234567890/index.html",
	"taskId": "uuid",
	"status": "added"
}
```

---

### `fetchy info`

Resolve metadata and available formats without downloading media.

```sh
fetchy info <url|share-text> [--audio] [-b <browser>] [--no-cookies] [--cookies-file <file>] [--max-height <px>] [--transport auto|hls] [--timeout-ms <ms>] [--json]
```

**`info --json` output shape:**

```json
{
	"platform": "youtube",
	"id": "jNQXAC9IVRw",
	"title": "Me at the zoo",
	"durationSeconds": 19,
	"engine": "yt-dlp",
	"formats": [
		{"id": "18", "ext": "mp4", "width": 480, "height": 360, "hasVideo": true, "hasAudio": true}
	]
}
```

---

### `fetchy batch`

Alias for batch saving multiple URLs (always emits line-delimited JSON per item).

```sh
fetchy batch -i <file|-> [get options]
fetchy batch <url1> <url2> ... [get options]
```

---

### `fetchy auth` & `fetchy accounts`

Manage cookie sources and inspect site sign-in status.

```sh
fetchy auth [status] [--json]
fetchy auth import [site|all] [-f|--from <browser>] [--json]
fetchy auth use <browser|desktop> [--json]
fetchy accounts [--json]
fetchy login <site|url> [-f|--from <browser>] [--json]
fetchy logout <site|url> [--json]
```

- `fetchy auth --json` returns `{ cookieSource, detectedBrowsers, accounts }`.
- `fetchy accounts --json` returns a JSON array of `{ site, label, url, status, verified }` where `status` is `"logged_in"`, `"expired"`, or `"logged_out"`.

---

### `fetchy collections`

Inspect, search, annotate, and sync the local cross-platform collections index.

```sh
fetchy collections list [--platform <p>] [--root <dir>] [--json]
fetchy collections search [query] [--platform <p>] [--folder <f>] [--folder-key <fk>] [--kind <k>] [--tag <t>] [--recent] [--archived] [--limit <n>] [--offset <n>] [--root <dir>] [--json]
fetchy collections show <key> [--root <dir>] [--json]
fetchy collections notes <key> [--note <text>] [--tags <a,b>] [--root <dir>] [--json]
fetchy collections status [--root <dir>] [--json]
fetchy collections sync [bilibili] [--force] [-b <browser>] [--cookies-file <file>] [--root <dir>] [--json]
```

**`collections list --json` output shape:**

```json
{
	"platforms": [
		{
			"platform": "bilibili",
			"label": "Bilibili",
			"status": "ok",
			"reason": null,
			"message": null,
			"lastSyncAt": "2026-01-01T00:00:00.000Z",
			"lastSuccessAt": "2026-01-01T00:00:00.000Z",
			"cooldownUntil": null,
			"inCooldown": false,
			"circuitBroken": false,
			"totalItems": 42,
			"folders": [
				{
					"key": "bilibili:12345",
					"platform": "bilibili",
					"folderId": "12345",
					"name": "Watch Later",
					"url": "https://space.bilibili.com/1/favlist?fid=12345",
					"total": 42,
					"itemCount": 42,
					"anchorId": "BV1xx411c7mD",
					"backfillCursor": null,
					"backfillComplete": true,
					"lastSyncedAt": "2026-01-01T00:00:00.000Z"
				}
			]
		}
	],
	"totalItems": 42,
	"recentCount": 5
}
```

**`collections search --json` output shape:**

```json
{
	"total": 1,
	"offset": 0,
	"limit": 20,
	"items": [
		{
			"key": "bilibili:BV1xx411c7mD",
			"platform": "bilibili",
			"itemId": "BV1xx411c7mD",
			"kind": "video",
			"title": "Example",
			"author": "Creator",
			"summary": "Short description",
			"coverUrl": "https://example.com/cover.jpg",
			"coverPath": null,
			"sourceUrl": "https://www.bilibili.com/video/BV1xx411c7mD",
			"collectedAt": "2026-01-01T00:00:00.000Z",
			"firstSeenAt": "2026-01-01T00:00:00.000Z",
			"updatedAt": "2026-01-01T00:00:00.000Z",
			"userNotes": "",
			"userTags": ["tutorial"],
			"folders": [{"key": "bilibili:12345", "name": "Watch Later"}],
			"archived": true,
			"archivedFilepath": "/path/to/index.html",
			"archivedPrimaryFile": "/path/to/video.mp4",
			"archivedSavedDir": null,
			"archivedFiles": [],
			"isTextOnly": false
		}
	]
}
```

**`collections show <key> --json`** returns the item fields above plus `archivedBody`, `archivedTitle`, `archivedAuthor`, `archivedAttachments`, and `rawMeta`.

---

### `fetchy library` (and short aliases)

Manage archived offline works and batch import/sync tasks.

```sh
fetchy list [--json]
fetchy search <query> [--json]
fetchy folders bilibili [-b <browser>] [--json]
fetchy sync <folder-url|bilibili> [-b <browser>] [--select <key>] [--json]
fetchy retry [task-id] [-b <browser>] [--select <key>] [--json]

fetchy library tasks [--root <dir>] [--json]
fetchy library task <task-id> [--root <dir>] [--json]
fetchy library search [query] [--platform <p>] [--folder <f>] [--topic <t>] [--root <dir>] [--json]
fetchy library export [--platform <p>] [--folder <f>] [--topic <t>] [--query <q>] [--root <dir>] [--json]
fetchy library folders bilibili [-b <browser>] [--cookies-file <file>] [--json]
fetchy library page <folder-id-or-url> [--page <n>] [--json]
fetchy library import <manifest.json|folder-url> [--select <key>] [--queue] [--root <dir>] [--json]
fetchy library sync <folder-url|bilibili> [--select <key>] [--queue] [--root <dir>] [--json]
fetchy library resume <task-id> [--select <key>] [--root <dir>] [--json]
fetchy library retry <task-id> [--select <key>] [--root <dir>] [--json]
```

---

### `fetchy mcp`

Run Fetchy's zero-dependency local read-only MCP server over stdio (JSON-RPC 2.0, newline-delimited JSON).

```sh
fetchy mcp [--root <dir>]
```

Exposed tools (all marked `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`):

- `list_collections({ platform? })`
- `search_collections({ query?, platform?, folder?, folderKey?, kind?, scope?, tag?, archivedOnly?, limit?, offset? })`
- `get_collection_item({ key })`
- `search_library({ query?, platform?, folder?, topic?, limit? })`

Environment variables:

- `FETCHY_LIBRARY_DIR`: override local library storage directory.
- `FETCHY_DATA_DIR`: override Fetchy data directory (accounts, settings, default library parent).
- `FETCHY_COOKIES_FROM_BROWSER`: default local browser spec for cookie inheritance.

---

### `fetchy doctor`

Check local dependencies (`node`, `yt-dlp`, `ffmpeg`, `ffprobe`), browsers, desktop app, and daemon status.

```sh
fetchy doctor [--json]
```

Returns `{ ok: boolean, checks: [{ name, ok, detail?, error?, hint? }] }` and exits `1` if a required dependency is missing.

---

## Stable `EngineError` Codes

| Code                                | Meaning                                                    | Suggested Action                                                   |
| ----------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| `invalid_url`                       | Malformed, unsupported scheme, or credentialed URL         | Verify and quote the full HTTPS URL                                |
| `invalid_arguments`                 | Missing, conflicting, or unknown CLI arguments             | Inspect `--help` for valid flags                                   |
| `invalid_options`                   | Invalid option value (e.g. bad browser spec or timeout)    | Pass valid option bounds/values                                    |
| `unsupported_platform`              | Site/action not supported for this command                 | Check supported platforms or use browser extension                 |
| `auth_required`                     | Content requires a logged-in session                       | Run `fetchy auth import` or `fetchy login <site>`                  |
| `login_required`                    | Platform explicitly requires login                         | Sign in via `fetchy login <site>`                                  |
| `login_expired`                     | Stored session expired or was rejected                     | Re-import cookies or sign in again                                 |
| `session_required`                  | Page requires fresh signed-in browser session              | Import cookies into desktop session or sign in                     |
| `verification_required`             | Platform triggered anti-bot / human verification           | Complete verification in the user's browser; never bypass          |
| `premium_required`                  | Content requires paid membership / VIP                     | Account lacks access to this tier                                  |
| `access_restricted`                 | Collection or resource is private/restricted               | Verify account permissions or visibility                           |
| `keychain_interaction_required`     | macOS Keychain prompt requires interactive terminal        | Run `fetchy auth import` in an interactive terminal                |
| `permission_denied`                 | OS file or Keychain permission refused                     | Check folder permissions or Keychain consent                       |
| `unavailable`                       | Content deleted, private, livestream, or store unavailable | Confirm the URL is still accessible                                |
| `no_formats`                        | No media format matched constraints                        | Relax `--max-height`, try `--no-cookies`, or check `fetchy doctor` |
| `no_video` / `not_video`            | Target contains no downloadable video stream               | Use `--audio` or post archiving if applicable                      |
| `unsupported_content`               | Page content cannot be archived as media or post           | Open in browser directly                                           |
| `identity_mismatch` / `wrong_video` | Resolved page/media ID did not match target URL            | Retry with canonical item URL                                      |
| `drm`                               | Content is DRM-protected                                   | Cannot be downloaded                                               |
| `network_error`                     | Transient network or upstream HTTP failure                 | Retry later or verify connectivity                                 |
| `timeout`                           | Operation exceeded timeout                                 | Increase `--timeout-ms` or retry                                   |
| `cancelled`                         | Aborted by caller / SIGINT                                 | No action needed                                                   |
| `dependency_missing`                | Required binary (`yt-dlp`, `ffmpeg`, `ffprobe`) missing    | Run `fetchy doctor` to locate missing dependency                   |
| `browser_unavailable`               | Desktop app / built-in browser unavailable                 | Use `-b <browser>` or `fetchy auth use <browser>`                  |
| `not_found`                         | Requested task or collection item key does not exist       | Verify ID/key via `list` or `search`                               |
| `file_not_found`                    | Local input file or path does not exist                    | Check local file path                                              |
| `disk_full`                         | Insufficient disk space                                    | Free disk space or choose another `-o` directory                   |
| `directory_unwritable`              | Destination folder is not writable                         | Check directory permissions                                        |
| `output_exists` / `output_invalid`  | Too many colliding files or invalid output media           | Choose another output folder or retry                              |
| `busy`                              | Another worker holds the library lock                      | Wait briefly and retry                                             |
| `engine_error` / `internal_error`   | Unexpected extractor or internal failure                   | Run `fetchy doctor --json` and retry                               |
