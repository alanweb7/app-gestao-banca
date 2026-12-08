// Renderização da interface, gráfico e componentes visuais
import { state, saveState } from './state.js';
import { getDerivedMetrics, verificarEscalonamentoFase, MAX_CYCLE_LOSSES, SOROS_BASE_PCT, PROPORTIONAL_PCT } from './engine.js';
import { formatBRL, formatSignedBRL, formatOpContext } from './format.js';
import { showToast, refreshIcons, refreshDbBadge } from './ui.js';

let bankChartInstance = null;

export function getActivePayout() {
    const value = parseFloat(document.getElementById('input-payout')?.value);
    return Math.max(1, Math.min(100, value || state.defaultPayout));
}

// ---------------------------------------------------------------------------
// Controlador automático de degraus (escalonamento por fase + drawdown)
// ---------------------------------------------------------------------------

/**
 * Regra da especificação:
 *  • subida de fase  -> sugerida (pílula "Escalonar") enquanto o ciclo estiver vazio;
 *  • rebaixamento    -> AUTOMÁTICO quando a banca recua abaixo do piso da fase atual
 *                        (proteção de drawdown), sem dobrar o capital do bloco.
 */
export function autoEscalatePhase() {
    const totalPnL = state.history.reduce((acc, op) => acc + (Number(op.pnl) || 0), 0);
    const currentBank = Math.round((state.initialBank + totalPnL) * 100) / 100;

    const rec = verificarEscalonamentoFase(currentBank, {
        initialBank: state.initialBank,
        targetBank: state.targetBank,
        cycleCapital: state.cycleCapital,
        defaultPayout: state.defaultPayout
    });

    // Só o rebaixamento é aplicado automaticamente (proteção de drawdown)
    if (!rec.shouldApply || rec.direction !== 'down') return rec;

    const previous = state.cycleCapital;
    state.cycleCapital = rec.recommendedCap;
    state.manualStakeOverride = null;
    saveState();
    showToast(
        'Proteção de Drawdown',
        `Banca abaixo do piso da ${rec.phaseName.split(' •')[0]}: capital do ciclo rebaixado automaticamente de ${formatBRL(previous)} para ${formatBRL(rec.recommendedCap)} (risco ≤ 10% da banca).`,
        'warn'
    );
    return rec;
}

// ---------------------------------------------------------------------------
// Renderização principal
// ---------------------------------------------------------------------------

