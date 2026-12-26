# Changelog

## 1.0.0 — 2026-12-26

First release.

- Local stdio MCP server (`server.mjs`, Node.js 18+, zero runtime dependencies) with six tools:
  `search_chats`, `get_chat`, `list_recent_chats`, `get_vault_stats`, `export_chat_markdown`,
  `build_context_pack`.
- Reads AI Chat Vault exports 100% as the extension writes them: backup JSON
  (`format: "ai-chat-vault"`, `version: 1`), Obsidian notes (`.md`), the Obsidian export ZIP and
  the Google Drive backup ZIP; also single-record JSON files.
- Automatic discovery of AI Chat Vault exports in `~/.ai-chat-vault`, `~/Downloads`,
  `~/Documents` and `~/Desktop`; explicit `--vault` / `AI_CHAT_VAULT_PATH` paths; live re-scan
  when an export changes.
- Search matches the extension's rules (every word must appear in title or messages, NFKC +
  case-insensitive, quoted phrases) with ranking, snippets, platform / date / tag filters and
  paging.
- Free tier: the latest 20 conversations (`list_recent_chats`, `search_chats`, `get_chat`) plus
  `get_vault_stats`.
- Pro / Lifetime (US$19 one-time, Polar): unlimited full-vault search and listing,
  `export_chat_markdown` (Markdown or Obsidian note, byte-identical to the extension export) and
  `build_context_pack` (query or chat ids, character budget).
- Polar license keys (`CSMV-…`): activate → validate, 24 h revalidation, 7-day offline grace,
  5 devices per key, self-serve deactivation; `--activate`, `--status`, `--deactivate`,
  `--check` CLI commands.
- 101 unit and integration tests (including raw MCP JSON-RPC and SDK client runs over stdio).
