const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 3 * 1024 * 1024
});
const PORT = process.env.PORT || 3000;

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const ACCOUNTS_BACKUP_FILE = path.join(DATA_DIR, 'accounts.autobak.json');
const MAX_AVATAR_BYTES = 256 * 1024;
const MAX_ADMIN_LOGS = 300;
const MAX_BATTLE_LOGS = 300;
const MAX_MATCH_HISTORY = 50;
const MAX_TOKEN_TRANSACTIONS = 1000;
const MAX_EVENT_MATCHES = 300;
const MAX_EVENT_WAGER = 250000;
const DEFAULT_EVENT_NAME = 'Đen Trắng Trong Tách Trà Có Trăng Và Sao';
const PASSWORD_MIN_LENGTH = 4;
const PASSWORD_MAX_LENGTH = 12;
const USE_POSTGRES = !!process.env.DATABASE_URL;
let pgPool = null;
let postgresSaveTimer = null;
let postgresSaving = false;
let postgresSaveAgain = false;

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const rooms = new Map();
let db = null;

function defaultSettings() {
  return {
    leaderboardPublic: true,
    matchLogPublic: true,
    eventEnabled: false,
    eventName: DEFAULT_EVENT_NAME,
    eventStartAt: '',
    eventEndAt: '',
    eventMaxBet: MAX_EVENT_WAGER,
    seasonFund: 0
  };
}

function normalizeSettings(settings) {
  const defaults = defaultSettings();
  const source = settings && typeof settings === 'object' ? settings : {};
  const rawMaxBet = Number(source.eventMaxBet);
  const rawFund = Number(source.seasonFund);
  return {
    leaderboardPublic: typeof source.leaderboardPublic === 'boolean' ? source.leaderboardPublic : defaults.leaderboardPublic,
    matchLogPublic: typeof source.matchLogPublic === 'boolean' ? source.matchLogPublic : defaults.matchLogPublic,
    eventEnabled: typeof source.eventEnabled === 'boolean' ? source.eventEnabled : defaults.eventEnabled,
    eventName: (() => {
      const cleaned = cleanText(source.eventName || '', 60);
      if (!cleaned || ['Đen Trắng Event', 'Đen Trắng'].includes(cleaned)) return defaults.eventName;
      return cleaned;
    })(),
    eventStartAt: cleanText(source.eventStartAt || '', 40),
    eventEndAt: cleanText(source.eventEndAt || '', 40),
    eventMaxBet: Number.isInteger(rawMaxBet) ? Math.max(1, Math.min(rawMaxBet, MAX_EVENT_WAGER)) : defaults.eventMaxBet,
    seasonFund: Number.isSafeInteger(rawFund) ? Math.max(0, rawFund) : defaults.seasonFund
  };
}

function appSettings() {
  db.settings = normalizeSettings(db.settings);
  return db.settings;
}


async function initDb() {
  if (!USE_POSTGRES) return loadDb();
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  return loadDbFromPostgres();
}

