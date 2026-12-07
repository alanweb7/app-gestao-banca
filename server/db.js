/**
 * Camada de acesso ao banco SQLite local.
 * Arquivo: data/masaniello.db (criado automaticamente na primeira execução).
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'masaniello.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
    id                      INTEGER PRIMARY KEY CHECK (id = 1),
    initial_bank            REAL NOT NULL,
    target_bank             REAL NOT NULL,
    default_payout          REAL NOT NULL,
    cycle_capital           REAL NOT NULL,
    projection_mode         TEXT NOT NULL DEFAULT 'masaniello',
    current_cycle_number    INTEGER NOT NULL DEFAULT 1,
    cycle_locked            INTEGER NOT NULL DEFAULT 0,
    manual_stake_override   REAL,
    updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS operations (
    id              INTEGER PRIMARY KEY,
    cycle           INTEGER NOT NULL,
    time            TEXT NOT NULL,
    stake           REAL NOT NULL,
    payout          REAL NOT NULL,
    result          TEXT NOT NULL CHECK (result IN ('WIN', 'LOSS')),
    pnl             REAL NOT NULL,
    resulting_bank  REAL NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS app_meta (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_operations_cycle ON operations(cycle);
`);

const DEFAULT_SETTINGS = {
    initialBank: 255.0,
    targetBank: 500.0,
    defaultPayout: 85,
    cycleCapital: 25.0,
    projectionMode: 'masaniello',
    currentCycleNumber: 1,
    cycleLocked: 0,
    manualStakeOverride: null
};

/** Garante a linha única de configurações (id = 1). */
(function ensureSettings() {
    const row = db.prepare('SELECT id FROM settings WHERE id = 1').get();
    if (!row) {
        db.prepare(`
            INSERT INTO settings (id, initial_bank, target_bank, default_payout, cycle_capital,
                                  projection_mode, current_cycle_number, cycle_locked, manual_stake_override)
            VALUES (1, @initialBank, @targetBank, @defaultPayout, @cycleCapital,
                    @projectionMode, @currentCycleNumber, @cycleLocked, @manualStakeOverride)
        `).run(DEFAULT_SETTINGS);
    }

    const created = db.prepare("SELECT value FROM app_meta WHERE key = 'created_at'").get();
    if (!created) {
        db.prepare("INSERT INTO app_meta (key, value) VALUES ('created_at', datetime('now'))").run();
    }
})();

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

function getSettings() {
    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get();
    if (!row) return { ...DEFAULT_SETTINGS };

    return {
        initialBank: row.initial_bank,
        targetBank: row.target_bank,
        defaultPayout: row.default_payout,
        cycleCapital: row.cycle_capital,
        projectionMode: row.projection_mode,
        currentCycleNumber: row.current_cycle_number,
        cycleLocked: row.cycle_locked,
        manualStakeOverride: row.manual_stake_override
    };
}

function listOperations() {
    return db.prepare('SELECT * FROM operations ORDER BY id ASC').all().map(row => ({
        id: row.id,
        cycle: row.cycle,
        time: row.time,
        stake: row.stake,
        payout: row.payout,
        result: row.result,
        pnl: row.pnl,
        resultingBank: row.resulting_bank
    }));
}

function getStats() {
    const agg = db.prepare(`
        SELECT COUNT(*) AS total,
               COALESCE(SUM(CASE WHEN result = 'WIN' THEN 1 ELSE 0 END), 0) AS wins,
               COALESCE(SUM(CASE WHEN result = 'LOSS' THEN 1 ELSE 0 END), 0) AS losses,
               COALESCE(SUM(pnl), 0) AS net,
               COALESCE(MAX(id), 0) AS last_id
        FROM operations
    `).get();

    return {
        total: agg.total,
        wins: agg.wins,
        losses: agg.losses,
        netPnL: Math.round(agg.net * 100) / 100,
        lastId: agg.last_id
    };
}