export function renderAll(syncStakeWithSuggestion = false) {
    // 0. Controlador de degraus: proteção de drawdown (rebaixa automática de fase)
    autoEscalatePhase();

    const activePayout = getActivePayout();
    const m = getDerivedMetrics(state, activePayout);

    // 1. KPIs superiores -------------------------------------------------------
    document.getElementById('kpi-current-bank').textContent = formatBRL(m.currentBank);

    const pctChange = state.initialBank > 0 ? ((m.currentBank - state.initialBank) / state.initialBank) * 100 : 0;
    const diffBadge = document.getElementById('kpi-bank-diff-badge');
    diffBadge.textContent = `${pctChange >= 0 ? '+' : ''}${pctChange.toFixed(2)}%`;
    diffBadge.className = `inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono font-semibold ${
        pctChange > 0 ? 'bg-emerald-500/15 text-emerald-400' :
        pctChange < 0 ? 'bg-rose-500/15 text-rose-400' : 'bg-slate-800 text-slate-300'
    }`;
    document.getElementById('kpi-bank-diff-val').textContent = `${formatSignedBRL(m.totalNetPnL)} desde o início`;

    document.getElementById('kpi-goal-target').textContent = `Meta: ${formatBRL(state.targetBank)}`;
    document.getElementById('kpi-goal-percent').textContent = `${m.goalPct.toFixed(1)}%`;
    document.getElementById('kpi-goal-remaining').textContent = m.remainingToGoal > 0
        ? `Faltam ${formatBRL(m.remainingToGoal)}`
        : 'Meta concluída!';
    document.getElementById('kpi-goal-bar').style.width = `${m.goalPct}%`;
    document.getElementById('kpi-initial-label').textContent = `Início: ${formatBRL(state.initialBank)}`;
    document.getElementById('kpi-goal-label').textContent = `Alvo: ${formatBRL(state.targetBank)}`;

    document.getElementById('kpi-wins').textContent = m.wins;
    document.getElementById('kpi-losses').textContent = m.losses;
    const wrEl = document.getElementById('kpi-winrate');
    wrEl.textContent = `${m.winRate.toFixed(1)}%`;
    wrEl.className = `text-sm font-mono font-bold px-2 py-0.5 rounded-md ${
        m.winRate >= 50 && m.totalOps > 0 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-800 text-slate-300'
    }`;
    document.getElementById('kpi-total-ops').textContent = m.totalOps === 0
        ? 'Nenhuma operação registrada na sessão'
        : `${m.totalOps} ${m.totalOps === 1 ? 'operação executada' : 'operações executadas'}`;

    document.getElementById('kpi-cycle-title').textContent = `Ciclo #${state.currentCycleNumber} (2 de 5)`;
    document.getElementById('kpi-cycle-target-profit').textContent = `Meta: ${formatSignedBRL(m.cycleTargetProfit)}`;
    document.getElementById('kpi-cycle-wins').textContent = `${m.cycleWins} / 2`;
    document.getElementById('kpi-cycle-losses').textContent = `${m.cycleLosses} / 3`;
    const cycBalEl = document.getElementById('kpi-cycle-balance');
    cycBalEl.textContent = `${formatBRL(m.cycleBalance)} / ${formatBRL(state.cycleCapital)}`;
    cycBalEl.className = `font-semibold ${
        m.cyclePnL > 0 ? 'text-emerald-400' : m.cyclePnL < 0 ? 'text-rose-400' : 'text-slate-200'
    }`;

    // 2. Card de destaque: sugestão da próxima entrada -------------------------
    renderProjectionHighlightCard(m);

    // 3. Área de operação rápida ------------------------------------------------
    const attemptNum = Math.min(5, state.cycleEvents.length + 1);
    document.getElementById('op-attempt-badge').textContent = state.cycleLocked
        ? 'Ciclo Travado'
        : `Tentativa ${attemptNum}/5`;

    document.getElementById('lbl-suggestion-inline').textContent = formatBRL(m.suggestedStake);

    const stakeInput = document.getElementById('input-stake');
    if (syncStakeWithSuggestion || state.manualStakeOverride === null) {
        stakeInput.value = m.suggestedStake.toFixed(2);
    }

    updateStakePreview(m);

    const lockedOverlay = document.getElementById('cycle-locked-overlay');
    const overlayText = lockedOverlay.querySelector('span');
    const overlayBtn = document.getElementById('btn-start-fresh-cycle');
    const btnWin = document.getElementById('btn-win');
    const btnLoss = document.getElementById('btn-loss');
    const riskBlocked = Boolean(m.riskCheck && m.riskCheck.blocked && m.riskCheck.type !== 'saldo');

    if (state.cycleLocked || (m.dailyStopHit && !state.cycleLocked)) {
        // Texto e ação da trava ativa (ciclo OU stop diário — ambos exigem confirmação)
        if (state.cycleLocked) {
            overlayText.textContent = `Trava de ${m.dailyStopLimit} perdas atingida neste ciclo.`;
            overlayBtn.textContent = 'Novo Ciclo Limpo';
            overlayBtn.dataset.lockMode = 'ciclo';
        } else {
            overlayText.textContent = `Stop Loss Diário: ${m.dailyStopCount} perdas consecutivas hoje (limite ${m.dailyStopLimit}).`;
            overlayBtn.textContent = 'Confirmar e Continuar';
            overlayBtn.dataset.lockMode = 'diario';
        }

        lockedOverlay.classList.remove('hidden');
        btnWin.disabled = true;
        btnLoss.disabled = true;
        btnWin.classList.add('opacity-40', 'pointer-events-none');
        btnLoss.classList.add('opacity-40', 'pointer-events-none');
    } else {
        lockedOverlay.classList.add('hidden');
        btnWin.disabled = false;
        btnLoss.disabled = false;
        btnWin.classList.remove('opacity-40', 'pointer-events-none');
        btnLoss.classList.remove('opacity-40', 'pointer-events-none');
    }

    // Indicador de risco do motor (usado pelo preview)
    lockedOverlay.dataset.risk = riskBlocked ? (m.riskCheck.type || '') : '';

    document.getElementById('btn-undo').disabled = state.history.length === 0;

    // 4. Mapa visual dos 5 slots do ciclo + escalonamento
    renderCycleSlots(m);
    checkEscalationSuggestion(m);

    // 5. Banner de status
    updateStatusBanner(m);

    // 6. Roadmap das 3 fases até a meta
    renderProjectionRoadmap(m);

    // 6.1 Plano do modal de parâmetros
    renderSettingsPlan(m);

    // 7. Tabela de histórico
    renderHistoryTable(m);

    // 8. Gráfico de evolução
    renderBankChart();

    // 9. Badge do banco local
    refreshDbBadge(state.history.length);

    refreshIcons();
}

