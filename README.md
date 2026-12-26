# AI Chat Vault MCP

**Your saved ChatGPT, Claude and Gemini conversations, available to any MCP client — locally.**

AI Chat Vault MCP is a local stdio [Model Context Protocol](https://modelcontextprotocol.io) server that reads the exports you already make with the **AI Chat Vault** browser extension. Connect it to Claude Desktop, Claude Code, Cursor, VS Code or any other MCP client, and ask things like:

> *"Search my saved chats for the Python loop explanation I saved last week."*
> *"Pull everything I saved about mint chocolate metrics into one context pack."*

- **100% local.** Conversations are read from disk and searched in memory. No server, no account, no telemetry. The only network request the server can make is the Polar license check when you use a Pro key.
- **Matches the extension's exports exactly** — backup JSON, Obsidian notes, Obsidian export ZIP, Google Drive backup ZIP. Notes exported with `export_chat_markdown` are byte-identical to the extension's own Obsidian export.
- **Zero runtime dependencies.** One bundled `server.mjs` (Node.js 18+), no install step.
- **Free tier works out of the box** on your 20 most recent conversations. **Pro / Lifetime is US$19 once** — unlimited vault search, `export_chat_markdown`, `build_context_pack`.

---

## Contents

1. [How it works](#how-it-works)
2. [Quick start](#quick-start)
3. [Connect your MCP client](#connect-your-mcp-client)
4. [Tools](#tools)
5. [Free vs Pro](#free-vs-pro)
6. [License — Pro / Lifetime (US$19)](#license--pro--lifetime-us19)
7. [Supported exports & where data is read from](#supported-exports--where-data-is-read-from)
8. [Configuration reference](#configuration-reference)
9. [Example output](#example-output)
10. [Privacy](#privacy)
11. [Troubleshooting](#troubleshooting)
12. [Development](#development)

---

## How it works

```
 AI Chat Vault extension (Chrome / Edge / Firefox)
   │  Backup → AI-Chat-Vault-backup.json          (free)
   │  Obsidian export → .md notes / ZIP            (Pro in the extension)
   │  Google Drive backup kit → ZIP                (Pro in the extension)
   ▼
 ~/Downloads · ~/Documents · ~/.ai-chat-vault  (or --vault / AI_CHAT_VAULT_PATH)
   │
   ▼
 ai-chat-vault-mcp  —  server.mjs (stdio, local)
   │  index · search · markdown · context pack
   ▼
 Claude Desktop · Claude Code · Cursor · VS Code · any MCP client
```

The server never talks to ChatGPT, Claude or Gemini. It reads only the export files you give it (or that it finds by name in the folders above).

## Quick start

1. **Export from AI Chat Vault.**
   In the extension, press **Backup** — you get `AI-Chat-Vault-backup.json` in your Downloads folder. (Obsidian exports and the Google Drive backup kit ZIP work too; see [Supported exports](#supported-exports--where-data-is-read-from).)
   Downloads is scanned automatically, so you usually don't need to configure a path.
2. **Unzip `crisp-chat-vault-mcp-1.0.0.zip`** anywhere, for example `~/ai-chat-vault-mcp/`. You get `server.mjs` inside. (Download: [Releases](https://github.com/crisp-studio-free/ai-chat-vault-mcp/releases/latest).)
   **Claude Desktop one-click:** download `ai-chat-vault-mcp-1.0.0.mcpb` from the same [Releases](https://github.com/crisp-studio-free/ai-chat-vault-mcp/releases/latest) page and open it — Claude Desktop installs the server for you (Node.js 18+ still required).
3. **Check what the server sees** (Node.js 18 or newer):

   ```sh
   node ~/ai-chat-vault-mcp/server.mjs --check
   ```

   ```json
   {
     "ok": true,
     "product": "AI Chat Vault MCP",
     "version": "1.0.0",
     "vault": {
       "conversations": 3,
       "messages": 6,
       "characters": 225,
       "platforms": [
         { "platform": "ChatGPT", "conversations": 1, "messages": 2, "characters": 112 },
         { "platform": "Claude", "conversations": 1, "messages": 2, "characters": 66 },
         { "platform": "Gemini", "conversations": 1, "messages": 2, "characters": 47 }
       ],
       "first_saved_at": "2026-12-21T00:43:56.559Z",
       "last_saved_at": "2026-12-21T00:43:57.562Z",
       "sources": [
         { "path": "/Users/you/Downloads/AI-Chat-Vault-backup.json", "kind": "json-backup", "conversations": 3, "bytes": 2824, "modified_at": "2026-12-21T00:44:00.000Z" }
       ]
     },
     "license": { "tier": "free", "is_pro": false, "status": "free", "reason": "no_license" }
   }
   ```

4. **Add it to your MCP client** — pick one of the [configs below](#connect-your-mcp-client) and restart the client.
5. Ask your AI: *"Use the ai-chat-vault tools to search my saved chats for …"*

## Connect your MCP client

All examples assume the server is at `~/ai-chat-vault-mcp/server.mjs`. Replace `/Users/you` with your own path (on Windows: `C:\\Users\\you\\ai-chat-vault-mcp\\server.mjs`).

### Claude Code — one line

```sh
claude mcp add ai-chat-vault -- node "$HOME/ai-chat-vault-mcp/server.mjs"
```

With an explicit export file and a Pro key:

```sh
claude mcp add ai-chat-vault \
  -e AI_CHAT_VAULT_PATH="$HOME/Downloads/AI-Chat-Vault-backup.json" \
  -e AI_CHAT_VAULT_LICENSE_KEY="CSMV-..." \
  -- node "$HOME/ai-chat-vault-mcp/server.mjs"
```

Check with `claude mcp list` (or `/mcp` inside Claude Code).

### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "ai-chat-vault": {
      "command": "node",
      "args": ["/Users/you/ai-chat-vault-mcp/server.mjs"],
      "env": {
        "AI_CHAT_VAULT_PATH": "/Users/you/Downloads/AI-Chat-Vault-backup.json",
        "AI_CHAT_VAULT_LICENSE_KEY": "CSMV-..."
      }
    }
  }
}
```

`AI_CHAT_VAULT_PATH` and `AI_CHAT_VAULT_LICENSE_KEY` are both optional — omit the path to use automatic discovery, omit the key to stay on Free. If Claude Desktop cannot find `node`, use the absolute path to the `node` binary (for example `/opt/homebrew/bin/node`).

### Cursor

`.cursor/mcp.json` in a project, or `~/.cursor/mcp.json` globally:

```json
{
  "mcpServers": {
    "ai-chat-vault": {
      "command": "node",
      "args": ["/Users/you/ai-chat-vault-mcp/server.mjs"],
      "env": {
        "AI_CHAT_VAULT_PATH": "/Users/you/Downloads/AI-Chat-Vault-backup.json"
      }
    }
  }
}
```

### VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "ai-chat-vault": {
      "type": "stdio",
      "command": "node",
      "args": ["${userHome}/ai-chat-vault-mcp/server.mjs"],
      "env": {
        "AI_CHAT_VAULT_PATH": "${userHome}/Downloads/AI-Chat-Vault-backup.json"
      }
    }
  }
}
```

Copy-ready files for all four clients are in [`examples/`](examples).

## Tools

| Tool | What it does | Free | Pro / Lifetime |
| --- | --- | --- | --- |
| `search_chats` | Full-text search over titles and message bodies. Every word must match (AND); wrap words in double quotes for an exact phrase. Filters: `platform`, `from` / `to` (saved date), `tag`. Returns ranked hits with chat id, message index, role and a snippet. | Searches your **20 most recent** conversations | Searches the **whole vault** |
| `get_chat` | One conversation with metadata and every message (`role`, `content`, `characters`). Accepts a chat id, a unique id prefix (6+ hex chars) or the original conversation URL. `max_message_chars` truncates long messages (default 20000). | Latest 20 conversations | Any conversation |
| `list_recent_chats` | Conversations newest first: id, title, platform, saved time, URL, message count, tags, first question. Filters: `platform`, `from` / `to`, `tag`; paging with `limit` / `offset`. | Latest 20 (limit max 20) | Whole vault (limit max 100) |
| `get_vault_stats` | Totals (conversations, messages, characters), breakdown by platform, date range, tags, and which export files were read. | ✓ | ✓ |
| `export_chat_markdown` | **Pro.** One conversation as clean Markdown (`format: "markdown"`) or an Obsidian note (`format: "obsidian"`: YAML frontmatter, tags, `[!note]` and `[!question]` callouts, `### Assistant` sections). Returns the note as text, or writes it to `output_path` (supports `~`; refuses to overwrite without `overwrite: true`). | — | ✓ |
| `build_context_pack` | **Pro.** Packs several related conversations into one paste-ready Markdown context pack — first question plus the most relevant answer passages per chat, sized to `max_chars` (default 12000) across up to `max_chats` (default 5, max 20). Pick chats with `query` (whole-vault search) or `chat_ids` (explicit order). `include_assistant: false` keeps questions only. | — | ✓ |

Every tool returns a JSON text block (or raw Markdown for exports) with `"ok": true|false`. When a Pro feature is requested on the Free tier, the server answers `{"ok":false,"error":"pro_required", ...}` with the checkout link instead of failing.

### Search behaviour

- Case-insensitive and NFKC-normalized (full-width `Ｐｙｔｈｏｎ` finds `Python`), the same rules the extension uses.
- **AND across words**: `for 반복문` matches chats containing both. `"for 문"` matches the exact phrase; `for 민트초코` matches nothing unless both appear.
- Ranking: title matches rank above body-only matches, more occurrences rank higher, then newer saved chats first.
- `from` / `to` accept `YYYY-MM-DD` (the whole UTC day) or an ISO 8601 date-time. `platform` is case-insensitive (`chatgpt`, `ChatGPT`, …).
- Every chat carries the tags `ai-chat-vault` and its platform slug (`chatgpt`, `claude`, `gemini`), exactly like the extension's Obsidian frontmatter. Extra tags come from Obsidian frontmatter lists or a `tags` array in a JSON record.

## Free vs Pro

| | Free | Pro / Lifetime — US$19 one-time |
| --- | --- | --- |
| `list_recent_chats`, `search_chats`, `get_chat` | 20 most recent conversations in the vault | whole vault |
| `get_vault_stats` | ✓ | ✓ |
| `export_chat_markdown` | — | ✓ Markdown and Obsidian |
| `build_context_pack` | — | ✓ |
| Devices per key | — | 5 (self-serve deactivation in the Polar customer portal) |

No subscription, no renewal. Free keeps working forever with no license key.

## License — Pro / Lifetime (US$19)

**Buy Pro — US$19 one-time:** <https://buy.polar.sh/polar_cl_cukwjV4k5Pd08D3baAHIaDmebEeAZObFKQ3pj0A25YK>

Polar is the merchant of record and handles payment. After checkout, Polar emails your license key and shows it in the customer portal; the `crisp-chat-vault-mcp-1.0.0.zip` download is attached to the product as a Polar file download. A key is `CSMV-` followed by a UUID, for example `CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA`.

Activate the key on this machine:

```sh
node ~/ai-chat-vault-mcp/server.mjs --activate CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA
```

or put it in the `AI_CHAT_VAULT_LICENSE_KEY` environment variable of your MCP client config (it activates on first use).

- **Stored where?** `~/.ai-chat-vault-mcp/license.json` (file mode `0600`), with a random device ID. Set `AI_CHAT_VAULT_MCP_HOME` to move it.
- **How it is checked:** activate → validate against Polar's public license-key API (`https://api.polar.sh/v1/customer-portal/license-keys/`). A validated license is cached; it is revalidated at most once every 24 hours.
- **Offline:** after a successful validation the license keeps working for up to 7 days without a network connection. `AI_CHAT_VAULT_MCP_OFFLINE=1` forbids license network calls entirely (cached license only).
- **Devices:** 5 activations per key. `node server.mjs --deactivate` releases this device's activation (or deactivate devices in the Polar customer portal).
- **Status:** `node server.mjs --status` shows tier, status, reason and last validation time.
- **Rejected key?** Keys are mistyped or already at the 5-device limit most often — check the key on your Polar receipt and the activations in the customer portal.
- **Support & refunds:** a27685608@gmail.com — purchases and refund requests are handled under Polar's buyer terms; no fixed refund window is promised. Deactivating a device is not a refund request.

## Supported exports & where data is read from

| Export (AI Chat Vault extension) | What the server reads |
| --- | --- |
| **Backup** → `AI-Chat-Vault-backup.json` (free) | `{ "format": "ai-chat-vault", "version": 1, "conversations": [ … ] }` — the full record: id, url, platform, title, messages, warnings, createdAt, savedAt |
| **Obsidian export** (Pro) → `.md` note per chat | YAML frontmatter (`title`, `source`, `date`, `tags`, `url`) + `> [!note]` / `> [!question]` callouts + `### Assistant` sections (English and Korean UI) |
| **Obsidian export ZIP** (Pro) → `AI-Chat-Vault-Obsidian-YYYY-MM-DD.zip` | every `Obsidian-Vault/*.md` note inside |
| **Google Drive backup kit** (Pro) → `AI-Chat-Vault-GoogleDrive-Backup-YYYY-MM-DD.zip` | the backup JSON inside (and the notes; duplicates collapse) |
| Single conversation JSON record | one object with `url` and `messages` |

All inputs are read-only. The same conversation appearing in several exports is counted once; the JSON backup wins over an Obsidian note because it keeps message ids, warnings and exact text. Obsidian notes get the same conversation id the extension assigns (`sha256` of the canonical URL), so both exports address the same chat the same way.

**Where it looks:**

1. `--vault <path>` (repeatable) or `AI_CHAT_VAULT_PATH` (several paths separated by the OS path separator, `:` on macOS/Linux, `;` on Windows). A path may be a file or a folder (scanned recursively for `.json`, `.zip`, `.md`).
2. `~/.ai-chat-vault/` — any `.json`, `.zip`, `.md` you drop there.
3. Automatic name-based discovery in `~/Downloads`, `~/Documents`, `~/Desktop`:
   - files `AI-Chat-Vault-backup*.json`
   - files `AI-Chat-Vault*.zip`
   - folders `AI-Chat-Vault*` (e.g. an extracted Obsidian export)

Nothing else in those folders is opened. Disable automatic discovery with `--no-autodiscover` or `AI_CHAT_VAULT_MCP_NO_AUTODISCOVER=1`.

The server rescans on each tool call (throttled to every 1.5 s) and picks up a new or changed export without a restart — export a fresh backup and ask again.

### Backup JSON record schema (as written by the extension)

```json
{
  "format": "ai-chat-vault",
  "version": 1,
  "exportedAt": "2026-12-21T00:43:58.904Z",
  "conversations": [
    {
      "url": "https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f",
      "platform": "ChatGPT",
      "title": "Python 반복문 정리",
      "messages": [
        { "id": "m0", "role": "user", "content": "Python for 반복문을 예제로 설명해 줘." },
        { "id": "m1", "role": "assistant", "content": "for 문은 시퀀스를 차례로 순회합니다. …" }
      ],
      "warnings": ["…"],
      "id": "e072f36a541eba49b65db55c836258ae3eb85bec7d8d07ac056380169676e6ab",
      "createdAt": "2026-12-21T00:43:56.559Z",
      "savedAt": "2026-12-21T00:43:56.559Z",
      "schemaVersion": 1
    }
  ]
}
```

## Configuration reference

**Command-line flags**

| Flag | Meaning |
| --- | --- |
| *(none)* | Start the MCP server over stdio |
| `--vault <path>` | Export file or folder to read (repeatable) |
| `--no-autodiscover` | Do not scan `~/.ai-chat-vault`, `~/Downloads`, `~/Documents`, `~/Desktop` |
| `--check` | Print detected vault files, counts and license status as JSON |
| `--status` | Print the license status as JSON |
| `--activate <KEY>` | Activate a Polar license key on this device and save it |
| `--deactivate` | Release this device's activation on Polar and remove the stored license |
| `--version`, `--help` | Print the version / usage |

**Environment variables**

| Variable | Default | Meaning |
| --- | --- | --- |
| `AI_CHAT_VAULT_PATH` | — | Export file(s) or folder(s); separate several with the OS path separator |
| `AI_CHAT_VAULT_LICENSE_KEY` | — | Pro license key (`CSMV-…`); takes precedence over the stored license |
| `AI_CHAT_VAULT_MCP_HOME` | `~/.ai-chat-vault-mcp` | Folder that holds `license.json` |
| `AI_CHAT_VAULT_MCP_OFFLINE` | — | `1` = never contact the license server; cached license within its 7-day grace only |
| `AI_CHAT_VAULT_MCP_NO_AUTODISCOVER` | — | `1` = same as `--no-autodiscover` |

**Requirements:** Node.js 18 or newer. No native modules, no runtime dependencies.

**Limits:** every tool validates input; dates must be `YYYY-MM-DD` or ISO 8601; `max_message_chars` 200–2,000,000 (default 20,000); `limit` 1–50 for search and 1–100 for `list_recent_chats`; `max_chars` 1,000–60,000 for context packs.

## Example output

All examples below are real output from this build, run against the project's 3-conversation AI Chat Vault sample export in `samples/extension-export/` (saved 2026-12-21; part of the source project).

### `search_chats` — `{"query": "반복문"}` (Free tier)

```json
{
  "ok": true,
  "query": "반복문",
  "terms": ["반복문"],
  "tier": "free",
  "scope": "latest_20_conversations",
  "searched_conversations": 3,
  "total_conversations": 3,
  "total_matches": 1,
  "returned": 1,
  "limit": 10,
  "offset": 0,
  "has_more": false,
  "results": [
    {
      "id": "e072f36a541eba49b65db55c836258ae3eb85bec7d8d07ac056380169676e6ab",
      "title": "Python 반복문 정리",
      "platform": "ChatGPT",
      "saved_at": "2026-12-21T00:43:56.559Z",
      "url": "https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f",
      "message_index": 0,
      "message_id": "m0",
      "role": "user",
      "snippet": "Python for 반복문을 예제로 설명해 줘.",
      "score": 24,
      "matched_in_title": true
    }
  ]
}
```

### `get_chat` — by chat id (Free tier)

```json
{
  "ok": true,
  "tier": "free",
  "chat": {
    "id": "e072f36a541eba49b65db55c836258ae3eb85bec7d8d07ac056380169676e6ab",
    "title": "Python 반복문 정리",
    "platform": "ChatGPT",
    "url": "https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f",
    "saved_at": "2026-12-21T00:43:56.559Z",
    "created_at": "2026-12-21T00:43:56.559Z",
    "tags": ["ai-chat-vault", "chatgpt"],
    "warnings": ["현재 DOM에 로드된 대화만 저장됩니다. …"],
    "message_count": 2,
    "characters": 112,
    "source_kind": "backup"
  },
  "messages": [
    { "index": 0, "id": "m0", "role": "user", "content": "Python for 반복문을 예제로 설명해 줘.", "characters": 26 },
    { "index": 1, "id": "m1", "role": "assistant", "content": "for 문은 시퀀스를 차례로 순회합니다.\n\n```python\nfor i in range(3):\n    print(i)\n```\n\n들여쓰기 4칸을 유지합니다.", "characters": 86 }
  ],
  "truncated": false
}
```

### `list_recent_chats` — `{"limit": 3}` (Free tier; 2 of the 3 entries omitted here)

```json
{
  "ok": true,
  "tier": "free",
  "scope": "latest_20_conversations",
  "window_conversations": 3,
  "total_conversations": 3,
  "matched": 3,
  "offset": 0,
  "limit": 3,
  "limit_clamped": false,
  "returned": 3,
  "has_more": false,
  "chats": [
    {
      "id": "08e7c073c0380a141f4fe80d096843045bc9b8b7ebea8f03f990aaf10207254a",
      "title": "별자리 요약",
      "platform": "Gemini",
      "saved_at": "2026-12-21T00:43:57.562Z",
      "url": "https://gemini.google.com/app/8c3d4e5f6a7b8c9d0e1f2a3b",
      "message_count": 2,
      "characters": 47,
      "tags": ["ai-chat-vault", "gemini"],
      "first_question": "Gemini 모의 질문: 별자리 요약해 줘."
    }
  ]
}
```

### `get_vault_stats` — `{"include_sources": false}` (Free tier)

```json
{
  "ok": true,
  "tier": "free",
  "vault": {
    "conversations": 3,
    "messages": 6,
    "characters": 225,
    "platforms": [
      { "platform": "ChatGPT", "conversations": 1, "messages": 2, "characters": 112 },
      { "platform": "Claude", "conversations": 1, "messages": 2, "characters": 66 },
      { "platform": "Gemini", "conversations": 1, "messages": 2, "characters": 47 }
    ],
    "first_saved_at": "2026-12-21T00:43:56.559Z",
    "last_saved_at": "2026-12-21T00:43:57.562Z",
    "tags": [
      { "tag": "ai-chat-vault", "conversations": 3 },
      { "tag": "chatgpt", "conversations": 1 },
      { "tag": "claude", "conversations": 1 },
      { "tag": "gemini", "conversations": 1 }
    ]
  },
  "license": { "tier": "free", "status": "free", "reason": "no_license", "is_pro": false }
}
```

With the default `include_sources: true` the response also lists the export files and folders that were read (`sources`, `directories`) and any `warnings`.

### `export_chat_markdown` — `format: "obsidian"` (Pro)

```markdown
---
title: "Python 반복문 정리"
source: chatgpt
date: "2026-12-21T00:43:56.559Z"
tags:
  - ai-chat-vault
  - chatgpt
url: "https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f"
---

# Python 반복문 정리

> [!note] AI Chat Vault · saved conversation
> Platform: ChatGPT
> Saved: 2026-12-21T00:43:56.559Z
> Source: https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f
> Capture notes: Only conversations loaded in the current page are saved. Collapsed answers, other branches, canvases and attachment contents may be omitted.

> [!question] You
> Python for 반복문을 예제로 설명해 줘.

### Assistant

for 문은 시퀀스를 차례로 순회합니다.

```python
for i in range(3):
    print(i)
```

들여쓰기 4칸을 유지합니다.
```

`format: "markdown"` instead returns a plain Markdown document (metadata list, `## You` / `## Assistant` sections separated by `---`). Add `output_path` to write the note to disk:

```json
{
  "ok": true,
  "format": "obsidian",
  "filename": "2026-12-21 - Python 반복문 정리.md",
  "saved_to": "/Users/you/Notes/2026-12-21 - Python 반복문 정리.md",
  "bytes": 746,
  "characters": 653
}
```

### `build_context_pack` — `{"query": "민트초코", "max_chars": 4000}` (Pro)

````markdown
# Context Pack — "민트초코"

_Excerpts from AI Chat Vault conversations · built locally · first question and the most relevant answer passages_

## 1. 민트초코 지표 정리
- Platform: Claude · Saved: 2026-12-21T00:43:57.061Z · Score: 25
- Source: https://claude.ai/chat/7b2c3d4e5f6a7b8c9d0e1f2a

### Question
Claude 모의 질문: 민트초코 지표 알려줘.

### Answer excerpt
민트초코지표는 **상쾌함** 수치입니다.

---
_Built by AI Chat Vault MCP — source conversations stay on your machine._
````

### Free-tier gate example

```json
{
  "ok": false,
  "error": "pro_required",
  "feature": "export_chat_markdown",
  "tier": "free",
  "message": "export_chat_markdown is a Pro feature. Free covers your 20 most recent conversations (list_recent_chats, search_chats, get_chat, get_vault_stats). Pro unlocks the whole vault, export_chat_markdown and build_context_pack.",
  "pro": {
    "name": "AI Chat Vault MCP — Lifetime Pro",
    "price": "US$19 one-time · lifetime · not a subscription",
    "checkout_url": "https://buy.polar.sh/polar_cl_cukwjV4k5Pd08D3baAHIaDmebEeAZObFKQ3pj0A25YK",
    "activate": "After purchase, run `node server.mjs --activate CSMV-...` (or set AI_CHAT_VAULT_LICENSE_KEY in your MCP client env) and restart the client."
  }
}
```

## Privacy

**Everything is local.** AI Chat Vault MCP reads the export files on your disk, searches them in memory, and returns results to the MCP client you are running. There is no Crisp Studio server, no account, no telemetry, no analytics.

- **Only network request:** the Polar license API (`api.polar.sh`), only when a license key is present and needs activation or its once-per-24-hours revalidation. It sends the key, the Polar organization ID, a random device ID and the activation ID — never conversation text, titles, URLs, paths or queries. Set `AI_CHAT_VAULT_MCP_OFFLINE=1` to forbid it entirely.
- **Local state:** `~/.ai-chat-vault-mcp/license.json` (license + device id, file mode `0600`). Nothing else is written unless you pass `output_path` to `export_chat_markdown`.
- **Read-only vault:** export files are never modified.
- Full text in [PRIVACY.md](PRIVACY.md).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| A tool answers `no_vault_found` | Run `node server.mjs --check` to see where it looks. Export **Backup** from the AI Chat Vault extension (Downloads is scanned automatically) or pass `--vault /path/to/AI-Chat-Vault-backup.json` / set `AI_CHAT_VAULT_PATH`. |
| New chats don't show up | The server rescans on each call; make sure the new export is in the same place and its file name starts with `AI-Chat-Vault` (or is inside a `--vault` folder). |
| `pro_required` even though you bought Pro | Run `node server.mjs --status`. Activate with `node server.mjs --activate CSMV-…`, or set `AI_CHAT_VAULT_LICENSE_KEY` in the MCP client env and restart the client. |
| `invalid_key_format` | The key must be `CSMV-` + UUID, e.g. `CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA` — copy it from the Polar receipt / customer portal. |
| Key rejected | Check the activation count in the Polar customer portal (5 per key). Release an old device with `--deactivate` there, then try again. |
| Server offline / grace | A validated license works offline for 7 days. In `--status`, `status: "grace"` means it is running on the cached license. |
| Claude Desktop says the server failed to start | Use the absolute path to `node` in `command` and the absolute path to `server.mjs` in `args`; check `node -v` is 18 or newer. |
| Where is the license stored? | `~/.ai-chat-vault-mcp/license.json` (change the folder with `AI_CHAT_VAULT_MCP_HOME`). |

## Development

The source is TypeScript bundled with esbuild into a single ESM file with zero runtime dependencies.

```sh
npm install
npm run typecheck        # tsc --noEmit
npm test                 # build tests + 101 tests (node:test)
npm run build            # src/server.ts → dist/server.mjs (single file)
node scripts/smoke-mcp.cjs   # raw JSON-RPC smoke test against dist/server.mjs
node scripts/generate-examples.mjs   # regenerate the README example outputs from the real server
```

Layout:

| Path | Purpose |
| --- | --- |
| `src/server.ts` | Entry point: CLI flags, MCP tool registration (official MCP SDK), stdio transport |
| `src/tools.ts` | Tool handlers, Free/Pro gating, JSON shapes |
| `src/vault.ts` | Export discovery, parsing (backup JSON, single record, Obsidian, ZIP), de-duplication, live refresh |
| `src/obsidian.ts`, `src/zip.ts` | Obsidian note parser, minimal in-memory ZIP reader (stored + deflate) |
| `src/export.ts` | `toMarkdown` / `toObsidian` — byte-identical to the extension's export |
| `src/search.ts`, `src/stats.ts`, `src/context-pack.ts` | Search + ranking + snippets, vault stats, context pack builder |
| `src/license.ts` | Polar license activate/validate/deactivate, 24 h revalidation, 7-day grace cache |
| `samples/extension-export/` | Real AI Chat Vault outputs (backup JSON, Obsidian notes, both ZIPs) used by the tests |
| `test/` | 101 unit + integration tests, including raw MCP JSON-RPC and SDK client runs over stdio |

---

© 2026 Crisp Studio · Store: <https://crisp-studio-hub.pages.dev/> · Support: a27685608@gmail.com
