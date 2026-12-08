/**
 * Camada de acesso a dados (SQL idêntico para SQLite local e Turso/libSQL na nuvem).
 *
 * Tabelas:
 *   settings   — linha única de parâmetros da sessão
 *   operations — histórico de operações (WIN/LOSS)
 *   app_meta   — metadados (criação do banco)
 */
const { getDriver } = require('./driver');

const DDL = `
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
`;

/**
 * Migrações leves (SQLite não tem ADD COLUMN IF NOT EXISTS).
 * Banco criado em versões anteriores ganha as colunas de auditoria.
 */
const MIGRATIONS = {
    settings: [
        ['daily_stop_limit', 'INTEGER DEFAULT 3'],
        ['daily_stop_date', 'TEXT'],
        ['daily_stop_base', 'INTEGER DEFAULT 0']
    ],
    operations: [
        ['timestamp', 'TEXT'],            // YYYY-MM-DDTHH:MM:SS (auditoria + stop diário)
        ['asset', 'TEXT DEFAULT \'\''],   // ativo operado (WIN, WDO, PETR4…)
        ['timeframe', 'TEXT DEFAULT \'\''],// timeframe do setup (M1, M5…)
        ['setup', 'TEXT DEFAULT \'\''],    // setup/sinal disparador
        ['mode', 'TEXT DEFAULT \'\''],     // modoGestao: masaniello | soros1 | proportional
        ['cycle_status', 'TEXT DEFAULT \'\''] // status do ciclo após a operação
    ]
};

async function applyMigrations(driver) {
    for (const [table, columns] of Object.entries(MIGRATIONS)) {
        const rows = await driver.all(`PRAGMA table_info(${table})`);
        const existing = new Set(rows.map(r => r.name));
        for (const [name, type] of columns) {
            if (!existing.has(name)) {
                await driver.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
            }
        }
    }
}

const DEFAULT_SETTINGS = {
    initialBank: 255.0,
    targetBank: 500.0,
    defaultPayout: 85,
    cycleCapital: 25.0,
    projectionMode: 'masaniello',
    currentCycleNumber: 1,
    cycleLocked: 0,
    manualStakeOverride: null,
    dailyStopLimit: 3,
    dailyStopDate: null,
    dailyStopBase: 0
};

let readyPromise = null;