// ---------------------------------------------------------------------------
// Card de destaque da projeção
// ---------------------------------------------------------------------------

export function renderProjectionHighlightCard(m) {
    document.getElementById('proj-suggested-value').textContent = formatBRL(m.suggestedStake);
    document.getElementById('proj-phase-badge').textContent = `${m.activePhase.name} • Ciclo ${formatBRL(state.cycleCapital)}`;

    document.querySelectorAll('.proj-mode-btn').forEach(btn => {
        const mode = btn.getAttribute('data-mode');
        if (mode === state.projectionMode) {
            btn.className = 'proj-mode-btn px-3 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 cursor-pointer';
        } else {
            btn.className = 'proj-mode-btn px-3 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-slate-200 border border-transparent cursor-pointer';
        }
    });

    document.getElementById('proj-missing-amount').textContent = m.remainingToGoal > 0
        ? `Faltam ${formatBRL(m.remainingToGoal)}`
        : 'Meta Atingida!';
    document.getElementById('proj-cycles-left').textContent = m.remainingToGoal > 0
        ? `~${m.cyclesRemaining} ciclos líquidos (ou ${m.winsRemainingAtCurrentPace} wins)`
        : `Alvo de ${formatBRL(state.targetBank)} concluído!`;

    document.getElementById('proj-win-net').textContent = `${formatSignedBRL(m.winNetProfit)} líquido`;
    document.getElementById('proj-win-bank').textContent = `Banca: ${formatBRL(m.projectedBankAfterWin)} (${m.projectedGoalPctAfterWin.toFixed(1)}% da meta)`;

    if (state.projectionMode === 'masaniello') {
        document.getElementById('proj-loss-cycle-rem').textContent = `Resta ${formatBRL(m.lossCycleRemaining)} no ciclo`;
        document.getElementById('proj-loss-next-stake').textContent = m.nextStakeAfterLoss > 0
            ? `Próx. tentativa: ${formatBRL(m.nextStakeAfterLoss)}`
            : 'Aciona trava de 3 perdas (reset seguro)';
    } else {
        const bankAfterLoss = Math.max(0, m.currentBank - m.suggestedStake);
        document.getElementById('proj-loss-cycle-rem').textContent = `Banca vai p/ ${formatBRL(bankAfterLoss)}`;
        document.getElementById('proj-loss-next-stake').textContent = `Próx. mão base: ${formatBRL(m.nextStakeAfterLoss)}`;
    }
}

// ---------------------------------------------------------------------------
// Roadmap das 3 fases
// ---------------------------------------------------------------------------