async function ensurePostgresSchema() {
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin BOOLEAN DEFAULT FALSE,
      is_vip BOOLEAN DEFAULT FALSE,
      is_staff BOOLEAN DEFAULT FALSE,
      is_manager BOOLEAN DEFAULT FALSE,
      is_tea_black_white BOOLEAN DEFAULT FALSE,
      token_balance BIGINT DEFAULT 0,
      is_locked BOOLEAN DEFAULT FALSE,
      lock_reason TEXT DEFAULT '',
      locked_at TEXT DEFAULT '',
      locked_by TEXT DEFAULT '',
      locked_ip TEXT DEFAULT '',
      avatar TEXT DEFAULT '',
      current_win_streak INTEGER DEFAULT 0,
      best_win_streak INTEGER DEFAULT 0,
      last_ip TEXT DEFAULT '',
      ip_history JSONB DEFAULT '[]'::jsonb,
      recent_games JSONB DEFAULT '[]'::jsonb,
      match_history JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      last_used_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS battle_logs (
      id TEXT PRIMARY KEY,
      room_code TEXT,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS admin_logs (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ip_warnings (
      id TEXT PRIMARY KEY,
      ip TEXT NOT NULL,
      accounts JSONB NOT NULL,
      data JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS token_transactions (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS event_matches (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  const alters = [
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_staff BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_manager BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_tea_black_white BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS token_balance BIGINT DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS lock_reason TEXT DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_at TEXT DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_by TEXT DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_ip TEXT DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS ip_history JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS recent_games JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS match_history JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`,
    `ALTER TABLE ip_warnings ADD COLUMN IF NOT EXISTS data JSONB DEFAULT '{}'::jsonb`,
    `ALTER TABLE ip_warnings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`
  ];
  for (const sql of alters) await pgPool.query(sql);
}

function asArrayJson(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  return [];
}

function isoFromDb(value) {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function userFromRow(row) {
  const user = {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    salt: row.salt,
    passwordHash: row.password_hash,
    isAdmin: !!row.is_admin,
    isVip: !!row.is_vip,
    isStaff: !!row.is_staff,
    isManager: !!row.is_manager,
    isTeaBlackWhite: !!row.is_tea_black_white,
    tokenBalance: Number(row.token_balance || 0),
    isLocked: !!row.is_locked,
    lockReason: row.lock_reason || '',
    lockedAt: row.locked_at || '',
    lockedBy: row.locked_by || '',
    lockedIp: row.locked_ip || '',
    avatar: row.avatar || '',
    currentWinStreak: Number(row.current_win_streak || 0),
    bestWinStreak: Number(row.best_win_streak || 0),
    lastIp: row.last_ip || '',
    ipHistory: asArrayJson(row.ip_history),
    recentGames: asArrayJson(row.recent_games),
    matchHistory: asArrayJson(row.match_history),
    createdAt: isoFromDb(row.created_at)
  };
  return ensureUserFields(user);
}

function sessionFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    createdAt: isoFromDb(row.created_at),
    lastUsedAt: isoFromDb(row.last_used_at)
  };
}

async function loadDbFromPostgres() {
  await ensurePostgresSchema();

  let users = (await pgPool.query('SELECT * FROM users ORDER BY created_at ASC')).rows.map(userFromRow);
  let sessions = (await pgPool.query('SELECT * FROM sessions ORDER BY created_at ASC')).rows.map(sessionFromRow);
  let adminLogs = (await pgPool.query('SELECT data FROM admin_logs ORDER BY created_at ASC LIMIT $1', [MAX_ADMIN_LOGS])).rows.map(r => r.data).filter(Boolean);
  let battleLogs = (await pgPool.query('SELECT data FROM battle_logs ORDER BY created_at ASC LIMIT $1', [MAX_BATTLE_LOGS])).rows.map(r => r.data).filter(Boolean);
  let fraudAlerts = (await pgPool.query('SELECT data, accounts, ip, id, created_at FROM ip_warnings ORDER BY created_at ASC LIMIT 100')).rows.map((r) => {
    if (r.data && typeof r.data === 'object' && Object.keys(r.data).length) return r.data;
    return { id: r.id, at: isoFromDb(r.created_at), ip: r.ip, accounts: r.accounts || [] };
  }).filter(Boolean);
  let tokenTransactions = (await pgPool.query('SELECT data FROM token_transactions ORDER BY created_at ASC LIMIT $1', [MAX_TOKEN_TRANSACTIONS])).rows.map(r => r.data).filter(Boolean);
  let eventMatches = (await pgPool.query('SELECT data FROM event_matches ORDER BY created_at ASC LIMIT $1', [MAX_EVENT_MATCHES])).rows.map(r => r.data).filter(Boolean);

  const settingsRow = await pgPool.query("SELECT value FROM app_settings WHERE key = 'settings' LIMIT 1");
  const settings = normalizeSettings(settingsRow.rows[0]?.value);

  // Nếu database mới trống nhưng trong project còn file accounts.json/db.json, tự nhập một lần.
  if (!users.length) {
    const fileDb = loadDb();
    users = Array.isArray(fileDb.users) ? fileDb.users : [];
    sessions = Array.isArray(fileDb.sessions) ? fileDb.sessions : [];
    adminLogs = Array.isArray(fileDb.adminLogs) ? fileDb.adminLogs : adminLogs;
    battleLogs = Array.isArray(fileDb.battleLogs) ? fileDb.battleLogs : battleLogs;
    fraudAlerts = Array.isArray(fileDb.fraudAlerts) ? fileDb.fraudAlerts : fraudAlerts;
    if (users.length) {
      const imported = {
        users,
        sessions,
        adminLogs,
        battleLogs,
        fraudAlerts,
        tokenTransactions: Array.isArray(fileDb.tokenTransactions) ? fileDb.tokenTransactions : tokenTransactions,
        eventMatches: Array.isArray(fileDb.eventMatches) ? fileDb.eventMatches : eventMatches,
        settings: normalizeSettings(fileDb.settings)
      };
      migrateDb(imported);
      await saveDbToPostgres(imported);
      console.log(`Đã nhập ${users.length} tài khoản từ file JSON cũ sang Neon.`);
      return imported;
    }
  }

  const data = { users, sessions, adminLogs, battleLogs, fraudAlerts, tokenTransactions, eventMatches, settings };
  if (!data.users.some(u => u && u.isAdmin)) {
    const adminUsername = process.env.ADMIN_USERNAME || 'admin';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    const adminDisplayName = process.env.ADMIN_DISPLAY_NAME || 'Admin';
    data.users.push(makeUser(adminUsername, adminPassword, adminDisplayName, true));
    console.log(`Đã tạo admin mặc định trong Neon: ${adminUsername} / ${adminPassword}`);
  }
  migrateDb(data);
  await saveDbToPostgres(data);
  console.log(`Đã kết nối Neon database. Đã tải ${data.users.length} tài khoản.`);
  return data;
}

function schedulePostgresSave() {
  if (!USE_POSTGRES || !pgPool || !db) return;
  if (postgresSaveTimer) clearTimeout(postgresSaveTimer);
  postgresSaveTimer = setTimeout(() => {
    postgresSaveTimer = null;
    flushPostgresSave();
  }, 150);
}

async function flushPostgresSave() {
  if (!USE_POSTGRES || !pgPool || !db) return;
  if (postgresSaving) {
    postgresSaveAgain = true;
    return;
  }
  postgresSaving = true;
  try {
    await saveDbToPostgres(db);
  } catch (err) {
    console.error('Không lưu được dữ liệu lên Neon:', err);
  } finally {
    postgresSaving = false;
    if (postgresSaveAgain) {
      postgresSaveAgain = false;
      schedulePostgresSave();
    }
  }
}

async function saveDbToPostgres(data) {
  if (!pgPool) return;
  migrateDb(data);
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    const users = Array.isArray(data.users) ? data.users : [];
    const userIds = users.map(u => u.id);
    if (userIds.length) await client.query('DELETE FROM users WHERE NOT (id = ANY($1::text[]))', [userIds]);
    else await client.query('DELETE FROM users');

    for (const user of users) {
      ensureUserFields(user);
      await client.query(`
        INSERT INTO users (
          id, username, display_name, salt, password_hash, is_admin, is_vip, is_staff, is_manager, is_tea_black_white,
          token_balance, is_locked, lock_reason, locked_at, locked_by, locked_ip, avatar,
          current_win_streak, best_win_streak, last_ip, ip_history, recent_games, match_history, created_at, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb,$23::jsonb,$24,NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username,
          display_name = EXCLUDED.display_name,
          salt = EXCLUDED.salt,
          password_hash = EXCLUDED.password_hash,
          is_admin = EXCLUDED.is_admin,
          is_vip = EXCLUDED.is_vip,
          is_staff = EXCLUDED.is_staff,
          is_manager = EXCLUDED.is_manager,
          is_tea_black_white = EXCLUDED.is_tea_black_white,
          token_balance = EXCLUDED.token_balance,
          is_locked = EXCLUDED.is_locked,
          lock_reason = EXCLUDED.lock_reason,
          locked_at = EXCLUDED.locked_at,
          locked_by = EXCLUDED.locked_by,
          locked_ip = EXCLUDED.locked_ip,
          avatar = EXCLUDED.avatar,
          current_win_streak = EXCLUDED.current_win_streak,
          best_win_streak = EXCLUDED.best_win_streak,
          last_ip = EXCLUDED.last_ip,
          ip_history = EXCLUDED.ip_history,
          recent_games = EXCLUDED.recent_games,
          match_history = EXCLUDED.match_history,
          updated_at = NOW()
      `, [
        user.id,
        user.username,
        user.displayName || user.username,
        user.salt,
        user.passwordHash,
        !!user.isAdmin,
        !!user.isVip,
        !!user.isStaff,
        !!user.isManager,
        !!user.isTeaBlackWhite,
        Number(user.tokenBalance || 0),
        !!user.isLocked,
        user.lockReason || '',
        user.lockedAt || '',
        user.lockedBy || '',
        user.lockedIp || '',
        user.avatar || '',
        Number(user.currentWinStreak || 0),
        Number(user.bestWinStreak || 0),
        user.lastIp || '',
        JSON.stringify(user.ipHistory || []),
        JSON.stringify(user.recentGames || []),
        JSON.stringify(user.matchHistory || []),
        user.createdAt || new Date().toISOString()
      ]);
    }

    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    const sessionIds = sessions.map(s => s.id);
    if (sessionIds.length) await client.query('DELETE FROM sessions WHERE NOT (id = ANY($1::text[]))', [sessionIds]);
    else await client.query('DELETE FROM sessions');

    for (const session of sessions) {
      if (!session?.id || !session.userId || !session.tokenHash) continue;
      await client.query(`
        INSERT INTO sessions (id, user_id, token_hash, created_at, last_used_at)
        VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (id) DO UPDATE SET
          user_id = EXCLUDED.user_id,
          token_hash = EXCLUDED.token_hash,
          last_used_at = EXCLUDED.last_used_at
      `, [session.id, session.userId, session.tokenHash, session.createdAt || new Date().toISOString(), session.lastUsedAt || new Date().toISOString()]);
    }

    await client.query(`
      INSERT INTO app_settings (key, value)
      VALUES ('settings', $1::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `, [JSON.stringify(normalizeSettings(data.settings))]);

    await client.query('DELETE FROM admin_logs');
    for (const entry of (Array.isArray(data.adminLogs) ? data.adminLogs.slice(-MAX_ADMIN_LOGS) : [])) {
      await client.query('INSERT INTO admin_logs (id, data, created_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data', [entry.id || crypto.randomUUID(), JSON.stringify(entry), entry.at || new Date().toISOString()]);
    }

    await client.query('DELETE FROM battle_logs');
    for (const entry of (Array.isArray(data.battleLogs) ? data.battleLogs.slice(-MAX_BATTLE_LOGS) : [])) {
      await client.query('INSERT INTO battle_logs (id, room_code, data, created_at) VALUES ($1,$2,$3::jsonb,$4) ON CONFLICT (id) DO UPDATE SET room_code = EXCLUDED.room_code, data = EXCLUDED.data', [entry.id || crypto.randomUUID(), entry.roomCode || '', JSON.stringify(entry), entry.at || new Date().toISOString()]);
    }

    await client.query('DELETE FROM ip_warnings');
    for (const alert of (Array.isArray(data.fraudAlerts) ? data.fraudAlerts.slice(-100) : [])) {
      await client.query(`
        INSERT INTO ip_warnings (id, ip, accounts, data, created_at, updated_at)
        VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,NOW())
        ON CONFLICT (id) DO UPDATE SET ip = EXCLUDED.ip, accounts = EXCLUDED.accounts, data = EXCLUDED.data, updated_at = NOW()
      `, [alert.id || crypto.randomUUID(), alert.ip || '', JSON.stringify(alert.accounts || []), JSON.stringify(alert), alert.at || new Date().toISOString()]);
    }

    await client.query('DELETE FROM token_transactions');
    for (const entry of (Array.isArray(data.tokenTransactions) ? data.tokenTransactions.slice(-MAX_TOKEN_TRANSACTIONS) : [])) {
      await client.query('INSERT INTO token_transactions (id, data, created_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data', [entry.id || crypto.randomUUID(), JSON.stringify(entry), entry.at || new Date().toISOString()]);
    }

    await client.query('DELETE FROM event_matches');
    for (const match of (Array.isArray(data.eventMatches) ? data.eventMatches.slice(-MAX_EVENT_MATCHES) : [])) {
      await client.query('INSERT INTO event_matches (id, data, created_at, updated_at) VALUES ($1,$2::jsonb,$3,NOW()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()', [match.id || crypto.randomUUID(), JSON.stringify(match), match.createdAt || match.at || new Date().toISOString()]);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function shutdown() {
  try {
    if (postgresSaveTimer) clearTimeout(postgresSaveTimer);
    if (USE_POSTGRES && pgPool && db) await saveDbToPostgres(db);
    if (pgPool) await pgPool.end();
  } catch (err) {
    console.error('Lỗi khi lưu dữ liệu trước khi tắt server:', err);
  }
}

process.on('SIGTERM', async () => {
  await shutdown();
  process.exit(0);
});

process.on('SIGINT', async () => {
  await shutdown();
  process.exit(0);
});

function loadDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const legacyDb = readJsonFile(DB_FILE, null);
  const appData = {
    adminLogs: Array.isArray(legacyDb?.adminLogs) ? legacyDb.adminLogs : [],
    battleLogs: Array.isArray(legacyDb?.battleLogs) ? legacyDb.battleLogs : [],
    fraudAlerts: Array.isArray(legacyDb?.fraudAlerts) ? legacyDb.fraudAlerts : [],
    settings: normalizeSettings(legacyDb?.settings)
  };

  // Tài khoản + điểm người chơi được tách riêng trong data/accounts.json.
  // Khi nâng cấp code, chỉ cần giữ file này là hồ sơ, avatar, chuỗi thắng,
  // lịch sử 10 ván gần nhất và session đăng nhập sẽ được giữ lại.
  let accountData = loadAccountsData(legacyDb);

  if (!Array.isArray(accountData.users)) accountData.users = [];
  if (!Array.isArray(accountData.sessions)) accountData.sessions = [];

  if (!accountData.users.some(u => u && u.isAdmin)) {
    const adminUsername = process.env.ADMIN_USERNAME || 'admin';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    const adminDisplayName = process.env.ADMIN_DISPLAY_NAME || 'Admin';
    accountData.users.push(makeUser(adminUsername, adminPassword, adminDisplayName, true));
    console.log(`Đã tạo admin mặc định: ${adminUsername} / ${adminPassword}`);
  }

  const merged = {
    ...appData,
    users: accountData.users,
    sessions: accountData.sessions
  };

  migrateDb(merged);
  saveDbObject(merged);
  return merged;
}

function loadAccountsData(legacyDb) {
  const main = readJsonFile(ACCOUNTS_FILE, null);
  if (main && typeof main === 'object' && Array.isArray(main.users)) return main;

  const backup = readJsonFile(ACCOUNTS_BACKUP_FILE, null);
  if (backup && typeof backup === 'object' && Array.isArray(backup.users)) {
    console.warn('accounts.json lỗi hoặc trống, đã dùng accounts.autobak.json để khôi phục tạm thời.');
    return backup;
  }

  return {
    users: Array.isArray(legacyDb?.users) ? legacyDb.users : [],
    sessions: Array.isArray(legacyDb?.sessions) ? legacyDb.sessions : []
  };
}

function readJsonFile(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`Không đọc được ${path.relative(__dirname, file)}:`, err);
    return fallback;
  }
}

function saveDb() {
  if (USE_POSTGRES) {
    schedulePostgresSave();
    return;
  }
  saveDbObject(db);
}

function saveDbObject(data) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const now = new Date().toISOString();

  const users = Array.isArray(data.users) ? data.users : [];
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  const accountData = {
    version: 1,
    updatedAt: now,
    users,
    sessions
  };

  const appData = {
    version: 1,
    updatedAt: now,
    adminLogs: Array.isArray(data.adminLogs) ? data.adminLogs.slice(-MAX_ADMIN_LOGS) : [],
    battleLogs: Array.isArray(data.battleLogs) ? data.battleLogs.slice(-MAX_BATTLE_LOGS) : [],
    fraudAlerts: Array.isArray(data.fraudAlerts) ? data.fraudAlerts.slice(-100) : [],
    settings: normalizeSettings(data.settings)
  };

  // Chặn lỗi nguy hiểm: nếu dữ liệu tài khoản bất thường thì không ghi đè file cũ.
  if (!users.length || !users.some(u => u && u.isAdmin)) {
    console.error('Từ chối ghi accounts.json vì dữ liệu tài khoản không hợp lệ hoặc thiếu admin.');
    writeJsonAtomic(DB_FILE, appData);
    return;
  }

  writeJsonAtomic(ACCOUNTS_FILE, accountData, ACCOUNTS_BACKUP_FILE);
  writeJsonAtomic(DB_FILE, appData);
}

function writeJsonAtomic(file, data, backupFile = '') {
  const tmp = `${file}.tmp`;
  if (backupFile && fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, backupFile);
    } catch (err) {
      console.error(`Không tạo được autobackup cho ${path.relative(__dirname, file)}:`, err);
    }
  }
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}


function buildAccountsBackup() {
  const accountData = USE_POSTGRES ? {
    version: 1,
    updatedAt: new Date().toISOString(),
    users: Array.isArray(db.users) ? db.users : [],
    sessions: Array.isArray(db.sessions) ? db.sessions : []
  } : (readJsonFile(ACCOUNTS_FILE, null) || {
    version: 1,
    updatedAt: new Date().toISOString(),
    users: Array.isArray(db.users) ? db.users : [],
    sessions: Array.isArray(db.sessions) ? db.sessions : []
  });
  return {
    app: 'den-trang-ii-online',
    backupType: 'accounts',
    version: 2,
    exportedAt: new Date().toISOString(),
    accounts: {
      version: accountData.version || 1,
      updatedAt: accountData.updatedAt || new Date().toISOString(),
      users: Array.isArray(accountData.users) ? accountData.users.map((u) => { const clean = { ...u }; delete clean.background; return clean; }) : [],
      sessions: Array.isArray(accountData.sessions) ? accountData.sessions : [],
      settings: normalizeSettings(db.settings),
      tokenTransactions: Array.isArray(db.tokenTransactions) ? db.tokenTransactions.slice(-MAX_TOKEN_TRANSACTIONS) : [],
      eventMatches: Array.isArray(db.eventMatches) ? db.eventMatches.slice(-MAX_EVENT_MATCHES) : []
    }
  };
}

function normalizeImportedAccounts(raw) {
  const source = raw?.accounts && typeof raw.accounts === 'object'
    ? raw.accounts
    : raw?.data && typeof raw.data === 'object'
      ? raw.data
      : raw;

  if (!source || typeof source !== 'object' || !Array.isArray(source.users)) {
    throw new Error('File backup không hợp lệ. File cần có danh sách users.');
  }

  const users = source.users.map((u) => ({ ...u }));
  const sessions = Array.isArray(source.sessions) ? source.sessions.map((s) => ({ ...s })) : [];
  const ids = new Set();
  const usernames = new Set();

  for (const user of users) {
    if (!user || typeof user !== 'object') throw new Error('File backup có dữ liệu tài khoản bị lỗi.');
    if (!user.id) user.id = crypto.randomUUID();
    if (ids.has(user.id)) throw new Error('File backup có tài khoản bị trùng ID.');
    ids.add(user.id);

    user.username = normalizeUsername(user.username);
    if (user.username.length < 3) throw new Error('File backup có username không hợp lệ.');
    if (usernames.has(user.username)) throw new Error(`File backup có username bị trùng: ${user.username}`);
    usernames.add(user.username);

    if (!user.salt || !user.passwordHash) throw new Error(`Tài khoản @${user.username} thiếu dữ liệu mật khẩu đã mã hóa.`);
    ensureUserFields(user);
  }

  if (!users.some(u => u.isAdmin)) {
    throw new Error('File backup không có tài khoản admin. Từ chối khôi phục để tránh khóa bạn khỏi trang quản trị.');
  }

  const validUserIds = new Set(users.map(u => u.id));
  const cleanedSessions = sessions
    .filter(s => s && typeof s === 'object' && validUserIds.has(s.userId) && s.tokenHash)
    .slice(-500)
    .map(s => ({
      id: s.id || crypto.randomUUID(),
      userId: s.userId,
      tokenHash: cleanText(s.tokenHash, 128),
      createdAt: s.createdAt || new Date().toISOString(),
      lastUsedAt: s.lastUsedAt || new Date().toISOString()
    }));

  return {
    users,
    sessions: cleanedSessions,
    settings: normalizeSettings(source.settings || raw?.settings),
    tokenTransactions: Array.isArray(source.tokenTransactions) ? source.tokenTransactions.slice(-MAX_TOKEN_TRANSACTIONS) : [],
    eventMatches: Array.isArray(source.eventMatches) ? source.eventMatches.slice(-MAX_EVENT_MATCHES) : []
  };
}

function closeAllRoomsForRestore(message) {
  Array.from(rooms.values()).forEach((room) => closeRoom(room, message));
}

function migrateDb(data) {
  if (!Array.isArray(data.users)) data.users = [];
  if (!Array.isArray(data.adminLogs)) data.adminLogs = [];
  if (!Array.isArray(data.sessions)) data.sessions = [];
  if (!Array.isArray(data.battleLogs)) data.battleLogs = [];
  if (!Array.isArray(data.fraudAlerts)) data.fraudAlerts = [];
  if (!Array.isArray(data.tokenTransactions)) data.tokenTransactions = [];
  if (!Array.isArray(data.eventMatches)) data.eventMatches = [];
  data.tokenTransactions = data.tokenTransactions.slice(-MAX_TOKEN_TRANSACTIONS);
  data.eventMatches = data.eventMatches.slice(-MAX_EVENT_MATCHES);
  data.settings = normalizeSettings(data.settings);
  for (const user of data.users) ensureUserFields(user);
}
function ensureUserFields(user) {
  if (!user) return user;
  if (!Array.isArray(user.recentGames)) user.recentGames = [];
  if (!Array.isArray(user.matchHistory)) user.matchHistory = [];
  if (!Number.isInteger(user.currentWinStreak)) user.currentWinStreak = 0;
  if (!Number.isInteger(user.bestWinStreak)) user.bestWinStreak = Math.max(0, user.currentWinStreak || 0);
  if (!Array.isArray(user.ipHistory)) user.ipHistory = [];
  if (typeof user.lastIp !== 'string') user.lastIp = '';
  if (typeof user.isVip !== 'boolean') user.isVip = false;
  if (typeof user.isStaff !== 'boolean') user.isStaff = false;
  if (typeof user.isManager !== 'boolean') user.isManager = false;
  if (typeof user.isTeaBlackWhite !== 'boolean') user.isTeaBlackWhite = false;
  const balance = Number(user.tokenBalance || 0);
  user.tokenBalance = Number.isSafeInteger(balance) ? Math.max(0, balance) : 0;
  if (typeof user.isLocked !== 'boolean') user.isLocked = false;
  if (typeof user.lockReason !== 'string') user.lockReason = '';
  if (typeof user.lockedAt !== 'string') user.lockedAt = '';
  if (typeof user.lockedBy !== 'string') user.lockedBy = '';
  if (typeof user.lockedIp !== 'string') user.lockedIp = '';
  user.avatar = clampStoredImage(user.avatar, MAX_AVATAR_BYTES);
  delete user.background;
  user.recentGames = pruneGameEntries(user.recentGames, 10);
  user.matchHistory = pruneGameEntries(user.matchHistory, MAX_MATCH_HISTORY);
  return user;
}

function clampStoredImage(value, maxBytes) {
  const img = String(value || '');
  if (!img) return '';
  if (!img.startsWith('data:image/')) return '';
  return Buffer.byteLength(img, 'utf8') <= maxBytes ? img : '';
}

function pruneGameEntries(entries, limit) {
  if (!Array.isArray(entries)) return [];
  return entries.slice(-limit).map((g) => {
    if (!g || typeof g !== 'object') return g;
    return {
      id: g.id || '',
      at: g.at || '',
      result: g.result || '',
      opponent: cleanText(g.opponent || '', 40),
      opponentUsername: cleanText(g.opponentUsername || '', 32),
      opponentType: 'user',
      roomCode: cleanText(g.roomCode || '', 12),
      score: cleanText(g.score || '', 12),
      finalScore: cleanText(g.finalScore || '', 12),
      rounds: Array.isArray(g.rounds) ? g.rounds.slice(0, 9).map(slimRoundForStorage) : []
    };
  });
}

function slimRoundForStorage(round) {
  if (!round || typeof round !== 'object') return round;
  return {
    round: Number(round.round || 0),
    firstSeat: Number.isInteger(round.firstSeat) ? round.firstSeat : null,
    winnerSeat: Number.isInteger(round.winnerSeat) ? round.winnerSeat : null,
    players: Array.isArray(round.players) ? round.players.map((p) => ({
      seat: Number.isInteger(p?.seat) ? p.seat : null,
      name: cleanText(p?.name || '', 40),
      bid: Number.isFinite(Number(p?.bid)) ? Number(p.bid) : null,
      color: cleanText(p?.color || '', 10),
      remaining: Number.isFinite(Number(p?.remaining)) ? Number(p.remaining) : null,
      tier: cleanText(p?.tier || '', 2),
      wins: Number.isFinite(Number(p?.wins)) ? Number(p.wins) : 0
    })) : []
  };
}

function makeUser(username, password, displayName, isAdmin = false, isVip = false, isStaff = false, isManager = false, isTeaBlackWhite = false) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    id: crypto.randomUUID(),
    username: normalizeUsername(username),
    displayName: cleanText(displayName || username, 24),
    salt,
    passwordHash: hashPassword(password, salt),
    isAdmin: !!isAdmin,
    isVip: !!isVip,
    isStaff: !!isStaff,
    isManager: !!isManager,
    isTeaBlackWhite: !!isTeaBlackWhite,
    tokenBalance: 0,
    isLocked: false,
    lockReason: '',
    lockedAt: '',
    lockedBy: '',
    lockedIp: '',
    avatar: '',
    recentGames: [],
    matchHistory: [],
    currentWinStreak: 0,
    bestWinStreak: 0,
    lastIp: '',
    ipHistory: [],
    createdAt: new Date().toISOString()
  };
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function verifyPassword(user, password) {
  const given = hashPassword(password, user.salt);
  const a = Buffer.from(given, 'hex');
  const b = Buffer.from(user.passwordHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function passwordValidationError(password, label = 'Mật khẩu') {
  const length = String(password || '').length;
  if (length < PASSWORD_MIN_LENGTH) return `${label} cần ít nhất ${PASSWORD_MIN_LENGTH} ký tự.`;
  if (length > PASSWORD_MAX_LENGTH) return `${label} tối đa ${PASSWORD_MAX_LENGTH} ký tự.`;
  return '';
}

function setUserPassword(user, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  user.salt = salt;
  user.passwordHash = hashPassword(password, salt);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function createSession(userId) {
  if (!Array.isArray(db.sessions)) db.sessions = [];
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions.push({
    id: crypto.randomUUID(),
    userId,
    tokenHash: hashToken(token),
    createdAt: new Date().toISOString(),
    lastUsedAt: new Date().toISOString()
  });

  // Giữ file db gọn: mỗi tài khoản tối đa 10 phiên đăng nhập gần nhất.
  const userSessions = db.sessions.filter(s => s.userId === userId);
  if (userSessions.length > 10) {
    const keep = new Set(userSessions.slice(-10).map(s => s.id));
    db.sessions = db.sessions.filter(s => s.userId !== userId || keep.has(s.id));
  }

  saveDb();
  return token;
}

function getUserBySessionToken(token) {
  if (!token || !Array.isArray(db.sessions)) return null;
  const tokenHash = hashToken(token);
  const session = db.sessions.find(s => s.tokenHash === tokenHash);
  if (!session) return null;
  const user = getUserById(session.userId);
  if (!user) {
    db.sessions = db.sessions.filter(s => s.tokenHash !== tokenHash);
    saveDb();
    return null;
  }
  session.lastUsedAt = new Date().toISOString();
  saveDb();
  return user;
}

function attachUserToSocket(socket, user) {
  socket.data.authType = 'user';
  socket.data.userId = user.id;
}

function normalizeUsername(username) {
  return String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '')
    .slice(0, 24);
}

function cleanText(value, max = 40) {
  return String(value || '').trim().replace(/[<>]/g, '').slice(0, max);
}

function getClientIp(socket) {
  const headers = socket?.handshake?.headers || {};
  const forwarded = headers['x-forwarded-for'] || headers['x-real-ip'] || headers['cf-connecting-ip'];
  let ip = '';
  if (Array.isArray(forwarded)) ip = forwarded[0] || '';
  else if (typeof forwarded === 'string') ip = forwarded.split(',')[0].trim();
  if (!ip) ip = socket?.handshake?.address || socket?.conn?.remoteAddress || '';
  return cleanText(ip.replace(/^::ffff:/, ''), 80) || 'unknown';
}

function recordIpForUser(user, socket) {
  if (!user) return;
  ensureUserFields(user);
  const ip = getClientIp(socket);
  user.lastIp = ip;
  const now = new Date().toISOString();
  user.ipHistory = (user.ipHistory || []).filter(item => item && item.ip !== ip);
  user.ipHistory.push({ ip, at: now });
  user.ipHistory = user.ipHistory.slice(-10);
}

function isLocalOrUnknownIp(ip) {
  const value = String(ip || '').trim();
  return !value || value === 'unknown' || value === '127.0.0.1' || value === '::1' || value === 'localhost';
}

function lockedMessage(user) {
  ensureUserFields(user);
  return `Tài khoản của bạn đang bị khóa tạm thời. Lý do: ${user.lockReason || 'Nghi ngờ gian lận'}. Chỉ admin mới có thể mở khóa.`;
}

function isUserLocked(user) {
  if (!user) return false;
  ensureUserFields(user);
  return !!user.isLocked;
}

function removeSessionsForUser(userId) {
  if (!Array.isArray(db.sessions)) db.sessions = [];
  db.sessions = db.sessions.filter(s => s.userId !== userId);
}

function lockUserAccount(user, reason, ip = '', lockedBy = 'system', skipSocketId = '') {
  if (!user || user.isAdmin) return false;
  ensureUserFields(user);
  if (lockedBy === 'auto_ip_duplicate' && user.isVip) return false;
  const changed = !user.isLocked || user.lockReason !== reason || user.lockedIp !== ip;
  user.isLocked = true;
  user.lockReason = cleanText(reason || 'Nghi ngờ gian lận', 120);
  user.lockedAt = new Date().toISOString();
  user.lockedBy = lockedBy;
  user.lockedIp = cleanText(ip || user.lastIp || '', 80);
  removeSessionsForUser(user.id);

  socketsForUser(user.id).forEach((s) => {
    if (skipSocketId && s.id === skipSocketId) return;
    s.emit('accountLocked', { message: lockedMessage(user) });
    const code = s.data.roomCode;
    const room = rooms.get(code);
    if (room) closeRoom(room, `${user.displayName} bị khóa tạm thời vì nghi ngờ gian lận IP. Phòng đã đóng.`);
    s.disconnect(true);
  });

  return changed;
}

function getFraudAlerts(limit = 50) {
  if (!Array.isArray(db.fraudAlerts)) db.fraudAlerts = [];
  return db.fraudAlerts.slice(-limit).reverse();
}

function emitAdminAlertsToSocket(socket) {
  const p = currentProfile(socket);
  if (p?.isAdmin) socket.emit('adminFraudAlertsState', { alerts: getFraudAlerts(50) });
}

function broadcastAdminAlerts() {
  io.sockets.sockets.forEach((s) => emitAdminAlertsToSocket(s));
}

function updateFraudAlertResolution(ip, adminUser = null) {
  if (!Array.isArray(db.fraudAlerts)) db.fraudAlerts = [];
  const stillLocked = db.users.some((u) => {
    ensureUserFields(u);
    return u.lastIp === ip && u.isLocked;
  });
  if (stillLocked) return;
  const now = new Date().toISOString();
  db.fraudAlerts.forEach((a) => {
    if (a.ip === ip && !a.resolvedAt) {
      a.resolvedAt = now;
      a.resolvedBy = adminUser ? `${adminUser.displayName} (@${adminUser.username})` : 'admin';
    }
  });
}

function checkDuplicateIpAndLock(ip, socket = null, reasonSource = '') {
  ip = cleanText(ip || '', 80);
  if (isLocalOrUnknownIp(ip)) return { locked: false, totalAccounts: 0, lockedAccounts: [] };
  if (!Array.isArray(db.fraudAlerts)) db.fraudAlerts = [];

  const accounts = db.users.filter((u) => {
    ensureUserFields(u);
    return u.lastIp === ip;
  });

  if (accounts.length <= 2) return { locked: false, totalAccounts: accounts.length, lockedAccounts: [] };

  const targets = accounts.filter(u => !u.isAdmin && !u.isVip);
  const reason = `Nghi ngờ gian lận: có ${accounts.length} tài khoản dùng cùng IP ${ip}.`;
  const lockedAccounts = [];
  let newlyLocked = 0;

  targets.forEach((u) => {
    const wasLocked = !!u.isLocked;
    const changed = lockUserAccount(u, reason, ip, 'auto_ip_duplicate', socket?.id || '');
    if (!wasLocked || changed) newlyLocked += 1;
    lockedAccounts.push({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      isAdmin: !!u.isAdmin,
      isVip: !!u.isVip,
      alreadyLocked: wasLocked
    });
  });

  const now = new Date().toISOString();
  const openAlert = db.fraudAlerts.find(a => a.ip === ip && !a.resolvedAt);
  const alertPayload = {
    ip,
    totalAccounts: accounts.length,
    lockedCount: targets.length,
    source: cleanText(reasonSource || 'ip_duplicate', 40),
    users: accounts.map(u => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      isAdmin: !!u.isAdmin,
      isVip: !!u.isVip,
      isLocked: !!u.isLocked
    })),
    message: `Cảnh báo: ${accounts.length} tài khoản đang dùng cùng IP ${ip}. Chỉ các tài khoản thường bị khóa tạm thời; VIP và admin không bị khóa.`
  };

  let alertEntry;
  if (openAlert) {
    Object.assign(openAlert, alertPayload, { updatedAt: now });
    alertEntry = openAlert;
  } else {
    alertEntry = { id: crypto.randomUUID(), at: now, ...alertPayload };
    db.fraudAlerts.push(alertEntry);
    db.fraudAlerts = db.fraudAlerts.slice(-200);
  }

  saveDb();
  addAdminLog('ip_duplicate_lock', socket, { ip, totalAccounts: accounts.length, lockedAccounts, source: reasonSource });
  broadcastAdminUsers();
  broadcastAdminAlerts();
  io.sockets.sockets.forEach((s) => {
    const p = currentProfile(s);
    if (p?.isAdmin) s.emit('adminFraudAlert', alertEntry);
  });
  return { locked: newlyLocked > 0, totalAccounts: accounts.length, lockedAccounts };
}

function cleanImage(value, maxBytes) {
  const img = String(value || '').trim();
  if (!img) return '';
  if (!img.startsWith('data:image/')) throw new Error('Ảnh phải là file ảnh hợp lệ.');
  const bytes = Buffer.byteLength(img, 'utf8');
  if (bytes > maxBytes) throw new Error(`Ảnh quá nặng. Tối đa ${Math.round(maxBytes / 1024)}KB.`);
  return img;
}

function getUserById(id) {
  return db.users.find(u => u.id === id) || null;
}

function getUserByUsername(username) {
  const normalized = normalizeUsername(username);
  return db.users.find(u => u.username === normalized) || null;
}

function recentStats(user) {
  const recent = Array.isArray(user.recentGames) ? user.recentGames.slice(-10).reverse() : [];
  const total = recent.length;
  const wins = recent.filter(g => g.result === 'win').length;
  const losses = recent.filter(g => g.result === 'loss').length;
  const draws = recent.filter(g => g.result === 'draw').length;
  return {
    total,
    wins,
    losses,
    draws,
    winRate: total ? Math.round((wins / total) * 100) : 0,
    recent
  };
}

function safeUser(user) {
  if (!user) return null;
  return {
    type: 'user',
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: !!user.isAdmin,
    isVip: !!user.isVip,
    isStaff: !!user.isStaff,
    isManager: !!user.isManager,
    isTeaBlackWhite: !!user.isTeaBlackWhite,
    tokenBalance: Number(user.tokenBalance || 0),
    isLocked: !!user.isLocked,
    lockReason: user.lockReason || '',
    lockedAt: user.lockedAt || '',
    lockedIp: user.lockedIp || '',
    lockedBy: user.lockedBy || '',
    roleBadges: roleBadgesForUser(user),
    avatar: user.avatar || '',
    currentWinStreak: user.currentWinStreak || 0,
    bestWinStreak: user.bestWinStreak || 0,
    stats: recentStats(user)
  };
}

function roleBadgesForUser(user) {
  // Tea Staff/Tea Manager là role riêng của event, không tạo quyền hay huy hiệu ngoài event.
  const badges = [];
  if (user?.isAdmin) badges.push({ type: 'admin', icon: '🛡️', label: 'ADMIN' });
  if (user?.isVip) badges.push({ type: 'vip', icon: '💎', label: 'VIP' });
  return badges;
}

function roleEffectType(playerOrUser) {
  if (playerOrUser?.isAdmin) return 'admin';
  if (playerOrUser?.isVip) return 'vip';
  return '';
}

function roomEffectForPlayer(player, action = 'vào phòng') {
  const type = roleEffectType(player);
  if (!type) return null;
  const badges = player.roleBadges || [];
  const icons = badges.map(b => b.icon).join(' ') || (type === 'admin' ? '🛡️' : '💎');
  const labels = badges.map(b => b.label).join(' + ') || (type === 'admin' ? 'ADMIN' : 'VIP');
  return {
    id: crypto.randomUUID(),
    type,
    icons,
    labels,
    name: player.name || player.displayName || 'Người chơi',
    message: `${icons} ${labels} ${player.name || player.displayName || 'Người chơi'} đã ${action}!`,
    at: new Date().toISOString()
  };
}

function emitRoomEffect(room, player, action = 'vào phòng') {
  const effect = roomEffectForPlayer(player, action);
  if (!effect || !room?.code) return;
  io.to(room.code).emit('roomEffect', effect);
}

function currentProfile(socket) {
  if (socket.data.authType === 'user') return safeUser(getUserById(socket.data.userId));
  return null;
}

function socketsForUser(userId) {
  const sockets = [];
  io.sockets.sockets.forEach((s) => {
    if (s.data.authType === 'user' && s.data.userId === userId) sockets.push(s);
  });
  return sockets;
}

function isUserOnline(userId) {
  return socketsForUser(userId).length > 0;
}

function miniUser(user) {
  ensureUserFields(user);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatar: user.avatar || '',
    isAdmin: !!user.isAdmin,
    isVip: !!user.isVip,
    isStaff: !!user.isStaff,
    isManager: !!user.isManager,
    isTeaBlackWhite: !!user.isTeaBlackWhite,
    tokenBalance: Number(user.tokenBalance || 0),
    isLocked: !!user.isLocked,
    lockReason: user.lockReason || '',
    roleBadges: roleBadgesForUser(user),
    online: isUserOnline(user.id),
    currentWinStreak: user.currentWinStreak || 0,
    bestWinStreak: user.bestWinStreak || 0
  };
}

function medalForRank(rank) {
  if (rank === 1) return { rank, icon: '🥇', label: 'Top 1 chuỗi thắng' };
  if (rank === 2) return { rank, icon: '🥈', label: 'Top 2 chuỗi thắng' };
  if (rank === 3) return { rank, icon: '🥉', label: 'Top 3 chuỗi thắng' };
  return null;
}

function getLeaderboard(limit = 20) {
  return db.users
    .map((u) => {
      ensureUserFields(u);
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        avatar: u.avatar || '',
        isAdmin: !!u.isAdmin,
        isVip: !!u.isVip,
        isStaff: !!u.isStaff,
        isManager: !!u.isManager,
        isTeaBlackWhite: !!u.isTeaBlackWhite,
        tokenBalance: Number(u.tokenBalance || 0),
        isLocked: !!u.isLocked,
        roleBadges: roleBadgesForUser(u),
        currentWinStreak: u.currentWinStreak || 0,
        bestWinStreak: u.bestWinStreak || 0,
        recentTotal: Array.isArray(u.recentGames) ? u.recentGames.length : 0
      };
    })
    .filter(u => !u.isLocked && Number(u.currentWinStreak || 0) >= 3)
    .sort((a, b) =>
      (b.currentWinStreak - a.currentWinStreak) ||
      (b.bestWinStreak - a.bestWinStreak) ||
      a.displayName.localeCompare(b.displayName, 'vi')
    )
    .slice(0, limit)
    .map((u, idx) => ({ ...u, rank: idx + 1, badge: medalForRank(idx + 1) }));
}

function badgeForAccount(accountId) {
  if (!accountId) return null;
  const top3 = getLeaderboard(3);
  const item = top3.find(u => u.id === accountId);
  return item ? item.badge : null;
}

function canGrantTokens(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager || userOrProfile.isStaff)); // Chỉ dùng trong tính năng event
}

function canGrantTeaBlackWhite(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager || userOrProfile.isStaff));
}

function canRemoveTeaBlackWhite(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager));
}

function canManageEvent(userOrProfile) {
  return !!(userOrProfile && userOrProfile.isAdmin);
}

function canViewSeasonFund(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager));
}

function canViewAccountCreationStats(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager));
}

function canDeductTeaCoins(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager));
}

function canRenamePlayers(userOrProfile) {
  return !!(userOrProfile && (userOrProfile.isAdmin || userOrProfile.isManager));
}

function eventTimeState(now = Date.now()) {
  const settings = appSettings();
  const startMs = settings.eventStartAt ? Date.parse(settings.eventStartAt) : NaN;
  const endMs = settings.eventEndAt ? Date.parse(settings.eventEndAt) : NaN;
  let status = 'inactive';
  let message = 'Event hiện đang tắt.';
  let active = false;

  if (settings.eventEnabled) {
    if (Number.isFinite(startMs) && now < startMs) {
      status = 'upcoming';
      message = 'Event chưa bắt đầu.';
    } else if (Number.isFinite(endMs) && now >= endMs) {
      status = 'ended';
      message = 'Event đã kết thúc.';
    } else {
      status = 'active';
      message = 'Event đang diễn ra.';
      active = true;
    }
  }

  return {
    active,
    status,
    message,
    serverTime: new Date(now).toISOString(),
    startAt: settings.eventStartAt || '',
    endAt: settings.eventEndAt || ''
  };
}

function getTokenLeaderboard(limit = 50) {
  return db.users
    .map((u) => {
      ensureUserFields(u);
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        avatar: u.avatar || '',
        isAdmin: !!u.isAdmin,
        isVip: !!u.isVip,
        isStaff: !!u.isStaff,
        isManager: !!u.isManager,
        isTeaBlackWhite: !!u.isTeaBlackWhite,
        roleBadges: roleBadgesForUser(u),
        tokenBalance: Number(u.tokenBalance || 0)
      };
    })
    .filter(u => !getUserById(u.id)?.isLocked)
    .sort((a, b) => (b.tokenBalance - a.tokenBalance) || a.displayName.localeCompare(b.displayName, 'vi'))
    .slice(0, Math.max(1, Math.min(Number(limit) || 50, 100)))
    .map((u, index) => ({ ...u, rank: index + 1 }));
}

function getTeaBlackWhiteLeaderboard(limit = 50) {
  return db.users
    .map((u) => {
      ensureUserFields(u);
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        avatar: u.avatar || '',
        isAdmin: !!u.isAdmin,
        isVip: !!u.isVip,
        isStaff: !!u.isStaff,
        isManager: !!u.isManager,
        isTeaBlackWhite: !!u.isTeaBlackWhite,
        roleBadges: roleBadgesForUser(u),
        tokenBalance: Number(u.tokenBalance || 0)
      };
    })
    .filter(u => u.isTeaBlackWhite && !getUserById(u.id)?.isLocked)
    .sort((a, b) => (b.tokenBalance - a.tokenBalance) || a.displayName.localeCompare(b.displayName, 'vi'))
    .slice(0, Math.max(1, Math.min(Number(limit) || 50, 100)))
    .map((u, index) => ({ ...u, rank: index + 1 }));
}

function tokenActor(socket) {
  const profile = currentProfile(socket);
  return {
    accountId: profile?.id || null,
    username: profile?.username || 'system',
    displayName: profile?.displayName || 'Hệ thống',
    isAdmin: !!profile?.isAdmin,
    isManager: !!profile?.isManager,
    isStaff: !!profile?.isStaff,
    role: profile?.isAdmin ? 'ADMIN' : profile?.isManager ? 'TEA MANAGER' : profile?.isStaff ? 'TEA STAFF' : 'SYSTEM'
  };
}

function addTokenTransaction(type, data = {}, socket = null) {
  if (!Array.isArray(db.tokenTransactions)) db.tokenTransactions = [];
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    type: cleanText(type, 40),
    actor: data.actor || tokenActor(socket),
    target: data.target || null,
    amount: Number(data.amount || 0),
    balanceAfter: data.balanceAfter === undefined ? null : Number(data.balanceAfter),
    roomCode: cleanText(data.roomCode || '', 12),
    reason: cleanText(data.reason || '', 160),
    public: !!data.public,
    details: data.details && typeof data.details === 'object' ? sanitizeLogDetails(data.details) : {}
  };
  db.tokenTransactions.push(entry);
  db.tokenTransactions = db.tokenTransactions.slice(-MAX_TOKEN_TRANSACTIONS);
  return entry;
}

function publicGrantFeed(limit = 50) {
  return (Array.isArray(db.tokenTransactions) ? db.tokenTransactions : [])
    .filter(t => ['grant', 'deduct'].includes(t?.type) && t.public)
    .slice(-Math.max(1, Math.min(Number(limit) || 50, 100)))
    .reverse();
}

function eventAuditFeed(limit = 100) {
  return (Array.isArray(db.tokenTransactions) ? db.tokenTransactions : [])
    .filter(t => ['grant', 'deduct', 'rename', 'tea_role_grant', 'tea_role_revoke', 'wager_lock', 'wager_payout', 'wager_refund', 'season_fee'].includes(t?.type))
    .slice(-Math.max(1, Math.min(Number(limit) || 100, 200)))
    .reverse();
}

function vietnamDateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Không rõ';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function getAccountCreationStats() {
  const accounts = db.users
    .map((user) => {
      ensureUserFields(user);
      return {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        createdAt: user.createdAt || '',
        isTeaBlackWhite: !!user.isTeaBlackWhite
      };
    })
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));

  const dailyMap = new Map();
  for (const account of accounts) {
    const date = vietnamDateKey(account.createdAt);
    dailyMap.set(date, (dailyMap.get(date) || 0) + 1);
  }

  const daily = Array.from(dailyMap.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => b.date.localeCompare(a.date));

  return {
    totalAccounts: accounts.length,
    accounts,
    daily
  };
}

function eventStatePayload(socket) {
  const profile = currentProfile(socket);
  const user = profile?.id ? getUserById(profile.id) : null;
  const time = eventTimeState();
  const settings = appSettings();
  const viewFund = canViewSeasonFund(profile);
  return {
    event: {
      name: settings.eventName,
      enabled: !!settings.eventEnabled,
      active: time.active,
      status: time.status,
      message: time.message,
      serverTime: time.serverTime,
      startAt: time.startAt,
      endAt: time.endAt,
      maxBet: Math.min(Number(settings.eventMaxBet || MAX_EVENT_WAGER), MAX_EVENT_WAGER),
      feePercent: 5,
      seasonFund: viewFund ? Number(settings.seasonFund || 0) : null
    },
    me: profile ? {
      id: profile.id,
      username: profile.username,
      displayName: profile.displayName,
      tokenBalance: Number(user?.tokenBalance || 0),
      canGrant: canGrantTokens(profile),
      canDeduct: canDeductTeaCoins(profile),
      canViewFund: viewFund,
      canRename: canRenamePlayers(profile),
      canGrantTeaBlackWhite: canGrantTeaBlackWhite(profile),
      canRemoveTeaBlackWhite: canRemoveTeaBlackWhite(profile),
      isTeaBlackWhite: !!user?.isTeaBlackWhite,
      canViewAccountStats: canViewAccountCreationStats(profile),
      canManage: canManageEvent(profile)
    } : null,
    tokenLeaderboard: getTokenLeaderboard(50),
    teaBlackWhiteLeaderboard: getTeaBlackWhiteLeaderboard(50),
    grantFeed: publicGrantFeed(50),
    auditFeed: viewFund ? eventAuditFeed(100) : []
  };
}

function emitEventStateToSocket(socket) {
  socket.emit('eventState', eventStatePayload(socket));
}

function broadcastEventState() {
  io.sockets.sockets.forEach((s) => emitEventStateToSocket(s));
}

function findEventMatchByRoom(roomCode) {
  if (!Array.isArray(db.eventMatches)) db.eventMatches = [];
  return db.eventMatches.find(m => m?.roomCode === roomCode && m.status === 'running') || null;
}

function reconcileInterruptedEventMatches() {
  if (!Array.isArray(db.eventMatches)) db.eventMatches = [];
  let changed = false;
  for (const match of db.eventMatches) {
    if (!match || match.status !== 'running' || match.refundedAt) continue;
    const wager = Number(match.wager || 0);
    if (!Number.isSafeInteger(wager) || wager <= 0) continue;
    for (const player of (match.players || [])) {
      const user = getUserById(player.accountId);
      if (!user) continue;
      ensureUserFields(user);
      user.tokenBalance += wager;
      addTokenTransaction('wager_refund', {
        actor: { accountId: null, username: 'system', displayName: 'Hệ thống', role: 'SYSTEM' },
        target: { accountId: user.id, username: user.username, displayName: user.displayName },
        amount: wager,
        balanceAfter: user.tokenBalance,
        roomCode: match.roomCode,
        reason: 'Hoàn cược tự động vì server đã khởi động lại khi ván đang diễn ra.'
      });
    }
    match.status = 'refunded';
    match.refundedAt = new Date().toISOString();
    match.refundReason = 'server_restart';
    changed = true;
  }
  if (changed) saveDb();
}


function adminUserSummary(user) {
  ensureUserFields(user);
  const stats = recentStats(user);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: !!user.isAdmin,
    isVip: !!user.isVip,
    isStaff: !!user.isStaff,
    isManager: !!user.isManager,
    isTeaBlackWhite: !!user.isTeaBlackWhite,
    tokenBalance: Number(user.tokenBalance || 0),
    isLocked: !!user.isLocked,
    lockReason: user.lockReason || '',
    lockedAt: user.lockedAt || '',
    lockedIp: user.lockedIp || '',
    lockedBy: user.lockedBy || '',
    roleBadges: roleBadgesForUser(user),
    avatar: user.avatar || '',
    online: isUserOnline(user.id),
    lastIp: user.lastIp || '',
    ipHistory: user.ipHistory || [],
    currentWinStreak: user.currentWinStreak || 0,
    bestWinStreak: user.bestWinStreak || 0,
    totalSavedGames: Array.isArray(user.matchHistory) ? user.matchHistory.length : (Array.isArray(user.recentGames) ? user.recentGames.length : 0),
    stats,
    createdAt: user.createdAt || ''
  };
}

function getAdminUsers() {
  return db.users
    .map(adminUserSummary)
    .sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
}

function getUserHistoryForAdmin(userId, limit = 100) {
  const user = getUserById(userId);
  if (!user) return null;
  ensureUserFields(user);
  const history = (Array.isArray(user.matchHistory) && user.matchHistory.length ? user.matchHistory : user.recentGames || [])
    .slice(-limit)
    .reverse();
  return { user: adminUserSummary(user), history };
}

function getBattleLogs(limit = 100) {
  if (!Array.isArray(db.battleLogs)) db.battleLogs = [];
  return db.battleLogs.slice(-limit).reverse();
}

function emitAdminUsersToSocket(socket) {
  const p = currentProfile(socket);
  if (p?.isAdmin) socket.emit('adminUsersState', { users: getAdminUsers(), alerts: getFraudAlerts(50) });
}

function broadcastAdminUsers() {
  io.sockets.sockets.forEach((s) => emitAdminUsersToSocket(s));
}

function broadcastAdminBattleLogs() {
  io.sockets.sockets.forEach((s) => {
    const p = currentProfile(s);
    if (p?.isAdmin) s.emit('adminBattleLogsState', { logs: getBattleLogs(100) });
  });
}

function isPrivilegedSocket(socket) {
  const p = currentProfile(socket);
  return !!(p && (p.isAdmin || p.isVip));
}

function leaderboardPayloadForSocket(socket) {
  const settings = appSettings();
  const privileged = isPrivilegedSocket(socket);
  const visible = !!settings.leaderboardPublic || privileged;
  return {
    visible,
    publicEnabled: !!settings.leaderboardPublic,
    privileged,
    message: visible ? '' : 'Bảng xếp hạng đang được admin tắt. Chỉ VIP/Admin mới xem được.',
    leaderboard: visible ? getLeaderboard(20) : []
  };
}

function emitLeaderboardToSocket(socket) {
  socket.emit('leaderboardState', leaderboardPayloadForSocket(socket));
}

function broadcastLeaderboard() {
  io.sockets.sockets.forEach((s) => emitLeaderboardToSocket(s));
}

function adminSettingsPayload() {
  return { settings: appSettings() };
}

function emitAdminSettingsToSocket(socket) {
  const p = currentProfile(socket);
  if (p?.isAdmin) socket.emit('adminSettingsState', adminSettingsPayload());
}

function broadcastAdminSettings() {
  io.sockets.sockets.forEach((s) => emitAdminSettingsToSocket(s));
}

function summaryForSocket(summary, socket) {
  const settings = appSettings();
  const privileged = isPrivilegedSocket(socket);
  const canViewMatchLog = !!settings.matchLogPublic || privileged;
  const copy = JSON.parse(JSON.stringify(summary || {}));
  copy.matchLogVisible = canViewMatchLog;
  copy.matchLogPublic = !!settings.matchLogPublic;
  if (copy.eventSettlement && !canViewSeasonFund(currentProfile(socket))) {
    delete copy.eventSettlement.seasonFundAfter;
  }
  if (!canViewMatchLog) {
    copy.rounds = [];
    copy.matchLogMessage = 'Log sau trận đấu đang được admin tắt. Chỉ VIP/Admin mới xem được chi tiết từng vòng.';
  } else {
    copy.matchLogMessage = '';
  }
  return copy;
}

function emitAllRooms() {
  rooms.forEach((room) => emitRoom(room));
}

function actorForLog(socket) {
  if (!socket) {
    return {
      type: 'system',
      accountId: null,
      username: 'system',
      name: 'Hệ thống',
      socketId: null,
      ip: ''
    };
  }

  if (socket.data.authType === 'user') {
    const user = getUserById(socket.data.userId);
    return {
      type: 'user',
      accountId: user?.id || socket.data.userId || null,
      username: user?.username || 'unknown',
      name: user?.displayName || user?.username || 'Không rõ',
      socketId: socket.id,
      ip: getClientIp(socket)
    };
  }



  return {
    type: 'anonymous',
    accountId: null,
    username: 'anonymous',
    name: 'Chưa đăng nhập',
    socketId: socket.id,
    ip: getClientIp(socket)
  };
}

function sanitizeLogDetails(value, depth = 0) {
  if (depth > 3) return '[too-deep]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return cleanText(value, 240);
  if (Array.isArray(value)) return value.slice(0, 20).map(v => sanitizeLogDetails(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      const lower = key.toLowerCase();
      if (lower.includes('password') || lower.includes('hash') || lower.includes('salt')) continue;
      if (lower.includes('avatar')) {
        out[key] = val ? '[image]' : '';
        continue;
      }
      out[key] = sanitizeLogDetails(val, depth + 1);
    }
    return out;
  }
  return String(value);
}

function addAdminLog(event, socket = null, details = {}) {
  if (!Array.isArray(db.adminLogs)) db.adminLogs = [];
  const actor = actorForLog(socket);
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    event: cleanText(event, 40),
    actor,
    roomCode: cleanText(details.roomCode || socket?.data?.roomCode || '', 12),
    details: sanitizeLogDetails(details)
  };
  db.adminLogs.push(entry);
  db.adminLogs = db.adminLogs.slice(-MAX_ADMIN_LOGS);
  saveDb();

  io.sockets.sockets.forEach((s) => {
    const p = currentProfile(s);
    if (p?.isAdmin) s.emit('adminLogAdded', entry);
  });

  return entry;
}

function actorLabel(actor) {
  if (!actor) return 'Không rõ';
  if (actor.type === 'user') return `${actor.name} (@${actor.username})`;
  if (actor.type === 'system') return 'Hệ thống';
  return actor.name || 'Không rõ';
}

function requireAuth(socket, cb) {
  const profile = currentProfile(socket);
  if (!profile) {
    cb?.({ ok: false, error: 'Bạn cần đăng nhập bằng tài khoản.' });
    return null;
  }
  if (profile.type === 'user') {
    const user = getUserById(profile.id);
    if (isUserLocked(user)) {
      cb?.({ ok: false, error: lockedMessage(user) });
      return null;
    }
  }
  return profile;
}

function sendProfile(socket) {
  const profile = currentProfile(socket);
  if (profile) socket.emit('profileState', profile);
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function tier(points) {
  if (points >= 80) return 'A';
  if (points >= 60) return 'B';
  if (points >= 40) return 'C';
  if (points >= 20) return 'D';
  return 'E';
}

function colorOf(bid) {
  return bid <= 9 ? 'ĐEN' : 'TRẮNG';
}

function profileForPlayer(socket) {
  const profile = currentProfile(socket);
  if (!profile || profile.type !== 'user') throw new Error('Bạn cần đăng nhập bằng tài khoản.');
  return {
    accountId: profile.id,
    username: profile.username,
    name: profile.displayName,
    avatar: profile.avatar || '',
    isAdmin: !!profile.isAdmin,
    isVip: !!profile.isVip,
    isStaff: !!profile.isStaff,
    isManager: !!profile.isManager,
    isTeaBlackWhite: !!profile.isTeaBlackWhite,
    tokenBalance: Number(profile.tokenBalance || 0),
    roleBadges: profile.roleBadges || [],
    ip: getClientIp(socket)
  };
}

function maskLastRound(lastRound, viewerSeat) {
  if (!lastRound) return null;
  return {
    ...lastRound,
    players: lastRound.players.map((p) => ({
      seat: p.seat,
      name: p.name,
      avatar: p.avatar || '',
      color: p.color,
      tier: p.tier,
      remaining: p.seat === viewerSeat ? p.remaining : null
    }))
  };
}

function publicRoom(room, viewerSeat = null) {
  return {
    code: room.code,
    started: room.started,
    finished: room.finished,
    round: room.round,
    maxRounds: room.maxRounds,
    targetWins: room.targetWins || 5,
    firstSeat: room.firstSeat,
    lastWinnerSeat: room.lastWinnerSeat,
    phase: room.phase,
    isEvent: !!room.isEvent,
    event: room.isEvent ? {
      wager: Number(room.wager || 0),
      pot: Number(room.wager || 0) * 2,
      estimatedFee: Math.floor(Number(room.wager || 0) * 2 * 0.05),
      estimatedPrize: Number(room.wager || 0) * 2 - Math.floor(Number(room.wager || 0) * 2 * 0.05),
      wagerLocked: !!room.wagerLocked
    } : null,
    players: room.players.map((p, idx) => ({
      seat: idx,
      name: p?.name || null,
      avatar: p?.avatar || '',
      badge: p?.accountId ? badgeForAccount(p.accountId) : null,
      isAdmin: !!p?.isAdmin,
      isVip: !!p?.isVip,
      isStaff: !!p?.isStaff,
      isManager: !!p?.isManager,
      isTeaBlackWhite: !!p?.isTeaBlackWhite,
      roleBadges: p?.roleBadges || [],
      effectType: roleEffectType(p),
            connected: !!p?.connected,
      remaining: p && idx === viewerSeat ? p.remaining : null,
      tier: p ? tier(p.remaining) : null,
      wins: p?.wins ?? 0,
      submittedThisRound: room.current.bids[idx] !== null
    })),
    lastRound: maskLastRound(room.lastRound, viewerSeat),
    log: room.log.slice(-12)
  };
}

function privateState(room, seat) {
  const opponentSeat = seat === 0 ? 1 : 0;
  const opponentPublicInfo = room.current.publicInfo[opponentSeat];
  return {
    yourSeat: seat,
    yourRemaining: room.players[seat]?.remaining ?? 99,
    yourTier: room.players[seat] ? tier(room.players[seat].remaining) : null,
    yourBidSubmitted: room.current.bids[seat] !== null,
    yourBidThisRound: room.current.bids[seat],
    canSubmit: canSubmit(room, seat),
    opponentPublicInfo: opponentPublicInfo || null
  };
}

function emitRoom(room) {
  room.players.forEach((p, seat) => {
    if (p?.id) {
      io.to(p.id).emit('roomState', publicRoom(room, seat));
      io.to(p.id).emit('privateState', privateState(room, seat));
    }
  });
}

function ownedRoomAndSeat(socket, cb) {
  const room = rooms.get(socket.data.roomCode);
  const seat = socket.data.seat;
  if (!room || seat === undefined || !room.players[seat]) {
    cb?.({ ok: false, error: 'Bạn chưa ở trong phòng.' });
    return null;
  }
  if (room.players[seat].id !== socket.id) {
    cb?.({ ok: false, error: 'Phiên đăng nhập này không còn điều khiển người chơi trong phòng. Hãy reload hoặc đăng nhập lại.' });
    return null;
  }
  return { room, seat };
}

function replaceSeatSocket(room, seat, socket, reasonText = 'đăng nhập lại vào ván') {
  const p = room.players[seat];
  if (!p) return null;

  const oldSocket = io.sockets.sockets.get(p.id);
  if (oldSocket && oldSocket.id !== socket.id) {
    oldSocket.leave(room.code);
    oldSocket.data.roomCode = undefined;
    oldSocket.data.seat = undefined;
    oldSocket.emit('kickedByReconnect', { message: 'Tài khoản này đã đăng nhập ở thiết bị khác và tiếp tục ván hiện tại.' });
  }

  if (p.accountId) {
    const user = getUserById(p.accountId);
    if (user) {
      p.username = user.username;
      p.name = user.displayName;
      p.avatar = user.avatar || '';
      p.isAdmin = !!user.isAdmin;
      p.isVip = !!user.isVip;
      p.isStaff = !!user.isStaff;
      p.isManager = !!user.isManager;
      p.isTeaBlackWhite = !!user.isTeaBlackWhite;
      p.roleBadges = roleBadgesForUser(user);
    }
  }

  p.id = socket.id;
  p.connected = true;
  socket.join(room.code);
  socket.data.roomCode = room.code;
  socket.data.seat = seat;

  room.log.push(`${p.name} đã ${reasonText}`);
  addAdminLog('reconnect_room', socket, { roomCode: room.code, seat, player: p.name });
  emitRoomEffect(room, p, reasonText);
  return { code: room.code, seat };
}

function reconnectActiveRoom(socket, userId) {
  for (const room of rooms.values()) {
    for (let seat = 0; seat < room.players.length; seat++) {
      const p = room.players[seat];
      if (p?.accountId === userId) {
        return replaceSeatSocket(room, seat, socket);
      }
    }
  }
  return null;
}

function resetCurrent() {
  return {
    bids: [null, null],
    publicInfo: [null, null]
  };
}

function canSubmit(room, seat) {
  if (!room.started || room.finished) return false;
  if (!room.players[0] || !room.players[1]) return false;
  if (room.current.bids[seat] !== null) return false;

  const first = room.firstSeat;
  const second = first === 0 ? 1 : 0;

  if (room.phase === 'waiting_first') return seat === first;
  if (room.phase === 'waiting_second') return seat === second;
  return false;
}

function nextRound(room) {
  room.round += 1;
  room.current = resetCurrent();

  if (room.lastWinnerSeat !== null && room.lastWinnerSeat !== undefined) {
    room.firstSeat = room.lastWinnerSeat;
  }

  room.phase = 'waiting_first';
}

function finalWinnerSeat(room) {
  const w0 = room.players[0].wins;
  const w1 = room.players[1].wins;
  if (w0 > w1) return 0;
  if (w1 > w0) return 1;
  return null;
}

function validateEventWager(value) {
  const settings = appSettings();
  const wager = Number(value);
  const maxBet = Math.min(Number(settings.eventMaxBet || MAX_EVENT_WAGER), MAX_EVENT_WAGER);
  if (!Number.isSafeInteger(wager) || wager < 1) return { ok: false, error: 'Mức cược TeaCoin phải là số nguyên dương.' };
  if (wager > maxBet || wager > MAX_EVENT_WAGER) return { ok: false, error: `Mức cược tối đa là ${maxBet.toLocaleString('vi-VN')} TeaCoin.` };
  return { ok: true, wager, maxBet };
}

function lockEventWagers(room) {
  if (!room?.isEvent) return { ok: true };
  if (room.wagerLocked) return { ok: true };
  const time = eventTimeState();
  if (!time.active) return { ok: false, error: `Không thể bắt đầu: ${time.message}` };
  const checked = validateEventWager(room.wager);
  if (!checked.ok) return checked;
  if (!room.players[0] || !room.players[1]) return { ok: false, error: 'Cần đủ 2 người để khóa cược.' };

  const users = room.players.map(p => getUserById(p?.accountId));
  if (users.some(u => !u)) return { ok: false, error: 'Không tìm thấy tài khoản của một người chơi.' };
  for (const user of users) {
    ensureUserFields(user);
    if (user.tokenBalance < checked.wager) {
      return { ok: false, error: `${user.displayName} không đủ ${checked.wager.toLocaleString('vi-VN')} TeaCoin để bắt đầu.` };
    }
  }

  const matchId = crypto.randomUUID();
  users.forEach((user) => {
    user.tokenBalance -= checked.wager;
    addTokenTransaction('wager_lock', {
      actor: { accountId: user.id, username: user.username, displayName: user.displayName, role: 'PLAYER' },
      target: { accountId: user.id, username: user.username, displayName: user.displayName },
      amount: -checked.wager,
      balanceAfter: user.tokenBalance,
      roomCode: room.code,
      reason: 'Khóa TeaCoin tham gia phòng cược.'
    });
  });

  room.wagerLocked = true;
  room.eventSettled = false;
  room.eventMatchId = matchId;
  const match = {
    id: matchId,
    roomCode: room.code,
    status: 'running',
    wager: checked.wager,
    pot: checked.wager * 2,
    feePercent: 5,
    createdAt: new Date().toISOString(),
    players: room.players.map(p => ({ accountId: p.accountId, username: p.username, displayName: p.name }))
  };
  if (!Array.isArray(db.eventMatches)) db.eventMatches = [];
  db.eventMatches.push(match);
  db.eventMatches = db.eventMatches.slice(-MAX_EVENT_MATCHES);
  saveDb();
  room.players.forEach(p => socketsForUser(p.accountId).forEach(sendProfile));
  broadcastEventState();
  return { ok: true };
}

function refundEventWagers(room, reason = 'Hoàn cược') {
  if (!room?.isEvent || !room.wagerLocked || room.eventSettled) return null;
  const wager = Number(room.wager || 0);
  if (!Number.isSafeInteger(wager) || wager <= 0) return null;
  const refunded = [];
  room.players.forEach((p) => {
    const user = getUserById(p?.accountId);
    if (!user) return;
    ensureUserFields(user);
    user.tokenBalance += wager;
    refunded.push({ accountId: user.id, username: user.username, displayName: user.displayName, amount: wager });
    addTokenTransaction('wager_refund', {
      actor: { accountId: null, username: 'system', displayName: 'Hệ thống', role: 'SYSTEM' },
      target: { accountId: user.id, username: user.username, displayName: user.displayName },
      amount: wager,
      balanceAfter: user.tokenBalance,
      roomCode: room.code,
      reason
    });
  });
  room.eventSettled = true;
  room.eventSettlement = { type: 'refund', wager, refunded, reason };
  const match = db.eventMatches.find(m => m?.id === room.eventMatchId) || findEventMatchByRoom(room.code);
  if (match) {
    match.status = 'refunded';
    match.refundedAt = new Date().toISOString();
    match.refundReason = reason;
  }
  saveDb();
  room.players.forEach(p => p?.accountId && socketsForUser(p.accountId).forEach(sendProfile));
  broadcastEventState();
  return room.eventSettlement;
}

function settleEventWager(room, winnerSeat, reason = '') {
  if (!room?.isEvent || !room.wagerLocked || room.eventSettled) return room?.eventSettlement || null;
  const wager = Number(room.wager || 0);
  const totalPot = wager * 2;
  const match = db.eventMatches.find(m => m?.id === room.eventMatchId) || findEventMatchByRoom(room.code);

  if (winnerSeat === null || winnerSeat === undefined) {
    return refundEventWagers(room, reason || 'Ván cược kết thúc hòa, hoàn đủ TeaCoin cho hai người chơi.');
  }

  const winnerPlayer = room.players[winnerSeat];
  const winner = getUserById(winnerPlayer?.accountId);
  if (!winner) return refundEventWagers(room, 'Không tìm thấy tài khoản người thắng, hệ thống hoàn cược.');
  ensureUserFields(winner);
  const fee = Math.floor(totalPot * 0.05);
  const prize = totalPot - fee;
  winner.tokenBalance += prize;
  const settings = appSettings();
  settings.seasonFund = Number(settings.seasonFund || 0) + fee;
  db.settings = settings;

  addTokenTransaction('wager_payout', {
    actor: { accountId: null, username: 'system', displayName: 'Hệ thống', role: 'SYSTEM' },
    target: { accountId: winner.id, username: winner.username, displayName: winner.displayName },
    amount: prize,
    balanceAfter: winner.tokenBalance,
    roomCode: room.code,
    reason: 'Trả thưởng phòng cược sau khi trừ 5% phí quỹ mùa.',
    details: { wager, totalPot, fee, prize }
  });
  addTokenTransaction('season_fee', {
    actor: { accountId: null, username: 'system', displayName: 'Hệ thống', role: 'SYSTEM' },
    amount: fee,
    roomCode: room.code,
    reason: '5% phí cược chuyển vào quỹ mùa.',
    details: { seasonFundAfter: settings.seasonFund }
  });

  room.eventSettled = true;
  room.eventSettlement = {
    type: 'winner',
    wager,
    totalPot,
    fee,
    prize,
    winnerSeat,
    winnerName: winner.displayName,
    winnerUsername: winner.username,
    seasonFundAfter: settings.seasonFund
  };
  if (match) {
    match.status = 'completed';
    match.completedAt = new Date().toISOString();
    match.winnerSeat = winnerSeat;
    match.winnerAccountId = winner.id;
    match.fee = fee;
    match.prize = prize;
    match.reason = reason;
  }
  saveDb();
  room.players.forEach(p => p?.accountId && socketsForUser(p.accountId).forEach(sendProfile));
  broadcastEventState();
  return room.eventSettlement;
}

function finalSummary(room, reason = '') {
  const winnerSeat = finalWinnerSeat(room);
  const w0 = room.players[0].wins;
  const w1 = room.players[1].wins;
  return {
    roomCode: room.code,
    at: new Date().toISOString(),
    reason,
    isEvent: !!room.isEvent,
    eventSettlement: room.eventSettlement || null,
    finalScore: `${w0}-${w1}`,
    isEvent: !!room.isEvent,
    wager: room.isEvent ? Number(room.wager || 0) : 0,
    eventSettlement: room.eventSettlement || null,
    winnerSeat,
    winnerName: winnerSeat === null ? 'Hòa' : room.players[winnerSeat].name,
    players: room.players.map((p, seat) => ({
      seat,
      name: p?.name || 'Không rõ',
      username: p?.username || '',
      type: 'user',
      avatar: p?.avatar || '',
      wins: p?.wins || 0
    })),
    rounds: Array.isArray(room.rounds) ? room.rounds : []
  };
}

function recordGame(room) {
  if (room.statsRecorded) return;
  room.statsRecorded = true;

  const w0 = room.players[0].wins;
  const w1 = room.players[1].wins;
  const at = new Date().toISOString();
  const winnerSeat = finalWinnerSeat(room);

  if (!Array.isArray(db.battleLogs)) db.battleLogs = [];
  const battleLog = {
    id: crypto.randomUUID(),
    at,
    roomCode: room.code,
    finalScore: `${w0}-${w1}`,
    winnerSeat,
    winnerName: winnerSeat === null ? 'Hòa' : room.players[winnerSeat].name,
    rounds: Array.isArray(room.rounds) ? room.rounds : [],
    players: room.players.map((p, seat) => ({
      seat,
      accountId: p?.accountId || null,
      username: p?.username || 'unknown',
      name: p?.name || 'Không rõ',
      type: 'user',
      isAdmin: !!p?.isAdmin,
      isVip: !!p?.isVip,
      ip: p?.ip || '',
      wins: p?.wins || 0,
      result: winnerSeat === null ? 'draw' : winnerSeat === seat ? 'win' : 'loss'
    }))
  };
  db.battleLogs.push(battleLog);
  db.battleLogs = db.battleLogs.slice(-MAX_BATTLE_LOGS);

  room.players.forEach((p, seat) => {
    if (!p?.accountId) return;
    const user = getUserById(p.accountId);
    if (!user) return;
    ensureUserFields(user);

    const opp = room.players[seat === 0 ? 1 : 0];
    let result = 'draw';
    if (winnerSeat === seat) result = 'win';
    else if (winnerSeat !== null) result = 'loss';

    const gameEntry = {
      id: battleLog.id,
      at,
      result,
      opponent: opp?.name || 'Không rõ',
      opponentUsername: opp?.username || '',
      opponentType: 'user',
      roomCode: room.code,
      score: seat === 0 ? `${w0}-${w1}` : `${w1}-${w0}`,
      finalScore: `${w0}-${w1}`,
      rounds: battleLog.rounds
    };

    user.recentGames = Array.isArray(user.recentGames) ? user.recentGames : [];
    user.matchHistory = Array.isArray(user.matchHistory) ? user.matchHistory : [];
    user.recentGames.push(gameEntry);
    user.recentGames = user.recentGames.slice(-10);
    user.matchHistory.push(gameEntry);
    user.matchHistory = user.matchHistory.slice(-MAX_MATCH_HISTORY);

    if (result === 'win') {
      user.currentWinStreak = (user.currentWinStreak || 0) + 1;
      user.bestWinStreak = Math.max(user.bestWinStreak || 0, user.currentWinStreak);
    } else {
      user.currentWinStreak = 0;
      user.bestWinStreak = Math.max(user.bestWinStreak || 0, 0);
    }
  });

  saveDb();
  broadcastLeaderboard();
  broadcastAdminBattleLogs();
  broadcastAdminUsers();

  room.players.forEach((p) => {
    if (!p?.id) return;
    const playerSocket = io.sockets.sockets.get(p.id);
    if (playerSocket) sendProfile(playerSocket);
  });
}

function finishGame(room, reason = '') {
  if (room.finished) return finalSummary(room, reason);
  room.finished = true;
  room.phase = 'finished';
  const w0 = room.players[0].wins;
  const w1 = room.players[1].wins;
  const winnerSeat = finalWinnerSeat(room);

  if (winnerSeat === null) room.log.push(`Chung cuộc hòa ${w0}-${w1}`);
  else room.log.push(`${room.players[winnerSeat].name} thắng chung cuộc ${w0}-${w1}`);

  if (room.isEvent) settleEventWager(room, winnerSeat, reason);

  addAdminLog('game_finished', null, {
    roomCode: room.code,
    players: room.players.map(p => ({ name: p.name, type: 'user', username: p.username })),
    finalScore: `${w0}-${w1}`,
    winner: winnerSeat === null ? 'Hòa' : room.players[winnerSeat].name,
    reason,
    rounds: room.rounds
  });

  recordGame(room);
  const summary = finalSummary(room, reason);

  room.players.forEach((p, seat) => {
    if (!p?.id) return;
    const playerSocket = io.sockets.sockets.get(p.id);
    if (!playerSocket) return;
    playerSocket.emit('gameEnded', { summary: summaryForSocket(summary, playerSocket) });
    playerSocket.leave(room.code);
    playerSocket.data.roomCode = undefined;
    playerSocket.data.seat = undefined;
  });

  rooms.delete(room.code);
  return summary;
}

function finishRound(room) {
  const [a, b] = room.current.bids;
  let winnerSeat = null;
  let note = '';

  if (a > b) {
    winnerSeat = 0;
    room.players[0].wins += 1;
    room.lastWinnerSeat = 0;
    note = `${room.players[0].name} thắng vòng ${room.round}`;
  } else if (b > a) {
    winnerSeat = 1;
    room.players[1].wins += 1;
    room.lastWinnerSeat = 1;
    note = `${room.players[1].name} thắng vòng ${room.round}`;
  } else {
    note = `Vòng ${room.round} hòa, người thắng gần nhất vẫn đi trước vòng sau`;
  }

  const roundEntry = {
    round: room.round,
    winnerSeat,
    resultText: note,
    scoreAfterRound: `${room.players[0].wins}-${room.players[1].wins}`,
    players: room.players.map((p, seat) => ({
      seat,
      name: p.name,
      username: p.username || '',
      type: 'user',
      avatar: p.avatar || '',
      isAdmin: !!p.isAdmin,
      isVip: !!p.isVip,
      roleBadges: p.roleBadges || [],
      bid: room.current.bids[seat],
      color: colorOf(room.current.bids[seat]),
      tier: tier(p.remaining),
      remaining: p.remaining
    }))
  };

  room.lastRound = roundEntry;
  room.rounds = Array.isArray(room.rounds) ? room.rounds : [];
  room.rounds.push(roundEntry);

  room.log.push(note);
  addAdminLog('round_result', null, {
    roomCode: room.code,
    round: room.round,
    result: note,
    bids: room.current.bids,
    winnerSeat,
    score: `${room.players[0].wins}-${room.players[1].wins}`
  });

  const targetWins = room.targetWins || 5;
  if (room.players[0].wins >= targetWins || room.players[1].wins >= targetWins) {
    finishGame(room, `Có người đạt ${targetWins} điểm thắng vòng.`);
    return true;
  }

  if (room.round >= room.maxRounds) {
    finishGame(room, `Đã hết ${room.maxRounds} vòng.`);
    return true;
  }

  nextRound(room);
  return false;
}

function closeRoom(room, message = 'Phòng đã đóng.') {
  if (!room) return;
  if (room.isEvent && room.wagerLocked && !room.eventSettled) refundEventWagers(room, message);
  room.players.forEach((p) => {
    if (!p?.id) return;
    const playerSocket = io.sockets.sockets.get(p.id);
    if (!playerSocket) return;
    playerSocket.emit('roomClosed', { message, roomCode: room.code });
    playerSocket.leave(room.code);
    playerSocket.data.roomCode = undefined;
    playerSocket.data.seat = undefined;
  });
  rooms.delete(room.code);
}

function resetGame(room, freshLog = false) {
  room.started = true;
  room.finished = false;
  room.statsRecorded = false;
  room.round = 1;
  room.targetWins = room.targetWins || 5;
  room.rounds = [];
  room.firstSeat = crypto.randomInt(0, 2);
  room.lastWinnerSeat = null;
  room.phase = 'waiting_first';
  room.players.forEach(p => {
    p.remaining = 99;
    p.wins = 0;
  });
  room.current = resetCurrent();
  room.lastRound = null;
  const firstPlayerName = room.players[room.firstSeat]?.name || 'Người chơi được chọn';
  const msg = `Ván đấu bắt đầu. Vòng 1 random người đi trước: ${firstPlayerName}. Ai đạt 5 điểm thắng vòng trước sẽ thắng chung cuộc.`;
  if (freshLog) room.log = [msg];
  else room.log.push(msg);
}

io.on('connection', (socket) => {
  socket.on('login', ({ username, password }, cb) => {
    try {
      const user = getUserByUsername(username);
      if (!user || !verifyPassword(user, password || '')) {
        return cb?.({ ok: false, error: 'Sai tài khoản hoặc mật khẩu.' });
      }
      if (isUserLocked(user)) {
        return cb?.({ ok: false, error: lockedMessage(user) });
      }
      attachUserToSocket(socket, user);
      recordIpForUser(user, socket);
      checkDuplicateIpAndLock(user.lastIp, socket, 'login');
      if (isUserLocked(user)) {
        socket.data.authType = undefined;
        socket.data.userId = undefined;
        return cb?.({ ok: false, error: lockedMessage(user) });
      }
      const sessionToken = createSession(user.id);
      const rejoined = reconnectActiveRoom(socket, user.id);
      addAdminLog('login_user', socket, { action: 'Đăng nhập tài khoản', rejoinedRoom: rejoined?.code || '' });
      cb?.({ ok: true, profile: safeUser(user), sessionToken, rejoined });
      sendProfile(socket);
      broadcastAdminUsers();
      emitLeaderboardToSocket(socket);
      emitEventStateToSocket(socket);
      if (safeUser(user).isAdmin) { emitAdminUsersToSocket(socket); emitAdminSettingsToSocket(socket); emitAdminAlertsToSocket(socket); }
      if (rejoined) {
        const room = rooms.get(rejoined.code);
        if (room) emitRoom(room);
      }
    } catch (err) {
      cb?.({ ok: false, error: 'Không đăng nhập được.' });
    }
  });

  socket.on('resumeSession', ({ token }, cb) => {
    try {
      const user = getUserBySessionToken(token);
      if (!user) return cb?.({ ok: false, error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ.' });
      if (isUserLocked(user)) {
        removeSessionsForUser(user.id);
        saveDb();
        return cb?.({ ok: false, error: lockedMessage(user) });
      }
      attachUserToSocket(socket, user);
      recordIpForUser(user, socket);
      checkDuplicateIpAndLock(user.lastIp, socket, 'resume_session');
      if (isUserLocked(user)) {
        socket.data.authType = undefined;
        socket.data.userId = undefined;
        return cb?.({ ok: false, error: lockedMessage(user) });
      }
      const rejoined = reconnectActiveRoom(socket, user.id);
      addAdminLog('resume_session', socket, { action: 'Tự đăng nhập lại bằng phiên đã lưu', rejoinedRoom: rejoined?.code || '' });
      cb?.({ ok: true, profile: safeUser(user), rejoined });
      sendProfile(socket);
      broadcastAdminUsers();
      emitLeaderboardToSocket(socket);
      emitEventStateToSocket(socket);
      if (safeUser(user).isAdmin) { emitAdminUsersToSocket(socket); emitAdminSettingsToSocket(socket); emitAdminAlertsToSocket(socket); }
      if (rejoined) {
        const room = rooms.get(rejoined.code);
        if (room) emitRoom(room);
      }
    } catch (err) {
      cb?.({ ok: false, error: 'Không khôi phục được phiên đăng nhập.' });
    }
  });

  socket.on('registerAccount', ({ username, password, confirmPassword, displayName }, cb) => {
    try {
      const cleanUsername = normalizeUsername(username);
      const cleanDisplayName = cleanText(displayName || username, 24);
      if (cleanUsername.length < 3) return cb?.({ ok: false, error: 'Username cần ít nhất 3 ký tự: a-z, 0-9, dấu gạch, dấu chấm.' });
      const passwordErrorText = passwordValidationError(password);
      if (passwordErrorText) return cb?.({ ok: false, error: passwordErrorText });
      if (password !== confirmPassword) return cb?.({ ok: false, error: 'Nhập lại mật khẩu chưa khớp.' });
      if (getUserByUsername(cleanUsername)) return cb?.({ ok: false, error: 'Username này đã tồn tại.' });

      const user = makeUser(cleanUsername, password, cleanDisplayName, false);
      db.users.push(user);
      recordIpForUser(user, socket);
      checkDuplicateIpAndLock(user.lastIp, socket, 'register_account');
      saveDb();
      if (isUserLocked(user)) {
        addAdminLog('register_account_locked', socket, { username: cleanUsername, displayName: cleanDisplayName, reason: user.lockReason });
        broadcastAdminUsers();
        return cb?.({ ok: false, error: lockedMessage(user) });
      }
      attachUserToSocket(socket, user);
      const sessionToken = createSession(user.id);
      addAdminLog('register_account', socket, { username: cleanUsername, displayName: cleanDisplayName });
      cb?.({ ok: true, profile: safeUser(user), sessionToken, message: 'Đã tạo tài khoản và đăng nhập.' });
      sendProfile(socket);
      broadcastLeaderboard();
      broadcastAdminUsers();
      broadcastEventState();
    } catch (err) {
      cb?.({ ok: false, error: 'Không tạo được tài khoản.' });
    }
  });

  socket.on('getAdminLogs', ({ limit } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới xem được lịch sử đấu.' });
      const n = Math.max(20, Math.min(Number(limit) || 100, 300));
      cb?.({ ok: true, logs: getBattleLogs(n) });
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được lịch sử đấu.' });
    }
  });

  socket.on('getAdminUsers', (_payload, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới xem được danh sách tài khoản.' });
      cb?.({ ok: true, users: getAdminUsers(), alerts: getFraudAlerts(50) });
      emitAdminUsersToSocket(socket);
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được danh sách tài khoản.' });
    }
  });


  socket.on('downloadAccountsBackup', (_payload = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới tải được file backup tài khoản.' });
      const backup = buildAccountsBackup();
      const date = new Date().toISOString().slice(0, 10);
      addAdminLog('download_accounts_backup', socket, { users: backup.accounts.users.length });
      cb?.({ ok: true, filename: `accounts-backup-${date}.json`, backup });
    } catch (err) {
      cb?.({ ok: false, error: 'Không tạo được file backup.' });
    }
  });

  socket.on('restoreAccountsBackup', ({ backupText } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới khôi phục được file backup tài khoản.' });
      const text = String(backupText || '');
      if (!text.trim()) return cb?.({ ok: false, error: 'Chưa chọn file backup.' });
      if (Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) return cb?.({ ok: false, error: 'File backup quá nặng. Tối đa 2MB.' });

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        return cb?.({ ok: false, error: 'File backup không phải JSON hợp lệ.' });
      }

      const currentAdminUsername = profile.username;
      const imported = normalizeImportedAccounts(parsed);
      const previousUserCount = Array.isArray(db.users) ? db.users.length : 0;

      closeAllRoomsForRestore('Admin vừa khôi phục dữ liệu tài khoản. Phòng đã đóng, hãy tạo phòng mới.');
      db.users = imported.users;
      db.sessions = imported.sessions;
      db.settings = imported.settings;
      db.tokenTransactions = imported.tokenTransactions;
      db.eventMatches = imported.eventMatches;
      migrateDb(db);
      saveDb();

      const restoredAdmin = getUserByUsername(currentAdminUsername);
      let sessionToken = '';
      let restoredProfile = null;
      if (restoredAdmin?.isAdmin && !isUserLocked(restoredAdmin)) {
        attachUserToSocket(socket, restoredAdmin);
        sessionToken = createSession(restoredAdmin.id);
        restoredProfile = safeUser(restoredAdmin);
      }

      addAdminLog('restore_accounts_backup', socket, {
        previousUserCount,
        restoredUserCount: db.users.length,
        restoredSessionCount: db.sessions.length
      });
      broadcastLeaderboard();
      broadcastAdminUsers();
      broadcastAdminAlerts();
      broadcastAdminBattleLogs();
      broadcastEventState();
      io.sockets.sockets.forEach((s) => {
        if (s.id !== socket.id) s.emit('accountsRestored', { message: 'Admin vừa khôi phục dữ liệu tài khoản. Trang sẽ tải lại.' });
      });
      if (restoredProfile) sendProfile(socket);
      cb?.({
        ok: true,
        message: `Đã khôi phục ${db.users.length} tài khoản từ file backup. Các phòng đang mở đã được đóng.`,
        profile: restoredProfile,
        sessionToken
      });
    } catch (err) {
      cb?.({ ok: false, error: err.message || 'Không khôi phục được file backup.' });
    }
  });

  socket.on('getPlayerHistory', ({ userId, limit } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới xem được lịch sử đấu tài khoản.' });
      const data = getUserHistoryForAdmin(userId, Math.max(10, Math.min(Number(limit) || 100, 100)));
      if (!data) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      cb?.({ ok: true, ...data });
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được lịch sử đấu tài khoản.' });
    }
  });

  socket.on('deleteAccount', ({ userId } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới xóa được tài khoản.' });
      if (!userId) return cb?.({ ok: false, error: 'Thiếu tài khoản cần xóa.' });
      if (userId === profile.id) return cb?.({ ok: false, error: 'Bạn không thể xóa chính tài khoản đang đăng nhập.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      const adminCount = db.users.filter(u => u.isAdmin).length;
      if (target.isAdmin && adminCount <= 1) return cb?.({ ok: false, error: 'Không thể xóa admin cuối cùng.' });

      const deletedSummary = { username: target.username, displayName: target.displayName, isAdmin: !!target.isAdmin, lastIp: target.lastIp || '' };
      db.users = db.users.filter(u => u.id !== target.id);
      db.sessions = (db.sessions || []).filter(s => s.userId !== target.id);
      db.users.forEach((u) => {
        ensureUserFields(u);
      });

      socketsForUser(target.id).forEach((s) => {
        s.emit('accountDeleted', { message: 'Tài khoản của bạn đã bị admin xóa.' });
        s.disconnect(true);
      });

      for (const room of Array.from(rooms.values())) {
        const involved = room.players.some(p => p?.accountId === target.id);
        if (!involved) continue;
        if (room.isEvent) {
          closeRoom(room, 'Một tài khoản trong phòng Trà Nguyệt đã bị admin xóa. Phòng đóng và cược đã được hoàn.');
          continue;
        }
        room.players.forEach((p) => {
          if (p?.accountId === target.id) {
            p.accountId = null;
            p.username = 'deleted';
            p.name = `${p.name} (đã xóa tài khoản)`;
            p.connected = false;
          }
        });
        emitRoom(room);
      }

      saveDb();
      addAdminLog('delete_account', socket, { deleted: deletedSummary });
      broadcastLeaderboard();
      broadcastAdminUsers();
      cb?.({ ok: true, message: `Đã xóa tài khoản @${deletedSummary.username}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không xóa được tài khoản.' });
    }
  });

  socket.on('unlockAccount', ({ userId } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới mở khóa tài khoản.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      ensureUserFields(target);
      if (!target.isLocked) return cb?.({ ok: true, message: 'Tài khoản này hiện không bị khóa.' });

      const old = {
        username: target.username,
        displayName: target.displayName,
        reason: target.lockReason,
        lockedIp: target.lockedIp || target.lastIp || ''
      };
      target.isLocked = false;
      target.lockReason = '';
      target.lockedAt = '';
      target.lockedBy = '';
      const ip = target.lockedIp || target.lastIp || '';
      target.lockedIp = '';
      updateFraudAlertResolution(ip, getUserById(profile.id));
      saveDb();
      addAdminLog('unlock_account', socket, { unlocked: old });
      broadcastAdminUsers();
      broadcastAdminAlerts();
      cb?.({ ok: true, message: `Đã mở khóa tài khoản @${target.username}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không mở khóa được tài khoản.' });
    }
  });

  socket.on('createAccount', ({ username, password, displayName, isAdmin, isVip, isStaff, isManager }, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới được tạo tài khoản.' });

      const cleanUsername = normalizeUsername(username);
      const cleanDisplayName = cleanText(displayName || username, 24);
      if (cleanUsername.length < 3) return cb?.({ ok: false, error: 'Username cần ít nhất 3 ký tự: a-z, 0-9, dấu gạch, dấu chấm.' });
      const passwordErrorText = passwordValidationError(password);
      if (passwordErrorText) return cb?.({ ok: false, error: passwordErrorText });
      if (getUserByUsername(cleanUsername)) return cb?.({ ok: false, error: 'Username này đã tồn tại.' });

      const user = makeUser(cleanUsername, password, cleanDisplayName, !!isAdmin, !!isVip, !!isStaff, !!isManager);
      db.users.push(user);
      saveDb();
      addAdminLog('create_account', socket, {
        createdUsername: cleanUsername,
        createdDisplayName: cleanDisplayName,
        createdIsAdmin: !!isAdmin,
        createdIsVip: !!isVip,
        createdIsStaff: !!isStaff,
        createdIsManager: !!isManager
      });
      cb?.({ ok: true, user: safeUser(user), message: `Đã tạo tài khoản ${cleanUsername}.` });
      broadcastLeaderboard();
      broadcastAdminUsers();
    } catch (err) {
      cb?.({ ok: false, error: 'Không tạo được tài khoản.' });
    }
  });


  socket.on('toggleVip', ({ userId, isVip } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới chỉnh VIP.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      target.isVip = !!isVip;
      ensureUserFields(target);
      saveDb();

      // Cập nhật ngay nếu tài khoản đang ngồi trong phòng.
      for (const room of rooms.values()) {
        let changed = false;
        room.players.forEach((p) => {
          if (p?.accountId === target.id) {
            p.isVip = !!target.isVip;
            p.roleBadges = roleBadgesForUser(target);
            changed = true;
          }
        });
        if (changed) emitRoom(room);
      }

      socketsForUser(target.id).forEach((s) => sendProfile(s));
      addAdminLog('toggle_vip', socket, { username: target.username, isVip: !!target.isVip });
      broadcastAdminUsers();
      broadcastLeaderboard();
      cb?.({ ok: true, message: `${target.displayName} ${target.isVip ? 'đã được cấp VIP' : 'đã bị gỡ VIP'}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không chỉnh được VIP.' });
    }
  });


  socket.on('toggleTeaBlackWhite', ({ userId, isTeaBlackWhite } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ Admin mới chỉnh role Tea Black White tại bảng tài khoản.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      target.isTeaBlackWhite = !!isTeaBlackWhite;
      saveDb();
      addAdminLog('toggle_tea_black_white', socket, { username: target.username, isTeaBlackWhite: target.isTeaBlackWhite });
      socketsForUser(target.id).forEach(sendProfile);
      for (const room of rooms.values()) {
        let changed = false;
        room.players.forEach((p) => {
          if (p?.accountId === target.id) {
            p.isTeaBlackWhite = target.isTeaBlackWhite;
            changed = true;
          }
        });
        if (changed) emitRoom(room);
      }
      broadcastAdminUsers();
      broadcastEventState();
      cb?.({ ok: true, message: `${target.displayName} ${target.isTeaBlackWhite ? 'đã được cấp' : 'đã bị gỡ'} role Tea Black White.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không chỉnh được role Tea Black White.' });
    }
  });

  socket.on('toggleStaff', ({ userId, isStaff } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới chỉnh role Tea Staff.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      if (target.isAdmin) return cb?.({ ok: false, error: 'Không cần cấp Tea Staff cho tài khoản admin.' });
      target.isStaff = !!isStaff;
      if (target.isStaff) target.isManager = false;
      ensureUserFields(target);
      saveDb();
      for (const room of rooms.values()) {
        room.players.forEach(p => {
          if (p?.accountId === target.id) {
            p.isStaff = target.isStaff;
            p.isManager = target.isManager;
            p.roleBadges = roleBadgesForUser(target);
          }
        });
      }
      socketsForUser(target.id).forEach(sendProfile);
      addAdminLog('toggle_staff', socket, { username: target.username, isStaff: target.isStaff });
      broadcastAdminUsers();
      broadcastEventState();
      emitAllRooms();
      cb?.({ ok: true, message: `${target.displayName} ${target.isStaff ? 'đã được cấp Tea Staff' : 'đã bị gỡ Tea Staff'}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không chỉnh được role Tea Staff.' });
    }
  });

  socket.on('toggleManager', ({ userId, isManager } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới chỉnh role Tea Manager.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      if (target.isAdmin) return cb?.({ ok: false, error: 'Không cần cấp Tea Manager cho tài khoản admin.' });
      target.isManager = !!isManager;
      if (target.isManager) target.isStaff = false;
      ensureUserFields(target);
      saveDb();
      for (const room of rooms.values()) {
        room.players.forEach(p => {
          if (p?.accountId === target.id) {
            p.isStaff = target.isStaff;
            p.isManager = target.isManager;
            p.roleBadges = roleBadgesForUser(target);
          }
        });
      }
      socketsForUser(target.id).forEach(sendProfile);
      addAdminLog('toggle_manager', socket, { username: target.username, isManager: target.isManager });
      broadcastAdminUsers();
      broadcastEventState();
      emitAllRooms();
      cb?.({ ok: true, message: `${target.displayName} ${target.isManager ? 'đã được cấp Tea Manager' : 'đã bị gỡ Tea Manager'}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không chỉnh được role Tea Manager.' });
    }
  });

  socket.on('adminSetUserPassword', ({ userId, newPassword } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới đặt lại mật khẩu tài khoản.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });

      const passwordErrorText = passwordValidationError(newPassword, 'Mật khẩu mới');
      if (passwordErrorText) return cb?.({ ok: false, error: passwordErrorText });

      setUserPassword(target, newPassword);
      // Khi admin reset mật khẩu, xóa phiên đăng nhập cũ để tài khoản phải đăng nhập lại bằng mật khẩu mới.
      db.sessions = (db.sessions || []).filter(s => s.userId !== target.id);
      saveDb();

      socketsForUser(target.id).forEach((s) => {
        if (s.id !== socket.id) {
          s.emit('passwordResetByAdmin', { message: 'Mật khẩu tài khoản của bạn đã được admin đặt lại. Hãy đăng nhập lại.' });
          s.disconnect(true);
        }
      });

      addAdminLog('admin_set_user_password', socket, { targetUsername: target.username, targetDisplayName: target.displayName });
      broadcastAdminUsers();
      cb?.({ ok: true, message: `Đã đặt lại mật khẩu cho @${target.username}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không đặt lại được mật khẩu.' });
    }
  });

  socket.on('changePassword', ({ oldPassword, newPassword, confirmPassword }, cb) => {
    try {
      const profile = requireAuth(socket, cb);
      if (!profile) return;
      const user = getUserById(socket.data.userId);
      if (!user) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      if (!verifyPassword(user, oldPassword || '')) return cb?.({ ok: false, error: 'Mật khẩu cũ không đúng.' });
      const passwordErrorText = passwordValidationError(newPassword, 'Mật khẩu mới');
      if (passwordErrorText) return cb?.({ ok: false, error: passwordErrorText });
      if (newPassword !== confirmPassword) return cb?.({ ok: false, error: 'Nhập lại mật khẩu mới chưa khớp.' });
      if (oldPassword === newPassword) return cb?.({ ok: false, error: 'Mật khẩu mới không được trùng mật khẩu cũ.' });

      setUserPassword(user, newPassword);
      saveDb();
      addAdminLog('change_password', socket, { action: 'Đổi mật khẩu' });
      cb?.({ ok: true, message: 'Đã đổi mật khẩu. Lần sau hãy đăng nhập bằng mật khẩu mới.' });
    } catch (err) {
      cb?.({ ok: false, error: 'Không đổi được mật khẩu.' });
    }
  });

  socket.on('updateProfile', ({ displayName, avatar, clearAvatar }, cb) => {
    try {
      const profile = requireAuth(socket, cb);
      if (!profile) return;

      const newName = cleanText(displayName, 24);
      const user = getUserById(socket.data.userId);
      if (!user) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      const wantsAvatarChange = !!clearAvatar || avatar !== undefined;
      const canChangeMedia = !!user.isAdmin || !!user.isVip;
      if (wantsAvatarChange && !canChangeMedia) {
        return cb?.({ ok: false, error: 'Chỉ có tài khoản VIP mới có quyền thay đổi avatar' });
      }

      if (newName) user.displayName = newName;
      if (wantsAvatarChange) {
        if (clearAvatar) user.avatar = '';
        else if (avatar !== undefined) user.avatar = cleanImage(avatar, MAX_AVATAR_BYTES);
      }
      saveDb();
      cb?.({ ok: true, profile: safeUser(user) });

      addAdminLog('update_profile', socket, {
        displayName: newName || profile.displayName,
        changedAvatar: !!clearAvatar || avatar !== undefined
      });
      sendProfile(socket);
      broadcastLeaderboard();

      const code = socket.data.roomCode;
      const seat = socket.data.seat;
      const room = rooms.get(code);
      if (room && seat !== undefined && room.players[seat] && room.players[seat].id === socket.id) {
        const updated = profileForPlayer(socket);
        room.players[seat].name = updated.name;
        room.players[seat].avatar = updated.avatar;
        room.players[seat].isAdmin = !!updated.isAdmin;
        room.players[seat].isVip = !!updated.isVip;
        room.players[seat].isStaff = !!updated.isStaff;
        room.players[seat].isManager = !!updated.isManager;
        room.players[seat].isTeaBlackWhite = !!updated.isTeaBlackWhite;
        room.players[seat].roleBadges = updated.roleBadges || [];
        emitRoom(room);
      }
    } catch (err) {
      cb?.({ ok: false, error: err.message || 'Không cập nhật được hồ sơ.' });
    }
  });

  socket.on('getProfile', (cb) => {
    const profile = currentProfile(socket);
    if (!profile) return cb?.({ ok: false, error: 'Chưa đăng nhập.' });
    cb?.({ ok: true, profile });
    sendProfile(socket);
    emitLeaderboardToSocket(socket);
    emitEventStateToSocket(socket);
  });

  socket.on('getEventState', (_payload, cb) => {
    try {
      const payload = eventStatePayload(socket);
      cb?.({ ok: true, ...payload });
      emitEventStateToSocket(socket);
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được thông tin event.' });
    }
  });

  socket.on('getAccountCreationStats', (_payload, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!canViewAccountCreationStats(profile)) {
        return cb?.({ ok: false, error: 'Chỉ Tea Manager hoặc Admin mới xem được thống kê tài khoản.' });
      }
      cb?.({ ok: true, ...getAccountCreationStats() });
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được thống kê tài khoản.' });
    }
  });

  socket.on('updateEventSettings', ({ eventEnabled, eventName, eventStartAt, eventEndAt, eventMaxBet } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới chỉnh được event.' });
      const settings = appSettings();
      if (typeof eventEnabled === 'boolean') settings.eventEnabled = eventEnabled;
      if (eventName !== undefined) settings.eventName = cleanText(eventName, 60) || DEFAULT_EVENT_NAME;
      if (eventStartAt !== undefined) settings.eventStartAt = cleanText(eventStartAt, 40);
      if (eventEndAt !== undefined) settings.eventEndAt = cleanText(eventEndAt, 40);
      if (eventMaxBet !== undefined) {
        const value = Number(eventMaxBet);
        if (!Number.isSafeInteger(value) || value < 1 || value > MAX_EVENT_WAGER) {
          return cb?.({ ok: false, error: `Cược tối đa phải là số nguyên từ 1 đến ${MAX_EVENT_WAGER.toLocaleString('vi-VN')} TeaCoin.` });
        }
        settings.eventMaxBet = value;
      }
      if (settings.eventStartAt && settings.eventEndAt && Date.parse(settings.eventEndAt) <= Date.parse(settings.eventStartAt)) {
        return cb?.({ ok: false, error: 'Thời gian kết thúc phải sau thời gian bắt đầu.' });
      }
      db.settings = normalizeSettings(settings);
      saveDb();
      addAdminLog('update_event_settings', socket, { ...db.settings, seasonFund: undefined });
      broadcastEventState();
      cb?.({ ok: true, event: eventStatePayload(socket).event, message: 'Đã lưu cài đặt event.' });
    } catch (err) {
      cb?.({ ok: false, error: 'Không lưu được cài đặt event.' });
    }
  });

  socket.on('grantTokens', ({ username, amount, reason } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!canGrantTokens(profile)) return cb?.({ ok: false, error: 'Chỉ Tea Staff, Tea Manager hoặc Admin mới được thêm TeaCoin.' });
      const target = getUserByUsername(username);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản nhận TeaCoin.' });
      const value = Number(amount);
      if (!Number.isSafeInteger(value) || value < 1 || value > 1000000000) return cb?.({ ok: false, error: 'Số TeaCoin phải là số nguyên từ 1 đến 1.000.000.000.' });
      ensureUserFields(target);
      target.tokenBalance += value;
      const entry = addTokenTransaction('grant', {
        target: { accountId: target.id, username: target.username, displayName: target.displayName },
        amount: value,
        balanceAfter: target.tokenBalance,
        reason: reason || 'Cấp TeaCoin event',
        public: true
      }, socket);
      saveDb();
      addAdminLog('grant_tokens', socket, { targetUsername: target.username, amount: value, balanceAfter: target.tokenBalance, reason: entry.reason });
      socketsForUser(target.id).forEach(sendProfile);
      broadcastAdminUsers();
      broadcastEventState();
      cb?.({ ok: true, message: `Đã thêm ${value.toLocaleString('vi-VN')} TeaCoin cho ${target.displayName}.`, transaction: entry });
    } catch (err) {
      cb?.({ ok: false, error: 'Không thêm được TeaCoin.' });
    }
  });


  socket.on('deductTeaCoins', ({ username, amount, reason } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!canDeductTeaCoins(profile)) return cb?.({ ok: false, error: 'Chỉ Tea Manager hoặc Admin mới được trừ TeaCoin.' });
      const target = getUserByUsername(username);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản cần trừ TeaCoin.' });
      if (!profile.isAdmin && (target.isAdmin || target.isManager)) {
        return cb?.({ ok: false, error: 'Tea Manager không thể trừ TeaCoin của Admin hoặc Tea Manager khác.' });
      }
      const value = Number(amount);
      const cleanReason = cleanText(reason, 160);
      if (!Number.isSafeInteger(value) || value < 1 || value > 1000000000) {
        return cb?.({ ok: false, error: 'Số TeaCoin phải là số nguyên từ 1 đến 1.000.000.000.' });
      }
      if (!cleanReason) return cb?.({ ok: false, error: 'Bắt buộc nhập lý do trừ TeaCoin.' });
      ensureUserFields(target);
      if (target.tokenBalance < value) {
        return cb?.({ ok: false, error: `${target.displayName} chỉ có ${target.tokenBalance.toLocaleString('vi-VN')} TeaCoin.` });
      }
      target.tokenBalance -= value;
      const entry = addTokenTransaction('deduct', {
        target: { accountId: target.id, username: target.username, displayName: target.displayName },
        amount: -value,
        balanceAfter: target.tokenBalance,
        reason: cleanReason,
        public: true
      }, socket);
      saveDb();
      addAdminLog('deduct_teacoins', socket, {
        targetUsername: target.username,
        amount: value,
        balanceAfter: target.tokenBalance,
        reason: cleanReason
      });
      socketsForUser(target.id).forEach(sendProfile);
      broadcastAdminUsers();
      broadcastEventState();
      cb?.({ ok: true, message: `Đã trừ ${value.toLocaleString('vi-VN')} TeaCoin của ${target.displayName}.`, transaction: entry });
    } catch (err) {
      cb?.({ ok: false, error: 'Không trừ được TeaCoin.' });
    }
  });

  socket.on('setTeaBlackWhiteRole', ({ username, enabled = true } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!canGrantTeaBlackWhite(profile)) return cb?.({ ok: false, error: 'Chỉ Tea Staff, Tea Manager hoặc Admin mới được cấp role Tea Black White.' });
      const target = getUserByUsername(username);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      const nextValue = enabled !== false;
      if (!nextValue && !canRemoveTeaBlackWhite(profile)) {
        return cb?.({ ok: false, error: 'Chỉ Tea Manager hoặc Admin mới được gỡ role Tea Black White.' });
      }
      ensureUserFields(target);
      if (target.isTeaBlackWhite === nextValue) {
        return cb?.({ ok: true, message: `${target.displayName} ${nextValue ? 'đã có' : 'không có'} role Tea Black White.` });
      }
      target.isTeaBlackWhite = nextValue;
      const entry = addTokenTransaction(nextValue ? 'tea_role_grant' : 'tea_role_revoke', {
        target: { accountId: target.id, username: target.username, displayName: target.displayName },
        amount: 0,
        reason: nextValue ? 'Cấp role người chơi event' : 'Gỡ role người chơi event',
        public: false,
        details: { enabled: nextValue }
      }, socket);
      saveDb();
      addAdminLog(nextValue ? 'grant_tea_black_white' : 'revoke_tea_black_white', socket, {
        targetUsername: target.username,
        enabled: nextValue
      });
      socketsForUser(target.id).forEach(sendProfile);
      for (const room of rooms.values()) {
        let changed = false;
        room.players.forEach((p) => {
          if (p?.accountId === target.id) {
            p.isTeaBlackWhite = nextValue;
            changed = true;
          }
        });
        if (changed) emitRoom(room);
      }
      broadcastAdminUsers();
      broadcastEventState();
      cb?.({ ok: true, message: `${nextValue ? 'Đã cấp' : 'Đã gỡ'} role Tea Black White ${nextValue ? 'cho' : 'khỏi'} ${target.displayName}.`, transaction: entry });
    } catch (err) {
      cb?.({ ok: false, error: 'Không cập nhật được role Tea Black White.' });
    }
  });

  socket.on('managerRenamePlayer', ({ username, displayName } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!canRenamePlayers(profile)) return cb?.({ ok: false, error: 'Chỉ Tea Manager hoặc Admin mới đổi được tên người chơi trong event.' });
      const target = getUserByUsername(username);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      if (!profile.isAdmin && (target.isAdmin || target.isManager)) return cb?.({ ok: false, error: 'Tea Manager không thể đổi tên Admin hoặc Tea Manager khác.' });
      const newName = cleanText(displayName, 24);
      if (!newName) return cb?.({ ok: false, error: 'Tên hiển thị không được để trống.' });
      const oldName = target.displayName;
      target.displayName = newName;
      addTokenTransaction('rename', {
        target: { accountId: target.id, username: target.username, displayName: newName },
        amount: 0,
        reason: `${oldName} → ${newName}`,
        details: { oldName, newName }
      }, socket);
      saveDb();
      addAdminLog('manager_rename_player', socket, { targetUsername: target.username, oldName, newName });
      socketsForUser(target.id).forEach(sendProfile);
      for (const room of rooms.values()) {
        let changed = false;
        room.players.forEach(p => { if (p?.accountId === target.id) { p.name = newName; changed = true; } });
        if (changed) emitRoom(room);
      }
      broadcastAdminUsers();
      broadcastLeaderboard();
      broadcastEventState();
      cb?.({ ok: true, message: `Đã đổi tên @${target.username} thành ${newName}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không đổi được tên người chơi.' });
    }
  });

  socket.on('getLeaderboard', (_payload, cb) => {
    try {
      const payload = leaderboardPayloadForSocket(socket);
      cb?.({ ok: true, ...payload });
      emitLeaderboardToSocket(socket);
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được bảng xếp hạng.' });
    }
  });

  socket.on('getAdminSettings', (_payload, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới xem được cài đặt hiển thị.' });
      const payload = adminSettingsPayload();
      cb?.({ ok: true, ...payload });
      emitAdminSettingsToSocket(socket);
    } catch (err) {
      cb?.({ ok: false, error: 'Không tải được cài đặt.' });
    }
  });

  socket.on('adminAnnouncement', ({ message } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới gửi thông báo toàn server.' });
      const cleanMessage = cleanText(message, 240);
      if (!cleanMessage) return cb?.({ ok: false, error: 'Nhập nội dung thông báo trước đã.' });
      const payload = {
        senderName: profile.displayName || profile.username || 'Admin',
        senderUsername: profile.username || '',
        message: cleanMessage,
        at: new Date().toISOString()
      };
      addAdminLog('admin_announcement', socket, { message: cleanMessage });
      io.emit('adminAnnouncement', payload);
      cb?.({ ok: true, message: 'Đã gửi thông báo tới toàn bộ người chơi.' });
    } catch (err) {
      cb?.({ ok: false, error: 'Không gửi được thông báo.' });
    }
  });

  socket.on('updateAdminSettings', ({ leaderboardPublic, matchLogPublic } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới chỉnh được cài đặt hiển thị.' });
      const settings = appSettings();
      if (typeof leaderboardPublic === 'boolean') settings.leaderboardPublic = leaderboardPublic;
      if (typeof matchLogPublic === 'boolean') settings.matchLogPublic = matchLogPublic;
      db.settings = settings;
      saveDb();
      addAdminLog('update_admin_settings', socket, { leaderboardPublic: settings.leaderboardPublic, matchLogPublic: settings.matchLogPublic });
      broadcastLeaderboard();
      broadcastAdminSettings();
      cb?.({ ok: true, settings, message: 'Đã lưu cài đặt hiển thị.' });
    } catch (err) {
      cb?.({ ok: false, error: 'Không lưu được cài đặt.' });
    }
  });

  socket.on('adminSetWinStreak', ({ userId, currentWinStreak } = {}, cb) => {
    try {
      const profile = currentProfile(socket);
      if (!profile?.isAdmin) return cb?.({ ok: false, error: 'Chỉ admin mới chỉnh được điểm bảng xếp hạng.' });
      const target = getUserById(userId);
      if (!target) return cb?.({ ok: false, error: 'Không tìm thấy tài khoản.' });
      const value = Number(currentWinStreak);
      if (!Number.isInteger(value) || value < 0 || value > 999) return cb?.({ ok: false, error: 'Chuỗi thắng phải là số nguyên từ 0 đến 999.' });
      ensureUserFields(target);
      const oldValue = target.currentWinStreak || 0;
      target.currentWinStreak = value;
      target.bestWinStreak = Math.max(Number(target.bestWinStreak || 0), value);
      saveDb();
      socketsForUser(target.id).forEach((s) => sendProfile(s));
      addAdminLog('admin_set_win_streak', socket, { username: target.username, oldValue, newValue: value });
      broadcastLeaderboard();
      broadcastAdminUsers();
      emitAllRooms();
      cb?.({ ok: true, message: `Đã chỉnh chuỗi thắng của ${target.displayName} thành ${value}.` });
    } catch (err) {
      cb?.({ ok: false, error: 'Không chỉnh được điểm bảng xếp hạng.' });
    }
  });
  socket.on('createEventRoom', ({ wager } = {}, cb) => {
    try {
      const profile = requireAuth(socket, cb);
      if (!profile) return;
      const time = eventTimeState();
      if (!time.active) return cb?.({ ok: false, error: time.message });
      const checked = validateEventWager(wager);
      if (!checked.ok) return cb?.({ ok: false, error: checked.error });
      const user = getUserById(profile.id);
      if (!user || Number(user.tokenBalance || 0) < checked.wager) return cb?.({ ok: false, error: 'Bạn không đủ TeaCoin cho mức cược này.' });

      let code = makeCode();
      while (rooms.has(code)) code = makeCode();
      const player = profileForPlayer(socket);
      const room = {
        code,
        isEvent: true,
        wager: checked.wager,
        wagerLocked: false,
        eventSettled: false,
        eventMatchId: '',
        eventSettlement: null,
        started: false,
        finished: false,
        statsRecorded: false,
        maxRounds: 9,
        targetWins: 5,
        round: 1,
        firstSeat: 0,
        lastWinnerSeat: null,
        phase: 'lobby',
        players: [{ id: socket.id, ...player, remaining: 99, wins: 0, connected: true }, null],
        current: resetCurrent(),
        lastRound: null,
        rounds: [],
        log: [`${player.name} đã tạo phòng Trà Nguyệt ${code} với mức cược ${checked.wager.toLocaleString('vi-VN')} TeaCoin/người`]
      };
      rooms.set(code, room);
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.seat = 0;
      addAdminLog('create_event_room', socket, { roomCode: code, wager: checked.wager });
      cb?.({ ok: true, code, seat: 0 });
      emitRoom(room);
      emitRoomEffect(room, room.players[0], 'tạo phòng Trà Nguyệt');
    } catch (err) {
      cb?.({ ok: false, error: 'Không tạo được phòng Trà Nguyệt.' });
    }
  });

  socket.on('joinEventRoom', ({ code } = {}, cb) => {
    try {
      const profile = requireAuth(socket, cb);
      if (!profile) return;
      const time = eventTimeState();
      if (!time.active) return cb?.({ ok: false, error: time.message });
      code = String(code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room || !room.isEvent) return cb?.({ ok: false, error: 'Không tìm thấy phòng Trà Nguyệt.' });
      if (room.started) return cb?.({ ok: false, error: 'Ván đã bắt đầu.' });
      if (room.players[1]?.connected) return cb?.({ ok: false, error: 'Phòng đã đủ 2 người.' });
      if (room.players[0]?.accountId === profile.id) return cb?.({ ok: false, error: 'Bạn không thể tự vào phòng của chính mình bằng cùng tài khoản.' });
      const user = getUserById(profile.id);
      if (!user || Number(user.tokenBalance || 0) < Number(room.wager || 0)) return cb?.({ ok: false, error: 'Bạn không đủ TeaCoin cho mức cược của phòng.' });
      const player = profileForPlayer(socket);
      room.players[1] = { id: socket.id, ...player, remaining: 99, wins: 0, connected: true };
      room.log.push(`${player.name} đã vào phòng Trà Nguyệt`);
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.seat = 1;
      addAdminLog('join_event_room', socket, { roomCode: code, wager: room.wager });
      cb?.({ ok: true, code, seat: 1 });
      emitRoom(room);
      emitRoomEffect(room, room.players[1], 'vào phòng Trà Nguyệt');
    } catch (err) {
      cb?.({ ok: false, error: 'Không vào được phòng Trà Nguyệt.' });
    }
  });

  socket.on('createRoom', (cb) => {
    try {
      const profile = requireAuth(socket, cb);
      if (!profile) return;

      let code = makeCode();
      while (rooms.has(code)) code = makeCode();

      const p = profileForPlayer(socket);
      const room = {
        code,
        started: false,
        finished: false,
        statsRecorded: false,
        maxRounds: 9,
        targetWins: 5,
        round: 1,
        firstSeat: 0,
        lastWinnerSeat: null,
        phase: 'lobby',
        players: [
          { id: socket.id, ...p, remaining: 99, wins: 0, connected: true },
          null
        ],
        current: resetCurrent(),
        lastRound: null,
        rounds: [],
        log: [`${p.name} đã tạo phòng ${code}`]
      };

      addAdminLog('create_room', socket, { roomCode: code, player: p.name });

      rooms.set(code, room);
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.seat = 0;
      cb?.({ ok: true, code, seat: 0 });
      emitRoom(room);
      emitRoomEffect(room, room.players[0], 'tạo phòng');
    } catch (err) {
      cb?.({ ok: false, error: 'Không tạo được phòng.' });
    }
  });

  socket.on('joinRoom', ({ code }, cb) => {
    try {
      const profile = requireAuth(socket, cb);
      if (!profile) return;

      code = String(code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return cb?.({ ok: false, error: 'Không tìm thấy phòng.' });
      if (room.isEvent) return cb?.({ ok: false, error: 'Đây là phòng Trà Nguyệt. Hãy vào bằng mục Đen Trắng Trong Tách Trà Có Trăng Và Sao.' });

      if (profile.type === 'user') {
        const existingSeat = room.players.findIndex(p => p?.accountId === profile.id);
        if (existingSeat !== -1) {
          const rejoined = replaceSeatSocket(room, existingSeat, socket);
          cb?.({ ok: true, code, seat: existingSeat, rejoined });
          emitRoom(room);
          return;
        }
      }

      if (room.players[1] && room.players[1].connected) return cb?.({ ok: false, error: 'Phòng đã đủ 2 người.' });
      if (room.started) return cb?.({ ok: false, error: 'Ván đã bắt đầu.' });

      const p = profileForPlayer(socket);
      room.players[1] = { id: socket.id, ...p, remaining: 99, wins: 0, connected: true };
      room.log.push(`${p.name} đã vào phòng`);
      addAdminLog('join_room', socket, { roomCode: code, player: p.name });
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.seat = 1;
      cb?.({ ok: true, code, seat: 1 });
      emitRoom(room);
      emitRoomEffect(room, room.players[1], 'vào phòng');
    } catch (err) {
      cb?.({ ok: false, error: 'Không vào được phòng.' });
    }
  });

  socket.on('leaveRoom', (cb) => {
    const owned = ownedRoomAndSeat(socket, cb);
    if (!owned) return;
    const { room, seat } = owned;
    const name = room.players[seat]?.name || 'Một người chơi';
    addAdminLog('leave_room', socket, { roomCode: room.code, seat, player: name });
    cb?.({ ok: true });
    if (room.isEvent && room.started && room.wagerLocked && !room.eventSettled) {
      const opponentSeat = seat === 0 ? 1 : 0;
      room.players[opponentSeat].wins = room.targetWins || 5;
      room.log.push(`${name} rời ván event và bị xử thua.`);
      finishGame(room, `${name} rời phòng giữa ván event và bị xử thua.`);
      return;
    }
    closeRoom(room, `${name} đã rời phòng. Phòng đã được đóng, hãy tạo phòng mới nếu muốn chơi.`);
  });

  socket.on('startGame', (cb) => {
    const owned = ownedRoomAndSeat(socket, cb);
    if (!owned) return;
    const { room, seat } = owned;
    if (seat !== 0) return cb?.({ ok: false, error: 'Chỉ chủ phòng được bắt đầu.' });
    if (!room.players[0] || !room.players[1]) return cb?.({ ok: false, error: 'Cần đủ 2 người.' });
    if (room.isEvent) {
      const lockResult = lockEventWagers(room);
      if (!lockResult.ok) return cb?.({ ok: false, error: lockResult.error });
    }

    resetGame(room, false);
    addAdminLog('start_game', socket, {
      roomCode: room.code,
      players: room.players.map(p => ({ name: p.name, type: 'user', username: p.username }))
    });
    cb?.({ ok: true });
    emitRoom(room);
  });

  socket.on('submitBid', ({ bid }, cb) => {
    const owned = ownedRoomAndSeat(socket, cb);
    if (!owned) return;
    const { room, seat } = owned;
    if (!canSubmit(room, seat)) return cb?.({ ok: false, error: 'Chưa tới lượt bạn hoặc bạn đã gửi điểm.' });

    bid = Number(bid);
    if (!Number.isInteger(bid)) return cb?.({ ok: false, error: 'Điểm phải là số nguyên.' });
    if (bid < 0) return cb?.({ ok: false, error: 'Không được nhập số âm.' });
    if (bid > room.players[seat].remaining) return cb?.({ ok: false, error: 'Không đủ điểm còn lại.' });
    if (bid > 99) return cb?.({ ok: false, error: 'Tối đa 99 điểm.' });

    room.current.bids[seat] = bid;
    room.players[seat].remaining -= bid;
    room.current.publicInfo[seat] = {
      color: colorOf(bid),
      tier: tier(room.players[seat].remaining)
    };

    const p = room.players[seat];
    const movePublicInfo = {
      seat,
      playerName: p.name,
      playerLabel: `Người chơi ${seat + 1}`,
      color: colorOf(bid),
      tier: tier(p.remaining),
      round: room.round,
      remainingTier: tier(p.remaining)
    };
    room.log.push(`${p.name} đã gửi điểm: ${colorOf(bid)}, mốc ${tier(p.remaining)}`);
    io.to(room.code).emit('playerMoveNotice', movePublicInfo);
    addAdminLog('submit_bid', socket, {
      roomCode: room.code,
      round: room.round,
      seat,
      player: p.name,
      bid,
      color: colorOf(bid),
      remaining: p.remaining,
      tier: tier(p.remaining)
    });

    let ended = false;
    if (room.phase === 'waiting_first') {
      room.phase = 'waiting_second';
    } else if (room.phase === 'waiting_second') {
      ended = finishRound(room);
    }

    cb?.({ ok: true });
    if (!ended && rooms.has(room.code)) emitRoom(room);
  });

  socket.on('restartGame', (cb) => {
    cb?.({ ok: false, error: 'Ván kết thúc sẽ tự đưa 2 người chơi ra khỏi phòng. Hãy tạo phòng mới để chơi tiếp.' });
  });

  socket.on('disconnect', () => {
    const disconnectedUserId = socket.data.authType === 'user' ? socket.data.userId : null;
    const code = socket.data.roomCode;
    const seat = socket.data.seat;
    const room = rooms.get(code);

    if (room && seat !== undefined && room.players[seat] && room.players[seat].id === socket.id) {
      room.players[seat].connected = false;
      room.log.push(`${room.players[seat].name} đã thoát`);
      addAdminLog('disconnect', socket, { roomCode: code, seat, player: room.players[seat].name });
      emitRoom(room);

      setTimeout(() => {
        const r = rooms.get(code);
        if (!r) return;
        const anyConnected = r.players.some(p => p?.connected);
        if (!anyConnected) closeRoom(r, 'Cả hai người chơi đã mất kết nối quá lâu. Phòng đã đóng và cược event (nếu có) đã được hoàn.');
      }, 10 * 60 * 1000);
    }

    if (disconnectedUserId) {
      setTimeout(() => {
        broadcastAdminUsers();
      }, 150);
    }
  });
});

async function startServer() {
  try {
    db = await initDb();
    reconcileInterruptedEventMatches();
    server.listen(PORT, () => {
      console.log(`Đen Trắng II đang chạy tại http://localhost:${PORT}`);
      console.log(USE_POSTGRES ? 'Chế độ lưu dữ liệu: Neon/Postgres' : 'Chế độ lưu dữ liệu: file JSON local');
    });
  } catch (err) {
    console.error('Không khởi động được server:', err);
    process.exit(1);
  }
}

startServer();
