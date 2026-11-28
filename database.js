import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database(path.join(__dirname, 'database.sqlite'));

// Mod logs table
db.exec(`
    CREATE TABLE IF NOT EXISTS mod_logs (
                                            id INTEGER PRIMARY KEY AUTOINCREMENT,
                                            guild_id TEXT NOT NULL,
                                            user_id TEXT NOT NULL,
                                            moderator_id TEXT NOT NULL,
                                            action TEXT NOT NULL,
                                            reason TEXT,
                                            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
`);

// Custom embed table
db.exec(`
    CREATE TABLE IF NOT EXISTS custom_embeds (
                                                 guild_id TEXT,
                                                 name TEXT,
                                                 title TEXT,
                                                 description TEXT,
                                                 color INTEGER,
                                                 author TEXT,
                                                 PRIMARY KEY (guild_id, name)
        )
`);

// User levels table
db.exec(`
    CREATE TABLE IF NOT EXISTS user_levels (
                                               guild_id TEXT,
                                               user_id TEXT,
                                               xp INTEGER DEFAULT 0,
                                               level INTEGER DEFAULT 0,
                                               PRIMARY KEY (guild_id, user_id)
        )
`);

// Ticket configuration
db.exec(`
    CREATE TABLE IF NOT EXISTS ticket_settings (
                                                   guild_id TEXT PRIMARY KEY,
                                                   log_channel_id TEXT NOT NULL,
                                                   panel_channel_id TEXT,
                                                   updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
`);

// Ticket records
db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
                                           id INTEGER PRIMARY KEY AUTOINCREMENT,
                                           guild_id TEXT NOT NULL,
                                           user_id TEXT NOT NULL,
                                           thread_id TEXT NOT NULL UNIQUE,
                                           log_channel_id TEXT NOT NULL,
                                           status TEXT NOT NULL DEFAULT 'open'
                                           CHECK (status IN ('open', 'closed')),
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        closed_at DATETIME,
        closed_by TEXT
        )
`);

// Prevent duplicate open tickets per user per server
db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_ticket_per_user
        ON tickets (guild_id, user_id)
        WHERE status = 'open'
`);

// Ticket lookup index
db.exec(`
    CREATE INDEX IF NOT EXISTS tickets_guild_created
        ON tickets (guild_id, created_at DESC)
`);

export default db;