#!/usr/bin/env python3
"""Builds crisp-chat-vault-mcp-1.0.0.zip (the buyer download).

Contents (under crisp-chat-vault-mcp-1.0.0/):
    server.mjs      bundled stdio MCP server (zero runtime dependencies, Node 18+)
    package.json    minimal package metadata
    README.md  LICENSE  PRIVACY.md  CHANGELOG.md
    examples/       ready-to-copy client configs (Claude Desktop, Cursor, VS Code, Claude Code)

Usage: python3 scripts/build-zip.py
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import stat
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
VERSION = "1.0.0"
NAME = f"crisp-chat-vault-mcp-{VERSION}"
OUT = ROOT / f"{NAME}.zip"

FILES = [
    ("dist/server.mjs", "server.mjs", 0o755),
    ("README.md", "README.md", 0o644),
    ("LICENSE", "LICENSE", 0o644),
    ("PRIVACY.md", "PRIVACY.md", 0o644),
    ("CHANGELOG.md", "CHANGELOG.md", 0o644),
    ("examples/claude_desktop_config.json", "examples/claude_desktop_config.json", 0o644),
    ("examples/cursor-mcp.json", "examples/cursor-mcp.json", 0o644),
    ("examples/vscode-mcp.json", "examples/vscode-mcp.json", 0o644),
    ("examples/claude-code-mcp-add.sh", "examples/claude-code-mcp-add.sh", 0o755),
]

PACKAGE_JSON = {
    "name": "ai-chat-vault-mcp",
    "version": VERSION,
    "description": "Local stdio MCP server for AI Chat Vault exports — search and export your saved ChatGPT, Claude and Gemini conversations from Claude Desktop, Claude Code, Cursor, VS Code and any MCP client.",
    "license": "SEE LICENSE IN LICENSE",
    "type": "module",
    "bin": {"ai-chat-vault-mcp": "server.mjs"},
    "engines": {"node": ">=18.0.0"},
    "files": ["server.mjs", "README.md", "LICENSE", "PRIVACY.md", "CHANGELOG.md", "examples"],
}


def main() -> int:
    server = ROOT / "dist" / "server.mjs"
    if not server.exists():
        raise SystemExit("dist/server.mjs missing — run `node esbuild.mjs` first")
    if OUT.exists():
        OUT.unlink()

    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        def add(arcname: str, data: bytes, mode: int) -> None:
            info = zipfile.ZipInfo(f"{NAME}/{arcname}", date_time=(2026, 12, 26, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = ((stat.S_IFREG | mode) << 16)
            info.flag_bits |= 0x800  # UTF-8 names
            zf.writestr(info, data)

        add("package.json", (json.dumps(PACKAGE_JSON, indent=2, ensure_ascii=False) + "\n").encode("utf-8"), 0o644)
        for src, dst, mode in FILES:
            path = ROOT / src
            if not path.exists():
                raise SystemExit(f"missing {src}")
            add(dst, path.read_bytes(), mode)

    digest = hashlib.sha256(OUT.read_bytes()).hexdigest()
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")
    print(f"sha256 {digest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
