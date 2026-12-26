# AI Chat Vault MCP — Privacy

AI Chat Vault MCP is a **local stdio server**. It reads export files from your disk on your
machine and answers MCP tool calls from your own AI client. There is no Crisp Studio server,
no account, no telemetry and no analytics.

## What it reads

- The export files or folders you pass with `--vault` / `AI_CHAT_VAULT_PATH`.
- Unless disabled (`--no-autodiscover` / `AI_CHAT_VAULT_MCP_NO_AUTODISCOVER=1`): AI Chat Vault
  export files in `~/.ai-chat-vault/`, and files or folders named `AI-Chat-Vault…` in
  `~/Downloads`, `~/Documents` and `~/Desktop`.

Conversations are parsed in memory and never written anywhere except:

- `~/.ai-chat-vault-mcp/license.json` (or `AI_CHAT_VAULT_MCP_HOME/license.json`) — license state:
  key, organization ID, activation ID, random device ID, timestamps. File mode `0600`.
- A file you explicitly ask for with the `export_chat_markdown` `output_path` argument.

## What leaves your machine

Normally nothing. The only network requests the server can make are to Polar's public license
API (`https://api.polar.sh/v1/customer-portal/license-keys/...`) when a license key is present
and needs to be activated or revalidated (at most once every 24 hours):

- your license key,
- the Polar organization ID (`b2a3011a-a290-4061-b972-79f97af05df0`),
- a random device ID generated on this machine,
- the activation ID and label (`AI Chat Vault MCP <deviceId>`),
- the API version header (`Polar-Version: 2026-10`).

Conversation text, titles, URLs, file paths and search queries are **never** sent to Polar or
anywhere else. Set `AI_CHAT_VAULT_MCP_OFFLINE=1` to forbid license network requests entirely
(the cached license then works within its 7-day grace window).

## The AI client you connect

Tool results are returned to the MCP client you run (for example Claude Desktop, Cursor or
VS Code), and that client's own privacy terms apply to what it does with them. AI Chat Vault MCP
itself sends nothing anywhere.

## Support and privacy questions

a27685608@gmail.com · https://crisp-studio-hub.pages.dev/
