// Ações do operador: WIN, LOSS, desfazer, reset, escalonamento e sincronização da sugestão
import {
    state,
    replaceState,
    saveState,
    nextHistoryId,
    rebuildCyclesFromHistory,
    DEFAULT_STATE
} from './state.js';
import { getDerivedMetrics, validarTravaRisco, localDateKey, localTimestamp } from './engine.js';
import {
    MASANIELLO_WINS,
    MASANIELLO_ATTEMPTS,
    MAX_CYCLE_LOSSES,
    MIN_STAKE
} from './engine.js';
import { formatBRL, formatSignedBRL, MODE_LABELS } from './format.js';
import { showToast } from './ui.js';
import { renderAll, updateStakePreview, getActivePayout } from './render.js';

/** Lê o contexto da operação (ativo / timeframe / setup) dos campos do painel. */
function readOperationContext() {
    const val = id => (document.getElementById(id)?.value || '').trim().slice(0, 64);
    return { asset: val('input-asset'), timeframe: val('input-timeframe'), setup: val('input-setup') };
}

export async function registerOperation(result) {
    const stakeInput = document.getElementById('input-stake');
    const stake = Math.max(MIN_STAKE, parseFloat(stakeInput.value) || 0);
    const payout = getActivePayout();

    const metricsBefore = getDerivedMetrics(state, payout);

    // Travas de segurança operacional (ciclo + diário + saldo)
    const risk = validarTravaRisco({
        cycleLocked: state.cycleLocked,
        dailyStopHit: metricsBefore.dailyStopHit,
        dailyStopCount: metricsBefore.dailyStopCount,
        dailyStopLimit: metricsBefore.dailyStopLimit,
        currentBank: metricsBefore.currentBank,
        stake
    });

    if (risk.blocked) {
        if (risk.type === 'saldo') {
            showToast('Saldo Insuficiente', `O valor da entrada (${formatBRL(stake)}) é maior que sua banca atual (${formatBRL(metricsBefore.currentBank)}).`, 'loss');
        } else if (risk.type === 'diario') {
            showToast('Stop Loss Diário Ativo', risk.message, 'loss');
        } else {
            showToast('Ciclo Travado', 'Inicie um novo ciclo limpo antes de registrar novas operações.', 'warn');
        }
        return;
    }

    const pnl = result === 'WIN'
        ? Math.round((stake * (payout / 100)) * 100) / 100
        : -Math.round(stake * 100) / 100;

    const newBank = Math.round((metricsBefore.currentBank + pnl) * 100) / 100;
    const now = new Date();
    const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const cycleNumberAtOp = state.currentCycleNumber;
    const ctx = readOperationContext();

    // Registra no histórico global (espelhado no SQLite) com campos de auditoria
    state.history.push({
        id: nextHistoryId(),
        cycle: cycleNumberAtOp,
        time: timeStr,
        timestamp: localTimestamp(now), // auditoria + Stop Loss Diário
        stake,
        payout,
        result,
        pnl,
        resultingBank: newBank,
        asset: ctx.asset,               // ativo
        timeframe: ctx.timeframe,       // timeframe
        setup: ctx.setup,               // setup/sinal
        mode: state.projectionMode,     // modoGestao
        cycleStatus: ''                 // statusCiclo (preenchido abaixo)
    });

    // Registra no ciclo atual
    state.cycleEvents.push({ result, stake, pnl, payout });

    // Limpa override manual para a próxima entrada receber a sugestão atualizada
    state.manualStakeOverride = null;

    const cycleWins = state.cycleEvents.filter(e => e.result === 'WIN').length;
    const cycleLosses = state.cycleEvents.filter(e => e.result === 'LOSS').length;
    const cycleNetPnL = state.cycleEvents.reduce((acc, e) => acc + e.pnl, 0);

    let cycleStatus = `Aberto (${cycleWins}W/${cycleLosses}L)`;

    if (cycleWins >= MASANIELLO_WINS) {
        cycleStatus = `Fechado (${cycleWins}W)`;
        showToast(
            `Ciclo #${cycleNumberAtOp} Concluído com Lucro!`,
            `Você atingiu ${MASANIELLO_WINS} vitórias no ciclo (${formatSignedBRL(cycleNetPnL)}). Iniciando Ciclo #${cycleNumberAtOp + 1} automaticamente.`,
            'win'
        );
        state.currentCycleNumber += 1;
        state.cycleEvents = [];
        state.cycleLocked = false;
    } else if (cycleLosses >= MAX_CYCLE_LOSSES || state.cycleEvents.length >= MASANIELLO_ATTEMPTS) {
        state.cycleLocked = true;
        cycleStatus = cycleLosses >= MAX_CYCLE_LOSSES
            ? `Travado (${cycleLosses}L)`
            : `Esgotado (${state.cycleEvents.length}T)`;
        showToast(
            `Trava de Segurança — Ciclo #${cycleNumberAtOp}`,
            `Limite de ${MAX_CYCLE_LOSSES} perdas atingido (${formatSignedBRL(cycleNetPnL)}). Faça uma pausa antes de abrir o Ciclo #${cycleNumberAtOp + 1}.`,
            'loss'
        );
    } else if (result === 'WIN') {
        showToast('WIN Registrado!', `Lucro de ${formatSignedBRL(pnl)} • Falta 1 vitória para fechar o Ciclo #${cycleNumberAtOp}.`, 'win');
    } else {
        showToast('LOSS Registrado', `Perda de ${formatBRL(stake)} • Entrada ajustada pelo Masaniello para recuperar no ciclo.`, 'loss');
    }

    state.history[state.history.length - 1].cycleStatus = cycleStatus;

    await saveState();
    renderAll(true);
}