export function renderProjectionRoadmap(m) {
    document.getElementById('roadmap-range-lbl').textContent = `${formatBRL(state.initialBank)} → ${formatBRL(state.targetBank)}`;
    document.getElementById('roadmap-active-summary').textContent = `Degrau Atual: Fase ${m.activePhase.num} • Entrada Ideal: ${formatBRL(m.activePhase.baseEntry)}`;

    const grid = document.getElementById('projection-roadmap-grid');
    grid.innerHTML = m.phases.map(phase => {
        let cardStyle = 'bg-slate-950/80 border-slate-800 opacity-85';
        let badgeHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-slate-800 text-slate-400">Próxima Etapa</span>`;

        if (phase.isCompleted) {
            cardStyle = 'bg-emerald-950/20 border-emerald-500/30';
            badgeHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">Concluída ✓</span>`;
        } else if (phase.isCurrent) {
            cardStyle = 'bg-indigo-950/30 border-2 border-indigo-500/60 shadow-lg shadow-indigo-950/40';
            badgeHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-indigo-500 text-white">Você Está Aqui</span>`;
        }

        const canApplyPhaseCap = phase.isCurrent && Math.abs(state.cycleCapital - phase.cycleCap) >= 1 && state.cycleEvents.length === 0;

        return `
            <div class="rounded-2xl p-4 border ${cardStyle} flex flex-col justify-between gap-3 transition-all">
                <div>
                    <div class="flex items-center justify-between gap-2 mb-1.5">
                        <span class="text-xs font-bold text-slate-200">${phase.name}</span>
                        ${badgeHtml}
                    </div>
                    <div class="text-sm font-mono font-bold text-white">
                        ${formatBRL(phase.minBank)} <span class="text-slate-500">→</span> ${formatBRL(phase.maxBank)}
                    </div>
                </div>

                <div class="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-xs font-mono">
                    <div>
                        <span class="block text-[10px] font-sans text-slate-400">Ciclo / Entrada Base</span>
                        <span class="text-emerald-400 font-bold">${formatBRL(phase.cycleCap)} / ${formatBRL(phase.baseEntry)}</span>
                    </div>
                    <div>
                        <span class="block text-[10px] font-sans text-slate-400">Lucro / Ciclo (~Meta)</span>
                        <span class="text-slate-200 font-semibold">+${formatBRL(phase.cycleProfit)} (~${phase.cyclesNeeded}x)</span>
                    </div>
                </div>

                ${canApplyPhaseCap ? `
                    <button type="button" data-action="apply-phase-cap" data-cap="${phase.cycleCap}"
                        class="w-full py-1.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors cursor-pointer">
                        Ajustar Ciclo para ${formatBRL(phase.cycleCap)}
                    </button>
                ` : ''}
            </div>
        `;
    }).join('');
}

// ---------------------------------------------------------------------------
// Plano de escalonamento exibido no modal de parâmetros
// ---------------------------------------------------------------------------

export function renderSettingsPlan(m) {
    const container = document.getElementById('plan-phases-list');
    if (!container) return;

    container.innerHTML = m.phases.map(phase => {
        const label = phase.num === 3
            ? `Fase 3 (Acima de ${formatBRL(phase.minBank)})`
            : `Fase ${phase.num} (${formatBRL(phase.minBank)} a ${formatBRL(phase.maxBank)})`;

        return `
            <p>• ${label}: Ciclo de <span class="text-slate-200 font-mono">${formatBRL(phase.cycleCap)}</span> (Entrada base ~<span class="text-slate-200 font-mono">${formatBRL(phase.baseEntry)}</span>)</p>
        `;
    }).join('');
}

// ---------------------------------------------------------------------------
// Mapa do ciclo (5 slots)
// ---------------------------------------------------------------------------

