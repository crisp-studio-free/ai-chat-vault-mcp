export type MessageRole = 'user' | 'assistant';

export interface VaultMessage {
  id: string;
  role: MessageRole;
  content: string;
}

/** How a conversation was read: the extension's backup JSON, a single record JSON, or an Obsidian note. */
export type ChatSourceKind = 'backup' | 'record' | 'obsidian';

/**
 * One conversation in the vault, normalized to the AI Chat Vault record shape:
 * { id, url, platform, title, messages: [{id, role, content}], warnings, createdAt, savedAt, schemaVersion: 1 }
 */
export interface VaultChat {
  id: string;
  url: string;
  platform: string;
  title: string;
  messages: VaultMessage[];
  warnings: string[];
  createdAt: string | null;
  savedAt: string | null;
  tags: string[];
  sourceKind: ChatSourceKind;
  sourceFile: string;
  sourceMember?: string;
  schemaVersion: 1;
}

/** Precomputed search data for one conversation. */
export interface IndexedChat {
  chat: VaultChat;
  normalizedTitle: string;
  normalizedBodies: string[];
  /** normalizedTitle + ' ' + every normalized message body */
  haystack: string;
  dedupeKey: string;
  characterCount: number;
}

export interface VaultSourceInfo {
  path: string;
  kind: 'json-backup' | 'json-record' | 'obsidian' | 'zip' | 'unreadable';
  chats: number;
  bytes: number;
  modifiedAt: string | null;
  error?: string;
}

export interface VaultIndex {
  /** Chats sorted by savedAt (newest first), then title. */
  chats: VaultChat[];
  indexed: IndexedChat[];
  byId: Map<string, IndexedChat>;
  sources: VaultSourceInfo[];
  directories: string[];
  warnings: string[];
  builtAt: number;
}
