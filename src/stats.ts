import type { VaultIndex } from './types.js';

export interface PlatformStat {
  platform: string;
  conversations: number;
  messages: number;
  characters: number;
}

export interface TagStat {
  tag: string;
  conversations: number;
}

export interface VaultStats {
  conversations: number;
  messages: number;
  characters: number;
  platforms: PlatformStat[];
  first_saved_at: string | null;
  last_saved_at: string | null;
  tags: TagStat[];
  sources: { path: string; kind: string; conversations: number; bytes: number; modified_at: string | null }[];
  directories: string[];
  warnings: string[];
}

export function computeStats(index: VaultIndex): VaultStats {
  const platforms = new Map<string, PlatformStat>();
  const tags = new Map<string, number>();
  let messages = 0;
  let characters = 0;
  let first: string | null = null;
  let last: string | null = null;

  for (const ic of index.indexed) {
    const chat = ic.chat;
    messages += chat.messages.length;
    characters += ic.characterCount;

    const p = platforms.get(chat.platform) ?? { platform: chat.platform, conversations: 0, messages: 0, characters: 0 };
    p.conversations += 1;
    p.messages += chat.messages.length;
    p.characters += ic.characterCount;
    platforms.set(chat.platform, p);

    for (const tag of chat.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1);

    if (chat.savedAt) {
      if (!first || chat.savedAt < first) first = chat.savedAt;
      if (!last || chat.savedAt > last) last = chat.savedAt;
    }
  }

  return {
    conversations: index.chats.length,
    messages,
    characters,
    platforms: [...platforms.values()].sort((a, b) => b.conversations - a.conversations || a.platform.localeCompare(b.platform)),
    first_saved_at: first,
    last_saved_at: last,
    tags: [...tags.entries()]
      .map(([tag, conversations]) => ({ tag, conversations }))
      .sort((a, b) => b.conversations - a.conversations || a.tag.localeCompare(b.tag)),
    sources: index.sources.map((s) => ({
      path: s.path,
      kind: s.kind,
      conversations: s.chats,
      bytes: s.bytes,
      modified_at: s.modifiedAt,
    })),
    directories: index.directories,
    warnings: index.warnings,
  };
}