export function renderCycleSlots(m) {
    document.getElementById('map-cycle-cap').textContent = formatBRL(state.cycleCapital);
    const grid = document.getElementById('cycle-slots-grid');
    grid.innerHTML = '';

    for (let i = 0; i < 5; i++) {
        const ev = state.cycleEvents[i];
        const isNext = !ev && i === state.cycleEvents.length && !state.cycleLocked;
        const slot = document.createElement('div');

        if (ev) {
            if (ev.result === 'WIN') {
                slot.className = 'rounded-xl p-2.5 bg-emerald-500/15 border border-emerald-500/40 text-center';
                slot.innerHTML = `
                    <span class="block text-[10px] font-mono text-emerald-300/80">#${i + 1} WIN</span>
                    <span class="block text-xs sm:text-sm font-bold font-mono text-emerald-400 mt-0.5">+${Number(ev.pnl).toFixed(2)}</span>
                `;
            } else {
                slot.className = 'rounded-xl p-2.5 bg-rose-500/15 border border-rose-500/40 text-center';
                slot.innerHTML = `
                    <span class="block text-[10px] font-mono text-rose-300/80">#${i + 1} LOSS</span>
                    <span class="block text-xs sm:text-sm font-bold font-mono text-rose-400 mt-0.5">-${Number(ev.stake).toFixed(2)}</span>
                `;
            }
        } else if (isNext) {
            slot.className = 'rounded-xl p-2.5 bg-indigo-500/15 border-2 border-indigo-400/60 text-center animate-pulse';
            slot.innerHTML = `
                <span class="block text-[10px] font-mono font-bold text-indigo-300">#${i + 1} ATUAL</span>
                <span class="block text-xs sm:text-sm font-bold font-mono text-white mt-0.5">R$ ${m.suggestedStake.toFixed(2)}</span>
            `;
        } else {
            slot.className = 'rounded-xl p-2.5 bg-slate-950/70 border border-slate-800/80 text-center opacity-50';
            slot.innerHTML = `
                <span class="block text-[10px] font-mono text-slate-500">Chance ${i + 1}</span>
                <span class="block text-xs font-mono text-slate-600 mt-0.5">—</span>
            `;
        }
        grid.appendChild(slot);
    }
}

// ---------------------------------------------------------------------------
// Sugestão de escalonamento de ciclo
// ---------------------------------------------------------------------------

export function checkEscalationSuggestion(m) {
    const pill = document.getElementById('escalation-pill');
    const btnText = document.getElementById('escalation-btn-text');
    const btn = document.getElementById('btn-apply-escalation');

    // Limites de fase derivados do motor (320 / 410 na trajetória 255 → 500)
    const rec = verificarEscalonamentoFase(m.currentBank, {
        initialBank: state.initialBank,
        targetBank: state.targetBank,
        cycleCapital: state.cycleCapital,
        defaultPayout: state.defaultPayout
    });

    const canEscalate = rec.direction === 'up' && state.cycleEvents.length === 0;

    if (canEscalate) {
        btnText.textContent = `Escalonar Ciclo para ${formatBRL(rec.recommendedCap)}`;
        btn.onclick = () => {
            state.cycleCapital = rec.recommendedCap;
            state.manualStakeOverride = null;
            saveState();
            renderAll(true);
            showToast('Ciclo Escalonado!', `Capital do ciclo atualizado para ${formatBRL(rec.recommendedCap)} conforme seu crescimento de banca (Fase ${rec.phaseNum}).`, 'win');
        };
        pill.classList.remove('hidden');
    } else {
        pill.classList.add('hidden');
        btn.onclick = null;
    }
}

// ---------------------------------------------------------------------------
// Banner de status (meta atingida / trava de segurança)
// ---------------------------------------------------------------------------

