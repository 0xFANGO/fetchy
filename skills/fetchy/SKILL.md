---
name: fetchy
description: Save social videos, audio, posts, web articles, and collection folders to a local library with `fetchy --json`, and search or inspect synced cross-platform bookmarks via Fetchy's local read-only MCP server (`fetchy mcp`) or `fetchy collections --json`. Use when the user asks to download a video/post/article, archive a collection offline, or search their saved Fetchy bookmarks and library.
---

# Fetchy

Fetchy downloads videos, audio, social posts, web articles, and collections from 30+ platforms (including Bilibili, YouTube, Xiaohongshu, Douyin, X, and Instagram) to a local library, and indexes synced bookmarks for Bilibili, Xiaohongshu, and X.

Always pass `--json` (or run through a pipe) so CLI output is deterministic JSON.

## 1. Check Environment & Auth First

Before saving restricted content or syncing bookmarks, verify local tools and sign-in status:

```sh
fetchy doctor --json
fetchy auth --json
```

If a request fails with `auth_required`, `login_required`, `login_expired`, or `session_required`:

- Never extract raw cookies manually or bypass platform logins.
- Ask the user to import cookies from their browser (`fetchy auth import <site|all> --from chrome`) or sign in via the desktop app (`fetchy login <site>`).
- For a one-off public check, `--no-cookies` skips session inheritance.

## 2. Save Videos, Audio, Posts, and Articles

Quote URLs containing `?` or `&` to prevent shell expansion. Fetchy accepts direct links and mobile share text.

```sh
# Save a video, post, or article to the local library
fetchy get --json '<url or share text>'

# Save to the library AND export a copy to a target directory
fetchy get --json -o ./downloads '<url>'

# Extract audio only (.m4a)
fetchy get --json --audio '<url>'

# Borrow cookies from a local browser for one command
fetchy get --json -b chrome '<url>'

# Inspect title, duration, and available formats without downloading
fetchy info --json '<url>'

# Batch save from a file (one URL per line or JSON array; outputs NDJSON)
fetchy get --json -i links.txt
```

## 3. Search Synced Bookmarks & Collections

### Prefer Read-Only MCP Tools (`fetchy mcp`)

When the `fetchy` MCP server is connected, use its four strictly read-only tools:

1. `list_collections` — List synced platforms, sync health/cooldown status, and folders with counts. Optional `{ "platform": "bilibili" }`.
2. `search_collections` — Filter bookmarks by `{ query, platform, folder, folderKey, kind, scope, tag, archivedOnly, limit, offset }`. Returns structured JSON plus a concise summary.
3. `get_collection_item` — Read full details for one item by `{ "key": "platform:id" }`, including metadata, `userNotes`, `userTags`, `sourceUrl`, folders, archived paths, and `archivedBody` when downloaded offline.
4. `search_library` — Search already-archived offline works by `{ query, platform, folder, topic, limit }`.

### CLI Fallback (`fetchy collections`)

Use the CLI when MCP is not attached or when updating user notes/tags or triggering a Bilibili index sync:

```sh
fetchy collections list --json
fetchy collections search 'shader' --platform bilibili --limit 20 --json
fetchy collections search --recent --archived --json
fetchy collections show bilibili:BV1xx411c7mD --json
fetchy collections notes bilibili:BV1xx411c7mD --note 'Great breakdown' --tags 'graphics,tutorial' --json
fetchy collections status --json
fetchy collections sync bilibili --json
```

## 4. Query Archived Offline Works

```sh
fetchy list --json
fetchy search 'keyword' --json
fetchy library search 'keyword' --platform x --folder 'Reading' --json
fetchy library tasks --json
fetchy retry --json
```

## 5. Error Handling

Failed commands exit with status `1` and print `{ "error": { "code": "<stable_code>", "message": "..." } }` to stderr. Branch on `error.code` rather than parsing localized text.

See [references/cli-reference.md](references/cli-reference.md) for full command flags, JSON output schemas, and stable `EngineError` codes.
