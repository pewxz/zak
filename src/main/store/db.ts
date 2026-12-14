import { join } from 'node:path'
import Database from 'better-sqlite3'

export type Db = Database.Database

/**
 * Schema migrations (CLAUDE.md §5), applied in order and tracked with `PRAGMA user_version`.
 * Only append: never edit a migration that has shipped.
 */
const MIGRATIONS: string[] = [
  // 1 — sidebar favorites. `favicon` is ours (not in §5): tiles without an emoji show it.
  `CREATE TABLE folders (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT,
     position INTEGER NOT NULL, collapsed INTEGER DEFAULT 0, created_at INTEGER
   );
   CREATE TABLE favorites (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL,
     emoji TEXT, favicon TEXT,
     folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
     position INTEGER NOT NULL, created_at INTEGER
   );`,
  // 2 — Étape 6: history (one row per URL; `favicon` is ours), session restore, per-site zoom and
  // permissions. The url index is unique so a visit is an upsert.
  `CREATE TABLE history (
     id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT, favicon TEXT,
     visited_at INTEGER NOT NULL, visit_count INTEGER DEFAULT 1
   );
   CREATE UNIQUE INDEX history_url ON history(url);
   CREATE INDEX history_visited_at ON history(visited_at);
   CREATE TABLE tab_sessions (
     window_id TEXT, tab_index INTEGER, url TEXT, title TEXT, pinned INTEGER, active INTEGER
   );
   CREATE TABLE site_zoom (host TEXT PRIMARY KEY, level REAL NOT NULL);
   CREATE TABLE site_permissions (
     origin TEXT NOT NULL, permission TEXT NOT NULL, granted INTEGER NOT NULL,
     PRIMARY KEY (origin, permission)
   );`,
  // 3 — saved passwords (encrypted with the OS keychain: safeStorage), and sites never to save for.
  `CREATE TABLE passwords (
     id TEXT PRIMARY KEY, origin TEXT NOT NULL, username TEXT NOT NULL, password BLOB NOT NULL,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, used_at INTEGER
   );
   CREATE UNIQUE INDEX passwords_login ON passwords(origin, username);
   CREATE TABLE password_never (origin TEXT PRIMARY KEY);`,
  // 4 — tab groups in the saved session.
  `ALTER TABLE tab_sessions ADD COLUMN group_id TEXT;
   ALTER TABLE tab_sessions ADD COLUMN group_name TEXT;
   ALTER TABLE tab_sessions ADD COLUMN group_color TEXT;
   ALTER TABLE tab_sessions ADD COLUMN group_collapsed INTEGER;`,
  // 5 — split views (two tabs side by side) in the saved session.
  `ALTER TABLE tab_sessions ADD COLUMN split_id TEXT;
   ALTER TABLE tab_sessions ADD COLUMN split_ratio REAL;`,
  // 6 — download history (zak://downloads). Private windows never write here.
  `CREATE TABLE downloads (
     id TEXT PRIMARY KEY, url TEXT NOT NULL, filename TEXT NOT NULL, path TEXT NOT NULL,
     state TEXT NOT NULL, received_bytes INTEGER NOT NULL DEFAULT 0, total_bytes INTEGER NOT NULL DEFAULT 0,
     started_at INTEGER NOT NULL, ended_at INTEGER
   );
   CREATE INDEX downloads_started_at ON downloads(started_at);`,
  // 7 — the root favorites in rows (the mosaic goes to the next line where you want).
  `ALTER TABLE favorites ADD COLUMN row INTEGER NOT NULL DEFAULT 0;`,
  // 8 — a favorite's own image (data: URL), shown instead of its emoji or the site's icon.
  `ALTER TABLE favorites ADD COLUMN image TEXT;`,
  // 9 — « Couleurs » (§6.8): the eyedropper's colors (one row per color: picking it again brings it
  // back to the top), and the brand kits read from sites, in folders, with a comment.
  `CREATE TABLE colors (
     id TEXT PRIMARY KEY, hex TEXT NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '',
     source_url TEXT, source_title TEXT, picked_at INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX colors_hex ON colors(hex);
   CREATE TABLE brand_folders (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT, position INTEGER NOT NULL, created_at INTEGER
   );
   CREATE TABLE brand_kits (
     id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, host TEXT NOT NULL,
     folder_id TEXT REFERENCES brand_folders(id) ON DELETE SET NULL,
     comment TEXT NOT NULL DEFAULT '', data TEXT NOT NULL, preview TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   );`,
  // 10 — screen recordings (zak://recordings).
  `CREATE TABLE recordings (
     id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL,
     duration INTEGER NOT NULL DEFAULT 0, thumbnail TEXT
   );`,
  // 11 — a recording shared by a link (hellozak.com/v/<share_id>), and its views as last read.
  `ALTER TABLE recordings ADD COLUMN share_id TEXT;
   ALTER TABLE recordings ADD COLUMN share_link TEXT;
   ALTER TABLE recordings ADD COLUMN share_views INTEGER NOT NULL DEFAULT 0;`,
  // 12 — lookups by favorite container or URL, and ordered tabs for a saved window.
  `CREATE INDEX IF NOT EXISTS favorites_folder_id ON favorites(folder_id);
   CREATE INDEX IF NOT EXISTS favorites_url ON favorites(url);
   CREATE INDEX IF NOT EXISTS tab_sessions_window ON tab_sessions(window_id, tab_index);`,
  // 13 — AI assistant sidebar: provider API keys (encrypted with the OS keychain: safeStorage), and
  // the conversations of normal windows (private windows keep theirs in memory only).
  `CREATE TABLE ai_provider_keys (
     provider_id TEXT PRIMARY KEY, api_key BLOB NOT NULL, hint TEXT, updated_at INTEGER NOT NULL
   );
   CREATE TABLE ai_conversations (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, provider_id TEXT NOT NULL, model TEXT NOT NULL,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   );
   CREATE TABLE ai_messages (
     id TEXT PRIMARY KEY,
     conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
     role TEXT NOT NULL, content TEXT NOT NULL, reasoning TEXT,
     context_tabs TEXT NOT NULL DEFAULT '[]', provider_id TEXT, model TEXT,
     status TEXT NOT NULL DEFAULT 'done', error TEXT, created_at INTEGER NOT NULL
   );
   CREATE INDEX ai_messages_conv_created ON ai_messages(conversation_id, created_at);
   CREATE INDEX ai_conversations_updated ON ai_conversations(updated_at DESC);`,
  // 14 — an AI key is bound to the origin it was saved for (Ollama / custom server): moved to
  // another address, it is not sent there.
  `ALTER TABLE ai_provider_keys ADD COLUMN base_origin TEXT;`,
  // 15 — « Contrôler l'onglet »: the steps the assistant took in the tab for an answer (JSON).
  `ALTER TABLE ai_messages ADD COLUMN actions TEXT;`
]

export function openDatabase(dir: string): Db {
  const db = new Database(join(dir, 'zak.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}

/** In-memory database for unit tests. */
export function openMemoryDatabase(): Db {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}

function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version]!)
      db.pragma(`user_version = ${version + 1}`)
    })()
  }
}