/** Inicializa o driver, aplica o schema e semeia os registros padrão (uma única vez). */
function init() {
    if (!readyPromise) {
        readyPromise = (async () => {
            const driver = await getDriver();
            await driver.exec(DDL);
            await applyMigrations(driver);
            await driver.run(
                `INSERT OR IGNORE INTO settings (id, initial_bank, target_bank, default_payout, cycle_capital,
                                                 projection_mode, current_cycle_number, cycle_locked, manual_stake_override)
                 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    DEFAULT_SETTINGS.initialBank,
                    DEFAULT_SETTINGS.targetBank,
                    DEFAULT_SETTINGS.defaultPayout,
                    DEFAULT_SETTINGS.cycleCapital,
                    DEFAULT_SETTINGS.projectionMode,
                    DEFAULT_SETTINGS.currentCycleNumber,
                    DEFAULT_SETTINGS.cycleLocked,
                    DEFAULT_SETTINGS.manualStakeOverride
                ]
            );
            await driver.run(
                "INSERT OR IGNORE INTO app_meta (key, value) VALUES ('created_at', datetime('now'))"
            );
            return driver;
        })();
    }
    return readyPromise;
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

async function getSettings() {
    const driver = await init();
    const rows = await driver.all('SELECT * FROM settings WHERE id = 1');
    const row = rows[0];
    if (!row) return { ...DEFAULT_SETTINGS };

    return {
        initialBank: row.initial_bank,
        targetBank: row.target_bank,
        defaultPayout: row.default_payout,
        cycleCapital: row.cycle_capital,
        projectionMode: row.projection_mode,
        currentCycleNumber: row.current_cycle_number,
        cycleLocked: row.cycle_locked,
        manualStakeOverride: row.manual_stake_override,
        dailyStopLimit: Number(row.daily_stop_limit) || DEFAULT_SETTINGS.dailyStopLimit,
        dailyStopDate: row.daily_stop_date || null,
        dailyStopBase: Number(row.daily_stop_base) || 0
    };
}

async function listOperations() {
    const driver = await init();
    const rows = await driver.all('SELECT * FROM operations ORDER BY id ASC');
    return rows.map(row => ({
        id: row.id,
        cycle: row.cycle,
        time: row.time,
        stake: row.stake,
        payout: row.payout,
        result: row.result,
        pnl: row.pnl,
        resultingBank: row.resulting_bank,
        timestamp: row.timestamp || null,
        asset: row.asset || '',
        timeframe: row.timeframe || '',
        setup: row.setup || '',
        mode: row.mode || '',
        cycleStatus: row.cycle_status || ''
    }));
}

async function getStats() {
    const driver = await init();
    const rows = await driver.all(`
        SELECT COUNT(*) AS total,
               COALESCE(SUM(CASE WHEN result = 'WIN' THEN 1 ELSE 0 END), 0) AS wins,
               COALESCE(SUM(CASE WHEN result = 'LOSS' THEN 1 ELSE 0 END), 0) AS losses,
               COALESCE(SUM(pnl), 0) AS net,
               COALESCE(MAX(id), 0) AS last_id
        FROM operations
    `);
    const agg = rows[0] || {};

    return {
        total: agg.total || 0,
        wins: agg.wins || 0,
        losses: agg.losses || 0,
        netPnL: Math.round((Number(agg.net) || 0) * 100) / 100,
        lastId: agg.last_id || 0
    };
}

async function getInfo() {
    const driver = await init();
    const created = await driver.all("SELECT value FROM app_meta WHERE key = 'created_at'");

    return {
        engine: driver.kind === 'libsql' ? 'libSQL/Turso (SQLite na nuvem)' : 'SQLite local (better-sqlite3)',
        target: driver.describe(),
        createdAt: created[0] ? created[0].value : null,
        stats: await getStats()
    };
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------

const SETTINGS_UPSERT_SQL = `
    INSERT INTO settings (id, initial_bank, target_bank, default_payout, cycle_capital,
                          projection_mode, current_cycle_number, cycle_locked, manual_stake_override,
                          daily_stop_limit, daily_stop_date, daily_stop_base, updated_at)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
        initial_bank = excluded.initial_bank,
        target_bank = excluded.target_bank,
        default_payout = excluded.default_payout,
        cycle_capital = excluded.cycle_capital,
        projection_mode = excluded.projection_mode,
        current_cycle_number = excluded.current_cycle_number,
        cycle_locked = excluded.cycle_locked,
        manual_stake_override = excluded.manual_stake_override,
        daily_stop_limit = excluded.daily_stop_limit,
        daily_stop_date = excluded.daily_stop_date,
        daily_stop_base = excluded.daily_stop_base,
        updated_at = datetime('now')
`;

const OPERATION_UPSERT_SQL = `
    INSERT INTO operations (id, cycle, time, stake, payout, result, pnl, resulting_bank,
                            timestamp, asset, timeframe, setup, mode, cycle_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
        cycle = excluded.cycle,
        time = excluded.time,
        stake = excluded.stake,
        payout = excluded.payout,
        result = excluded.result,
        pnl = excluded.pnl,
        resulting_bank = excluded.resulting_bank,
        timestamp = excluded.timestamp,
        asset = excluded.asset,
        timeframe = excluded.timeframe,
        setup = excluded.setup,
        mode = excluded.mode,
        cycle_status = excluded.cycle_status
`;

/**
 * Sincroniza o estado completo vindo do frontend de forma atômica:
 * configurações são gravadas e o histórico é espelhado (upsert + remoção do que não existe mais).
 */
async function syncState(settings, history) {
    const driver = await init();
    const ops = dedupeOperations(history);

    const statements = [];

    // Só grava parâmetros quando o cliente os envia (evita resetar com payloads incompletos)
    if (settings && typeof settings === 'object') {
        const s = normalizeSettings(settings);
        statements.push({
            sql: SETTINGS_UPSERT_SQL,
            args: [
                s.initialBank, s.targetBank, s.defaultPayout, s.cycleCapital,
                s.projectionMode, s.currentCycleNumber, s.cycleLocked, s.manualStakeOverride,
                s.dailyStopLimit, s.dailyStopDate, s.dailyStopBase
            ]
        });
    }

    for (const op of ops) {
        statements.push({
            sql: OPERATION_UPSERT_SQL,
            args: [
                op.id, op.cycle, op.time, op.stake, op.payout, op.result, op.pnl, op.resultingBank,
                op.timestamp, op.asset, op.timeframe, op.setup, op.mode, op.cycleStatus
            ]
        });
    }

    if (ops.length > 0) {
        statements.push({
            sql: `DELETE FROM operations WHERE id NOT IN (${ops.map(() => '?').join(',')})`,
            args: ops.map(op => op.id)
        });
    } else {
        statements.push({ sql: 'DELETE FROM operations', args: [] });
    }

    await driver.batch(statements);
    return getStats();
}

async function clearOperations() {
    const driver = await init();

    await driver.batch([
        { sql: 'DELETE FROM operations', args: [] },
        {
            sql: `UPDATE settings
                      SET current_cycle_number = 1, cycle_locked = 0, manual_stake_override = NULL,
                          updated_at = datetime('now')
                    WHERE id = 1`,
            args: []
        }
    ]);

    return getStats();
}

// ---------------------------------------------------------------------------
// Normalização
// ---------------------------------------------------------------------------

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
            : num(s.manualStakeOverride, null),
        dailyStopLimit: Math.max(1, Math.trunc(num(s.dailyStopLimit, DEFAULT_SETTINGS.dailyStopLimit))),
        dailyStopDate: typeof s.dailyStopDate === 'string' && s.dailyStopDate ? s.dailyStopDate.slice(0, 10) : null,
        dailyStopBase: Math.max(0, Math.trunc(num(s.dailyStopBase, 0)))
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
        resultingBank,
        timestamp: raw.timestamp ? String(raw.timestamp).slice(0, 32) : null,
        asset: String(raw.asset ?? raw.ativo ?? '').slice(0, 32),
        timeframe: String(raw.timeframe ?? '').slice(0, 16),
        setup: String(raw.setup ?? '').slice(0, 64),
        mode: String(raw.mode ?? raw.modoGestao ?? '').slice(0, 32),
        cycleStatus: String(raw.cycleStatus ?? raw.statusCiclo ?? '').slice(0, 64)
    };
}

function dedupeOperations(history) {
    const list = Array.isArray(history) ? history : [];
    const seen = new Set();
    const ops = [];

    for (const raw of list) {
        const op = normalizeOperation(raw);
        if (!op || seen.has(op.id)) continue; // ignora ids duplicados
        seen.add(op.id);
        ops.push(op);
    }
    return ops;
}

module.exports = {
    init,
    getSettings,
    listOperations,
    getStats,
    getInfo,
    syncState,
    clearOperations,
    DEFAULT_SETTINGS
};