export async function startNextCycle(notify = false) {
    state.currentCycleNumber += 1;
    state.cycleEvents = [];
    state.cycleLocked = false;
    state.manualStakeOverride = null;
    await saveState();
    renderAll(true);

    if (notify) {
        showToast(`Ciclo #${state.currentCycleNumber} Iniciado`, `Novo bloco limpo com capital de ${formatBRL(state.cycleCapital)}.`, 'info');
    }
}

/**
 * Liberação explícita do Stop Loss Diário (confirmação do operador).
 * Reinicia a contagem de perdas consecutivas a partir do fim do histórico.
 */
export async function acknowledgeDailyStop() {
    state.dailyStopDate = localDateKey();
    state.dailyStopBase = state.history.length;
    await saveState();
    renderAll(true);
    showToast(
        'Stop Loss Diário Confirmado',
        `Sequência de perdas reiniciada. Considere encerrar a sessão: o stop diário existe para proteger a banca.`,
        'warn'
    );
}

export async function undoLastOperation() {
    if (state.history.length === 0) return;

    state.history.pop();
    rebuildCyclesFromHistory();
    state.manualStakeOverride = null;

    await saveState();
    renderAll(true);
    showToast('Operação Desfeita', 'O último lançamento foi removido do SQLite e o ciclo foi recalculado.', 'info');
}

export async function resetSession() {
    const preservedSettings = {
        initialBank: state.initialBank,
        targetBank: state.targetBank,
        defaultPayout: state.defaultPayout,
        cycleCapital: state.cycleCapital,
        projectionMode: state.projectionMode,
        dailyStopLimit: state.dailyStopLimit
    };

    replaceState({
        ...JSON.parse(JSON.stringify(DEFAULT_STATE)),
        ...preservedSettings
    });

    await saveState();
    renderAll(true);
    showToast('Sessão Resetada', 'Banca e ciclos reiniciados; o histórico foi apagado do banco local.', 'info');
}

export async function applyPhaseCapital(newCap) {
    state.cycleCapital = newCap;
    state.manualStakeOverride = null;
    await saveState();
    renderAll(true);
    showToast('Escala da Fase Aplicada', `Capital do ciclo ajustado para ${formatBRL(newCap)} e entrada recalculada.`, 'win');
}

/** Sincroniza o valor da entrada com o alvo da projeção ativa. */
export function syncToProjection() {
    state.manualStakeOverride = null;
    const m = getDerivedMetrics(state, getActivePayout());
    document.getElementById('input-stake').value = m.suggestedStake.toFixed(2);
    updateStakePreview(m);
    showToast('Sugestão Aplicada', `Valor da entrada sincronizado em ${formatBRL(m.suggestedStake)} conforme alvo da projeção.`, 'info');
}

export function setProjectionMode(mode) {
    state.projectionMode = mode;
    state.manualStakeOverride = null;
    saveState();
    renderAll(true);
}
