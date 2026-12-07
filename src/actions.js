// Ações do operador: WIN, LOSS, desfazer, reset, escalonamento e sincronização da sugestão
import {
    state,
    replaceState,
    saveState,
    nextHistoryId,
    rebuildCyclesFromHistory,
    DEFAULT_STATE
} from './state.js';
import { getDerivedMetrics } from './engine.js';
import { formatBRL, formatSignedBRL } from './format.js';
import { showToast } from './ui.js';
import { renderAll, updateStakePreview, getActivePayout } from './render.js';

export async function registerOperation(result) {
    if (state.cycleLocked) {
        showToast('Ciclo Travado', 'Inicie um novo ciclo limpo antes de registrar novas operações.', 'warn');
        return;
    }

    const stakeInput = document.getElementById('input-stake');
    const stake = Math.max(0.50, parseFloat(stakeInput.value) || 0);
    const payout = getActivePayout();

    const metricsBefore = getDerivedMetrics(state, payout);
    if (stake > metricsBefore.currentBank) {
        showToast('Saldo Insuficiente', `O valor da entrada (${formatBRL(stake)}) é maior que sua banca atual (${formatBRL(metricsBefore.currentBank)}).`, 'loss');
        return;
    }

    const pnl = result === 'WIN'
        ? Math.round((stake * (payout / 100)) * 100) / 100
        : -Math.round(stake * 100) / 100;

    const newBank = Math.round((metricsBefore.currentBank + pnl) * 100) / 100;
    const now = new Date();
    const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const cycleNumberAtOp = state.currentCycleNumber;

    // Registra no histórico global (espelhado no SQLite)
    state.history.push({
        id: nextHistoryId(),
        cycle: cycleNumberAtOp,
        time: timeStr,
        stake,
        payout,
        result,
        pnl,
        resultingBank: newBank
    });

    // Registra no ciclo atual
    state.cycleEvents.push({ result, stake, pnl, payout });

    // Limpa override manual para a próxima entrada receber a sugestão atualizada
    state.manualStakeOverride = null;

    const cycleWins = state.cycleEvents.filter(e => e.result === 'WIN').length;
    const cycleLosses = state.cycleEvents.filter(e => e.result === 'LOSS').length;
    const cycleNetPnL = state.cycleEvents.reduce((acc, e) => acc + e.pnl, 0);

    if (cycleWins >= 2) {
        showToast(
            `Ciclo #${cycleNumberAtOp} Concluído com Lucro!`,
            `Você atingiu 2 vitórias no ciclo (${formatSignedBRL(cycleNetPnL)}). Iniciando Ciclo #${cycleNumberAtOp + 1} automaticamente.`,
            'win'
        );
        state.currentCycleNumber += 1;
        state.cycleEvents = [];
        state.cycleLocked = false;
    } else if (cycleLosses >= 3 || state.cycleEvents.length >= 5) {
        state.cycleLocked = true;
        showToast(
            `Trava de Segurança — Ciclo #${cycleNumberAtOp}`,
            `Limite de 3 perdas atingido (${formatSignedBRL(cycleNetPnL)}). Faça uma pausa antes de abrir o Ciclo #${cycleNumberAtOp + 1}.`,
            'loss'
        );
    } else if (result === 'WIN') {
        showToast('WIN Registrado!', `Lucro de ${formatSignedBRL(pnl)} • Falta 1 vitória para fechar o Ciclo #${cycleNumberAtOp}.`, 'win');
    } else {
        showToast('LOSS Registrado', `Perda de ${formatBRL(stake)} • Entrada ajustada pelo Masaniello para recuperar no ciclo.`, 'loss');
    }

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
        projectionMode: state.projectionMode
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