export function updateStatusBanner(metrics) {
    const banner = document.getElementById('status-banner');

    if (metrics.currentBank >= state.targetBank) {
        banner.className = 'rounded-2xl p-4 border bg-emerald-950/40 border-emerald-500/40 text-emerald-100 flex flex-wrap items-center justify-between gap-3';
        banner.innerHTML = `
            <div class="flex items-center gap-3">
                <div class="p-2.5 rounded-xl bg-emerald-500/20 text-emerald-400">
                    <i data-lucide="trophy" class="w-6 h-6"></i>
                </div>
                <div>
                    <h3 class="font-bold text-sm sm:text-base text-emerald-300">Meta da Banca Atingida! (${formatBRL(metrics.currentBank)})</h3>
                    <p class="text-xs text-emerald-200/80">Parabéns! Você alcançou o objetivo de ${formatBRL(state.targetBank)}. Proteja seu lucro encerrando a sessão ou definindo uma nova meta.</p>
                </div>
            </div>
        `;
        banner.classList.remove('hidden');
        refreshIcons();
        return;
    }

    if (state.cycleLocked) {
        banner.className = 'rounded-2xl p-4 border bg-rose-950/40 border-rose-500/40 text-rose-100 flex flex-wrap items-center justify-between gap-4';
        banner.innerHTML = `
            <div class="flex items-center gap-3">
                <div class="p-2.5 rounded-xl bg-rose-500/20 text-rose-400 shrink-0">
                    <i data-lucide="shield-alert" class="w-6 h-6"></i>
                </div>
                <div>
                    <h3 class="font-bold text-sm sm:text-base text-rose-300">Trava de Segurança Acionada (${MAX_CYCLE_LOSSES} Perdas no Ciclo #${state.currentCycleNumber})</h3>
                    <p class="text-xs text-rose-200/85">Prejuízo travado no bloco sem comprometer sua banca principal. <strong>Recomendação:</strong> faça uma pausa de 15 a 30 minutos, mude de par e inicie um novo ciclo limpo sem dobrar a mão.</p>
                </div>
            </div>
            <button type="button" data-action="new-cycle" class="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold shadow-lg transition-colors shrink-0">
                Iniciar Ciclo #${state.currentCycleNumber + 1} Limpo
            </button>
        `;
        banner.classList.remove('hidden');
        refreshIcons();
        return;
    }

    if (metrics.dailyStopHit) {
        const bankAtStop = formatBRL(metrics.currentBank);
        const lostPct = state.initialBank > 0
            ? ((metrics.dailyStopCount * (metrics.suggestedStake || 0)) / state.initialBank) * 100
            : 0;
        banner.className = 'rounded-2xl p-4 border bg-amber-500/10 border-amber-500/40 text-amber-100 flex flex-wrap items-center justify-between gap-4';
        banner.innerHTML = `
            <div class="flex items-center gap-3">
                <div class="p-2.5 rounded-xl bg-amber-500/20 text-amber-400 shrink-0">
                    <i data-lucide="octagon-pause" class="w-6 h-6"></i>
                </div>
                <div>
                    <h3 class="font-bold text-sm sm:text-base text-amber-300">Stop Loss Diário: ${metrics.dailyStopCount} perdas consecutivas (limite ${metrics.dailyStopLimit})</h3>
                    <p class="text-xs text-amber-200/85">Novas entradas estão <strong>bloqueadas</strong> até você confirmar. Banca em ${bankAtStop} (~${lostPct.toFixed(1)}% arriscado nesta sequência). <strong>Recomendação:</strong> encerre a sessão do dia.</p>
                </div>
            </div>
            <button type="button" data-action="ack-daily-stop" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-lg transition-colors shrink-0">
                Confirmar e Reiniciar Sequência
            </button>
        `;
        banner.classList.remove('hidden');
        refreshIcons();
        return;
    }

    banner.classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Preview da entrada
// ---------------------------------------------------------------------------

export function updateStakePreview(metrics = null) {
    const m = metrics || getDerivedMetrics(state, getActivePayout());
    const stakeVal = Math.max(0, parseFloat(document.getElementById('input-stake').value) || 0);
    const payoutVal = Math.max(1, parseFloat(document.getElementById('input-payout').value) || state.defaultPayout);

    // --- Simulação instantânea (Se WIN / Se LOSS) ---------------------------
    const estProfit = stakeVal * (payoutVal / 100);
    const newBankAfterWin = Math.round((m.currentBank + estProfit) * 100) / 100;
    const goalPctAfterWin = m.currentBank >= state.targetBank
        ? 100
        : Math.max(0, Math.min(100, ((newBankAfterWin - state.initialBank) / Math.max(0.01, state.targetBank - state.initialBank)) * 100));
    const newBankAfterLoss = Math.max(0, Math.round((m.currentBank - stakeVal) * 100) / 100);

    document.getElementById('preview-profit').textContent = formatSignedBRL(estProfit);
    document.getElementById('btn-win-sub').textContent = formatSignedBRL(estProfit);
    document.getElementById('btn-loss-sub').textContent = `-${formatBRL(stakeVal)}`;

    // Box WIN: +R$ X (novo saldo / % da meta)
    const winNet = document.getElementById('proj-win-net');
    const winBank = document.getElementById('proj-win-bank');
    if (winNet) winNet.textContent = `${formatSignedBRL(estProfit)} líquido`;
    if (winBank) winBank.textContent = `Banca: ${formatBRL(newBankAfterWin)} (${goalPctAfterWin.toFixed(1)}% da meta)`;

    // Box LOSS: -R$ Y (banca / próxima entrada sugerida)
    const lossCycleRem = document.getElementById('proj-loss-cycle-rem');
    const lossNextStake = document.getElementById('proj-loss-next-stake');
    if (lossCycleRem) lossCycleRem.textContent = `-${formatBRL(stakeVal)} • Banca: ${formatBRL(newBankAfterLoss)}`;
    if (lossNextStake) {
        lossNextStake.textContent = m.nextStakeAfterLoss > 0
            ? `Próx. tentativa sugerida: ${formatBRL(m.nextStakeAfterLoss)}`
            : 'Após este LOSS a trava de segurança bloqueia novas entradas';
    }

    const bankPct = m.currentBank > 0 ? (stakeVal / m.currentBank) * 100 : 0;
    document.getElementById('stake-bank-pct').textContent = `${bankPct.toFixed(2)}% da banca`;

    const indicator = document.getElementById('stake-mode-indicator').firstElementChild;
    const isSynced = Math.abs(stakeVal - m.suggestedStake) < 0.02;
    const modeLabels = {
        masaniello: 'sugestão Masaniello',
        soros1: `alavancagem Soros (${SOROS_BASE_PCT.toFixed(2)}% base)`,
        proportional: `mão proporcional (${PROPORTIONAL_PCT.toFixed(2)}%)`
    };
    const modeLabel = modeLabels[state.projectionMode] || modeLabels.masaniello;

    if (isSynced) {
        indicator.className = 'text-emerald-400 flex items-center gap-1';
        indicator.innerHTML = `<i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> Sincronizado com ${modeLabel}`;
    } else {
        indicator.className = 'text-amber-400 flex items-center gap-1';
        indicator.innerHTML = `<i data-lucide="edit-3" class="w-3.5 h-3.5"></i> Valor manual personalizado`;
    }
    refreshIcons();
}

// ---------------------------------------------------------------------------
// Tabela de histórico
// ---------------------------------------------------------------------------

export function renderHistoryTable(m) {
    const tbody = document.getElementById('history-table-body');
    const netEl = document.getElementById('table-net-profit');
    netEl.textContent = formatSignedBRL(m.totalNetPnL);
    netEl.className = m.totalNetPnL > 0 ? 'text-emerald-400' : m.totalNetPnL < 0 ? 'text-rose-400' : 'text-slate-300';

    if (state.history.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="10" class="py-10 px-4 text-center text-slate-500 text-sm">
                    <div class="flex flex-col items-center justify-center gap-2">
                        <i data-lucide="bar-chart-2" class="w-8 h-8 text-slate-700"></i>
                        <p>Nenhuma operação registrada ainda. Clique em <strong>WIN</strong> ou <strong>LOSS</strong> acima para iniciar.</p>
                    </div>
                </td>
            </tr>
        `;
        refreshIcons();
        return;
    }

    // Exibe da operação mais recente para a mais antiga
    const reversed = [...state.history].reverse();
    tbody.innerHTML = reversed.map(op => {
        const isWin = op.result === 'WIN';
        const badgeClass = isWin
            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
            : 'bg-rose-500/15 text-rose-400 border-rose-500/30';
        const pnlClass = isWin ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold';
        const context = formatOpContext(op);
        const statusClass = /Travado|Esgotado/.test(op.cycleStatus || '')
            ? 'text-rose-300'
            : /Fechado/.test(op.cycleStatus || '')
                ? 'text-emerald-300'
                : 'text-slate-400';

        return `
            <tr class="hover:bg-slate-800/40 transition-colors">
                <td class="py-3 px-4 font-mono text-xs text-slate-400">#${op.id}</td>
                <td class="py-3 px-4 font-mono text-xs text-slate-300">Ciclo #${op.cycle}</td>
                <td class="py-3 px-4 font-mono text-xs text-slate-400" title="${op.timestamp || ''}">${op.time}</td>
                <td class="py-3 px-4 font-mono text-slate-200">${formatBRL(op.stake)}</td>
                <td class="py-3 px-4 font-mono text-xs text-slate-400">${op.payout}%</td>
                <td class="py-3 px-4">
                    <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${badgeClass}">
                        ${op.result}
                    </span>
                </td>
                <td class="py-3 px-4 font-mono ${pnlClass}">${formatSignedBRL(op.pnl)}</td>
                <td class="py-3 px-4 font-mono font-bold text-slate-100 text-right">${formatBRL(op.resultingBank)}</td>
                <td class="py-3 px-4 text-xs text-slate-400">${context || '—'}</td>
                <td class="py-3 px-4 text-xs font-mono ${statusClass}">${op.cycleStatus || '—'}</td>
            </tr>
        `;
    }).join('');
}

// ---------------------------------------------------------------------------
// Gráfico de evolução (Chart.js)
// ---------------------------------------------------------------------------

export function renderBankChart() {
    const canvas = document.getElementById('bankChart');
    if (!canvas || typeof Chart === 'undefined') return;

    const ctx = canvas.getContext('2d');
    const labels = ['Início', ...state.history.map(op => `#${op.id}`)];
    const bankPoints = [state.initialBank, ...state.history.map(op => op.resultingBank)];
    const targetPoints = labels.map(() => state.targetBank);

    if (bankChartInstance) {
        bankChartInstance.data.labels = labels;
        bankChartInstance.data.datasets[0].data = bankPoints;
        bankChartInstance.data.datasets[1].data = targetPoints;
        bankChartInstance.update();
        return;
    }

    const gradient = ctx.createLinearGradient(0, 0, 0, 260);
    gradient.addColorStop(0, 'rgba(16, 185, 129, 0.28)');
    gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');

    bankChartInstance = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [
                {
                    label: 'Banca (R$)',
                    data: bankPoints,
                    borderColor: '#10b981',
                    backgroundColor: gradient,
                    borderWidth: 2.5,
                    pointBackgroundColor: '#10b981',
                    pointBorderColor: '#0f172a',
                    pointBorderWidth: 2,
                    pointRadius: 4,
                    pointHoverRadius: 6,
                    fill: true,
                    tension: 0.25
                },
                {
                    label: 'Meta (R$)',
                    data: targetPoints,
                    borderColor: '#818cf8',
                    borderWidth: 1.5,
                    borderDash: [6, 6],
                    pointRadius: 0,
                    fill: false
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 350 },
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: '#0f172a',
                    titleColor: '#94a3b8',
                    bodyColor: '#f8fafc',
                    borderColor: '#334155',
                    borderWidth: 1,
                    padding: 10,
                    callbacks: {
                        label: (context) => `${context.dataset.label}: ${formatBRL(context.parsed.y)}`
                    }
                }
            },
            scales: {
                x: {
                    grid: { color: 'rgba(51, 65, 85, 0.25)' },
                    ticks: { color: '#64748b', font: { family: 'JetBrains Mono', size: 11 } }
                },
                y: {
                    grid: { color: 'rgba(51, 65, 85, 0.25)' },
                    ticks: {
                        color: '#64748b',
                        font: { family: 'JetBrains Mono', size: 11 },
                        callback: (val) => 'R$ ' + val
                    }
                }
            }
        }
    });
}