function getInfo() {
    const created = db.prepare("SELECT value FROM app_meta WHERE key = 'created_at'").get();
    return {
        engine: 'SQLite (better-sqlite3)',
        file: DB_PATH,
        createdAt: created ? created.value : null,
        stats: getStats()
    };
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------

const upsertSettingsStmt = db.prepare(`
    INSERT INTO settings (id, initial_bank, target_bank, default_payout, cycle_capital,
                          projection_mode, current_cycle_number, cycle_locked, manual_stake_override, updated_at)
    VALUES (1, @initialBank, @targetBank, @defaultPayout, @cycleCapital,
            @projectionMode, @currentCycleNumber, @cycleLocked, @manualStakeOverride, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
        initial_bank = excluded.initial_bank,
        target_bank = excluded.target_bank,
        default_payout = excluded.default_payout,
        cycle_capital = excluded.cycle_capital,
        projection_mode = excluded.projection_mode,
        current_cycle_number = excluded.current_cycle_number,
        cycle_locked = excluded.cycle_locked,
        manual_stake_override = excluded.manual_stake_override,
        updated_at = datetime('now')
`);

const upsertOperationStmt = db.prepare(`
    INSERT INTO operations (id, cycle, time, stake, payout, result, pnl, resulting_bank, created_at)
    VALUES (@id, @cycle, @time, @stake, @payout, @result, @pnl, @resultingBank, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
        cycle = excluded.cycle,
        time = excluded.time,
        stake = excluded.stake,
        payout = excluded.payout,
        result = excluded.result,
        pnl = excluded.pnl,
        resulting_bank = excluded.resulting_bank
`);

const deleteAllOpsStmt = db.prepare('DELETE FROM operations');

// Monta (e memoriza) o statement de remoção dos ids que deixaram de existir no cliente.
// (Um statement por quantidade de parâmetros, para não re-preparar a cada gravação.)
const deleteMissingCache = new Map();
function deleteMissingOperations(ids) {
    const key = ids.length;
    let stmt = deleteMissingCache.get(key);
    if (!stmt) {
        stmt = db.prepare(`DELETE FROM operations WHERE id NOT IN (${ids.map(() => '?').join(',')})`);
        deleteMissingCache.set(key, stmt);
    }
    stmt.run(...ids);
}

/**
 * Sincroniza o estado completo vindo do frontend de forma atômica:
 * configurações são gravadas e o histórico é espelhado (upsert + remoção do que não existe mais).
 */
function syncState(settings, history) {
    const ops = Array.isArray(history) ? history : [];

    const tx = db.transaction(() => {
        upsertSettingsStmt.run(normalizeSettings(settings));

        const ids = [];
        const seen = new Set();
        for (const raw of ops) {
            const op = normalizeOperation(raw);
            if (!op) continue;
            if (seen.has(op.id)) continue; // ignora ids duplicados
            seen.add(op.id);
            ids.push(op.id);
            upsertOperationStmt.run(op);
        }

        if (ids.length > 0) {
            deleteMissingOperations(ids);
        } else {
            deleteAllOpsStmt.run();
        }
    });

    tx();
    return getStats();
}

function clearOperations() {
    const tx = db.transaction(() => {
        deleteAllOpsStmt.run();
        // Reinicia o ciclo ativo mantendo os parâmetros da banca
        db.prepare(`
            UPDATE settings
               SET current_cycle_number = 1, cycle_locked = 0, manual_stake_override = NULL, updated_at = datetime('now')
             WHERE id = 1
        `).run();
    });
    tx();
    return getStats();
}

function normalizeSettings(s = {}) {
    const num = (v, fallback) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    };

    const allowedModes = ['masaniello', 'soros1', 'proportional'];

    return {
        initialBank: num(s.initialBank, DEFAULT_SETTINGS.initialBank),
        targetBank: num(s.targetBank, DEFAULT_SETTINGS.targetBank),
        defaultPayout: num(s.defaultPayout, DEFAULT_SETTINGS.defaultPayout),
        cycleCapital: num(s.cycleCapital, DEFAULT_SETTINGS.cycleCapital),
        projectionMode: allowedModes.includes(s.projectionMode) ? s.projectionMode : DEFAULT_SETTINGS.projectionMode,
        currentCycleNumber: Math.max(1, Math.trunc(num(s.currentCycleNumber, 1))),
        cycleLocked: s.cycleLocked ? 1 : 0,
        manualStakeOverride: s.manualStakeOverride === null || s.manualStakeOverride === undefined
            ? null
            : num(s.manualStakeOverride, null)
    };
}

function normalizeOperation(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const id = Math.trunc(Number(raw.id));
    const cycle = Math.trunc(Number(raw.cycle));
    const stake = Number(raw.stake);
    const payout = Number(raw.payout);
    const pnl = Number(raw.pnl);
    const resultingBank = Number(raw.resultingBank);
    const result = raw.result === 'WIN' ? 'WIN' : raw.result === 'LOSS' ? 'LOSS' : null;

    if (!Number.isFinite(id) || id <= 0) return null;
    if (!Number.isFinite(cycle) || !Number.isFinite(stake) || !Number.isFinite(payout)) return null;
    if (!Number.isFinite(pnl) || !Number.isFinite(resultingBank) || !result) return null;

    return {
        id,
        cycle,
        time: String(raw.time || '').slice(0, 32),
        stake,
        payout,
        result,
        pnl,
        resultingBank
    };
}

module.exports = {
    db,
    DB_PATH,
    getSettings,
    listOperations,
    getStats,
    getInfo,
    syncState,
    clearOperations
};
