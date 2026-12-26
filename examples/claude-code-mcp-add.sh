#!/usr/bin/env sh
# Register AI Chat Vault MCP with Claude Code (one line — adjust the paths).
#
# Free tier (latest 20 conversations):
#   claude mcp add ai-chat-vault -- node "$HOME/ai-chat-vault-mcp/server.mjs"
#
# With an explicit export file and a Pro license key:
#   claude mcp add ai-chat-vault \
#     -e AI_CHAT_VAULT_PATH="$HOME/Downloads/AI-Chat-Vault-backup.json" \
#     -e AI_CHAT_VAULT_LICENSE_KEY="CSMV-..." \
#     -- node "$HOME/ai-chat-vault-mcp/server.mjs"
#
# Check it:  claude mcp list   ·   /mcp inside Claude Code
claude mcp add ai-chat-vault -- node "$HOME/ai-chat-vault-mcp/server.mjs"
