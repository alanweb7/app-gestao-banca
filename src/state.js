// Estado global da sessão + persistência no banco local (SQLite via API)
import { api } from './api.js';
import { showToast } from './ui.js';
import { MASANIELLO_WINS, MASANIELLO_ATTEMPTS, MAX_CYCLE_LOSSES } from './engine.js';

export const DEFAULT_STATE = {
    initialBank: 255.00,
    targetBank: 500.00,
    defaultPayout: 85,
    cycleCapital: 25.00,
    projectionMode: 'masaniello', // 'masaniello' | 'soros1' | 'proportional'
    currentCycleNumber: 1,
    cycleEvents: [], // { result, stake, pnl, payout }
    cycleLocked: false,
    history: [],     // operações completas (espelhadas em operations do SQLite)
    manualStakeOverride: null,
    // Stop Loss Diário (trava por perdas consecutivas no dia)
    dailyStopLimit: 3,      // perdas seguidas que bloqueiam novas entradas
    dailyStopDate: null,    // 'YYYY-MM-DD' do último bloqueio confirmado
    dailyStopBase: 0        // índice do histórico a partir do qual contar (liberação)
};

/** Estado corrente (binding ao vivo do ESM: todos os módulos enxergam reatribuições). */
export let state = JSON.parse(JSON.stringify(DEFAULT_STATE));

/** Metadados do banco (arquivo, estatísticas) retornados pela API. */
export let dbMeta = null;

export function replaceState(next) {
    state = next;
}

export function patchState(partial) {
    Object.assign(state, partial);
}

/**
 * Carrega o estado do SQLite local (API) e reconstrói o ciclo ativo.
 * Em caso de falha, mantém o estado padrão (modo offline).
 */
export async function loadState() {
    const data = await api.getState();

    state = {
        ...JSON.parse(JSON.stringify(DEFAULT_STATE)),
        ...(data.settings || {}),
        history: Array.isArray(data.history) ? data.history : []
    };

    // Normalizações vindas do banco
    state.cycleLocked = state.cycleLocked === true || state.cycleLocked === 1;
    state.currentCycleNumber = Math.max(1, Number(state.currentCycleNumber) || 1);
    state.dailyStopLimit = Math.max(1, Number(state.dailyStopLimit) || DEFAULT_STATE.dailyStopLimit);
    state.dailyStopDate = typeof state.dailyStopDate === 'string' && state.dailyStopDate ? state.dailyStopDate : null;
    state.dailyStopBase = Math.max(0, Number(state.dailyStopBase) || 0);
    state.cycleEvents = [];

    dbMeta = data.meta || null;
    rebuildCyclesFromHistory();
    return dbMeta;
}

/** Payload de configurações enviado para a API. */
export function serializeSettings() {
    return {
        initialBank: state.initialBank,
        targetBank: state.targetBank,
        defaultPayout: state.defaultPayout,
        cycleCapital: state.cycleCapital,
        projectionMode: state.projectionMode,
        currentCycleNumber: state.currentCycleNumber,
        cycleLocked: state.cycleLocked ? 1 : 0,
        manualStakeOverride: state.manualStakeOverride,
        dailyStopLimit: state.dailyStopLimit,
        dailyStopDate: state.dailyStopDate,
        dailyStopBase: state.dailyStopBase
    };
}

let saving = false;
let queued = false;
let saveFailures = 0;

/**
 * Persiste o estado completo (configurações + histórico) no SQLite.
 * Reentrâncias são enfileiradas para nunca perder a última gravação.
 */
export async function saveState() {
    if (saving) {
        queued = true;
        return;
    }

    saving = true;
    try {
        await api.saveState({
            settings: serializeSettings(),
            history: state.history
        });

        if (saveFailures > 0) {
            saveFailures = 0;
            showToast('Conexão Restabelecida', 'As alterações voltaram a ser salvas no banco local SQLite.', 'win');
        }
    } catch (err) {
        saveFailures += 1;
        if (saveFailures === 1) {
            showToast('Falha ao Salvar', `Não foi possível gravar no SQLite local (${err.message}). Verifique se a API está rodando.`, 'warn');
        }
    } finally {
        saving = false;
        if (queued) {
            queued = false;
            await saveState();
        }
    }
}

/** Próximo id único para uma operação (evita colisão após Desfazer). */
export function nextHistoryId() {
    const maxId = state.history.reduce((acc, op) => Math.max(acc, Number(op.id) || 0), 0);
    return maxId + 1;
}

/**
 * Reconstrói o estado exato dos ciclos a partir do histórico
 * (garante consistência ao carregar do banco e ao Desfazer).
 */
export function rebuildCyclesFromHistory() {
    let cycleNum = 1;
    let events = [];
    let locked = false;

    for (const op of state.history) {
        if (locked) {
            cycleNum += 1;
            events = [];
            locked = false;
        }
        events.push({
            result: op.result,
            stake: op.stake,
            pnl: op.pnl,
            payout: op.payout
        });

        const w = events.filter(e => e.result === 'WIN').length;
        const l = events.filter(e => e.result === 'LOSS').length;

        if (w >= MASANIELLO_WINS) {
            cycleNum += 1;
            events = [];
            locked = false;
        } else if (l >= MAX_CYCLE_LOSSES || events.length >= MASANIELLO_ATTEMPTS) {
            locked = true;
        }
    }

    state.currentCycleNumber = cycleNum;
    state.cycleEvents = events;
    state.cycleLocked = locked;
}
