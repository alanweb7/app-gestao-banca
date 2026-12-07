/**
 * MOTOR MATEMÁTICO MASANIELLO (2 ACERTOS EM 5 TENTATIVAS) & GESTÃO DE ESTADO
 */

/**
 * Calcula a matriz combinatória exata do Masaniello para k vitórias necessárias
 * em n tentativas e retorna a entrada recomendada + meta de capital do ciclo.
 */
export function computeMasanielloStep(capital, payoutPct, winsNeeded, eventsLeft, currentCycleBalance) {
    const payout = Math.max(0.01, payoutPct / 100);
    const odds = 1 + payout; // Retorno bruto por unidade apostada

    if (winsNeeded <= 0 || eventsLeft <= 0 || currentCycleBalance <= 0) {
        return { stake: 0, targetFinalCapital: capital };
    }

    // Programação dinâmica: M[n][k] = fator de crescimento garantido com n eventos
    // restantes e k vitórias necessárias
    const nMax = eventsLeft;
    const kMax = winsNeeded;
    const M = Array.from({ length: nMax + 1 }, () => Array(kMax + 1).fill(0));

    for (let n = 0; n <= nMax; n++) {
        M[n][0] = 1; // 0 vitórias necessárias -> fator 1
    }

    for (let n = 1; n <= nMax; n++) {
        for (let k = 1; k <= kMax; k++) {
            if (k > n) {
                M[n][k] = 0; // Impossível atingir k vitórias em menos de k eventos
            } else if (k === n) {
                M[n][k] = Math.pow(odds, n); // Precisa ganhar todas (all-in composto / Soros)
            } else {
                const prevWin = M[n - 1][k - 1];  // fator após VITÓRIA (falta 1 vitória)
                const prevLoss = M[n - 1][k];     // fator após PERDA  (mesmas vitórias ainda necessárias)
                // Igualação das duas ramificações: (C - s)·prevLoss = (C + s·payout)·prevWin = M·C
                // => M[n][k] = odds · prevWin · prevLoss / (prevLoss + payout · prevWin)
                M[n][k] = (odds * prevWin * prevLoss) / (prevLoss + (odds - 1) * prevWin);
            }
        }
    }

    // Fórmula clássica do Masaniello para a aposta atual, derivada da igualação
    // das ramificações: (C - s) · M[n-1][k] = M[n][k] · C
    //   => Stake = CapitalCiclo · (1 - M[n][k] / M[n-1][k])
    const mCurr = M[nMax][kMax];          // M[n][k]    (fator do estado atual)
    const mLoss = M[nMax - 1][kMax];      // M[n-1][k]  (fator se der loss)

    let stake = 0;
    if (mCurr > 0 && mLoss > 0) {
        stake = currentCycleBalance * (1 - (mCurr / mLoss));
    } else {
        // Caso k === n (precisa acertar todas as restantes): all-in
        stake = currentCycleBalance;
    }

    const fullFactor = getFullCycleFactor(payout);
    const targetFinalCapital = capital * fullFactor;

    return {
        stake: Math.max(0.50, Math.round(stake * 100) / 100),
        targetFinalCapital: Math.round(targetFinalCapital * 100) / 100
    };
}

/** Fator de retorno do ciclo 2 de 5 desde o início. */
export function getFullCycleFactor(payout) {
    const odds = 1 + payout;
    const M = Array.from({ length: 6 }, () => Array(3).fill(0));
    for (let n = 0; n <= 5; n++) M[n][0] = 1;
    for (let n = 1; n <= 5; n++) {
        for (let k = 1; k <= 2; k++) {
            if (k > n) M[n][k] = 0;
            else if (k === n) M[n][k] = Math.pow(odds, n);
            else {
                // Mesma igualação da matriz principal (ver computeMasanielloStep)
                M[n][k] = (odds * M[n - 1][k - 1] * M[n - 1][k]) / (M[n - 1][k] + (odds - 1) * M[n - 1][k - 1]);
            }
        }
    }
    return M[5][2];
}

/**
 * Calcula o estado derivado completo da sessão e do ciclo atual.
 * @param {object} state       estado global da sessão
 * @param {number} activePayout payout efetivo em uso (%)
 */
export function getDerivedMetrics(state, activePayout) {
    const totalNetPnL = state.history.reduce((acc, op) => acc + op.pnl, 0);
    const currentBank = Math.round((state.initialBank + totalNetPnL) * 100) / 100;

    const wins = state.history.filter(op => op.result === 'WIN').length;
    const losses = state.history.filter(op => op.result === 'LOSS').length;
    const totalOps = state.history.length;
    const winRate = totalOps > 0 ? (wins / totalOps) * 100 : 0;

    // Progresso até a meta
    const totalDistance = Math.max(0.01, state.targetBank - state.initialBank);
    const currentGain = currentBank - state.initialBank;
    const goalPct = Math.max(0, Math.min(100, (currentGain / totalDistance) * 100));
    const remainingToGoal = Math.max(0, Math.round((state.targetBank - currentBank) * 100) / 100);

    // Métricas do ciclo atual (2 de 5)
    const cycleWins = state.cycleEvents.filter(e => e.result === 'WIN').length;
    const cycleLosses = state.cycleEvents.filter(e => e.result === 'LOSS').length;
    const cyclePnL = state.cycleEvents.reduce((acc, e) => acc + e.pnl, 0);
    const cycleBalance = Math.max(0, Math.round((state.cycleCapital + cyclePnL) * 100) / 100);

    const winsNeeded = Math.max(0, 2 - cycleWins);
    const eventsLeft = Math.max(0, 5 - state.cycleEvents.length);

    const payout = Math.max(1, Number(activePayout) || state.defaultPayout);
    const payoutDecimal = Math.max(0.01, payout / 100);

    const masaniello = computeMasanielloStep(
        state.cycleCapital,
        payout,
        winsNeeded,
        eventsLeft,
        cycleBalance
    );

    const cycleTargetProfit = Math.round((masaniello.targetFinalCapital - state.cycleCapital) * 100) / 100;

    // Fase atual da projeção (3 fases proporcionais entre initialBank e targetBank)
    const phases = getProjectionPhases(state, currentBank, payout);
    const activePhase = phases.find(p => p.isCurrent) || phases[phases.length - 1];

    // Sugestão da próxima entrada conforme o modo de projeção ativo
    const baseProportionalStake = Math.max(1.00, Math.round((currentBank * 0.0285) * 100) / 100);
    let suggestedStake = masaniello.stake;

    if (state.projectionMode === 'soros1') {
        // Soros Nível 1: se a última operação foi WIN (e ainda não fechou mão), reinveste entrada + lucro
        const lastOp = state.history[state.history.length - 1];
        const prevOp = state.history[state.history.length - 2];
        const isSecondSorosStep = lastOp && lastOp.result === 'WIN' && (!prevOp || prevOp.result === 'LOSS' || prevOp.stake >= lastOp.stake);

        if (isSecondSorosStep) {
            suggestedStake = Math.round((lastOp.stake + lastOp.pnl) * 100) / 100;
        } else {
            suggestedStake = baseProportionalStake;
        }
    } else if (state.projectionMode === 'proportional') {
        // Mão fixa proporcional ao alvo (2,85% da banca atual)
        suggestedStake = baseProportionalStake;
    } else {
        // Modo 'masaniello': cálculo exato do ciclo atual
        suggestedStake = masaniello.stake;
    }

    // A sugestão não pode ultrapassar a banca atual
    suggestedStake = Math.min(currentBank, Math.max(0.50, Math.round(suggestedStake * 100) / 100));

    // Simulação se a próxima entrada sugerida der WIN
    const winNetProfit = Math.round((suggestedStake * payoutDecimal) * 100) / 100;
    const projectedBankAfterWin = Math.round((currentBank + winNetProfit) * 100) / 100;
    const projectedGoalPctAfterWin = Math.max(0, Math.min(100, ((projectedBankAfterWin - state.initialBank) / totalDistance) * 100));

    // Simulação se a próxima entrada sugerida der LOSS
    const lossCycleRemaining = Math.max(0, Math.round((cycleBalance - suggestedStake) * 100) / 100);
    let nextStakeAfterLoss = baseProportionalStake;
    if (state.projectionMode === 'masaniello') {
        if (cycleLosses + 1 >= 3 || eventsLeft - 1 <= 0 || lossCycleRemaining <= 0) {
            nextStakeAfterLoss = 0; // acionará a trava de 3 perdas
        } else {
            const simLoss = computeMasanielloStep(
                state.cycleCapital,
                payout,
                winsNeeded,
                eventsLeft - 1,
                lossCycleRemaining
            );
            nextStakeAfterLoss = simLoss.stake;
        }
    } else if (state.projectionMode === 'soros1') {
        const bankAfterLoss = Math.max(0, currentBank - suggestedStake);
        nextStakeAfterLoss = Math.max(0.50, Math.round((bankAfterLoss * 0.0285) * 100) / 100);
    }

    // Estimativa de ciclos e vitórias restantes para bater a meta
    const avgCycleProfit = Math.max(1, cycleTargetProfit);
    const cyclesRemaining = remainingToGoal > 0 ? Math.ceil(remainingToGoal / avgCycleProfit) : 0;
    const winsRemainingAtCurrentPace = remainingToGoal > 0 ? Math.ceil(remainingToGoal / Math.max(0.5, winNetProfit)) : 0;

    return {
        currentBank,
        totalNetPnL,
        wins,
        losses,
        totalOps,
        winRate,
        goalPct,
        remainingToGoal,
        cycleWins,
        cycleLosses,
        cyclePnL,
        cycleBalance,
        winsNeeded,
        eventsLeft,
        suggestedStake,
        cycleTargetProfit,
        phases,
        activePhase,
        winNetProfit,
        projectedBankAfterWin,
        projectedGoalPctAfterWin,
        lossCycleRemaining,
        nextStakeAfterLoss,
        cyclesRemaining,
        winsRemainingAtCurrentPace
    };
}

/** Gera as 3 fases escalonadas dinamicamente entre initialBank e targetBank. */
export function getProjectionPhases(state, currentBank, payoutPct) {
    const start = state.initialBank;
    const end = state.targetBank;
    const span = Math.max(30, end - start);

    const p1End = Math.round(start + span * 0.27); // ~320 quando 255->500
    const p2End = Math.round(start + span * 0.63); // ~410 quando 255->500

    const cap1 = Math.max(10, Math.round(start * 0.098));   // R$ 25,00
    const cap2 = Math.max(12, Math.round(p1End * 0.10));    // R$ 32,00
    const cap3 = Math.max(15, Math.round(p2End * 0.098));   // R$ 40,00

    const factor = getFullCycleFactor(payoutPct / 100);

    const rawPhases = [
        {
            num: 1,
            name: 'Fase 1 • Acumulação Base',
            minBank: start,
            maxBank: p1End,
            cycleCap: cap1,
            baseEntry: computeMasanielloStep(cap1, payoutPct, 2, 5, cap1).stake,
            cycleProfit: Math.round((cap1 * factor - cap1) * 100) / 100,
            isCurrent: currentBank < p1End
        },
        {
            num: 2,
            name: 'Fase 2 • Escalonamento Intermediário',
            minBank: p1End,
            maxBank: p2End,
            cycleCap: cap2,
            baseEntry: computeMasanielloStep(cap2, payoutPct, 2, 5, cap2).stake,
            cycleProfit: Math.round((cap2 * factor - cap2) * 100) / 100,
            isCurrent: currentBank >= p1End && currentBank < p2End
        },
        {
            num: 3,
            name: 'Fase 3 • Reta Final até a Meta',
            minBank: p2End,
            maxBank: end,
            cycleCap: cap3,
            baseEntry: computeMasanielloStep(cap3, payoutPct, 2, 5, cap3).stake,
            cycleProfit: Math.round((cap3 * factor - cap3) * 100) / 100,
            isCurrent: currentBank >= p2End
        }
    ];

    return rawPhases.map(p => ({
        ...p,
        isCompleted: currentBank >= p.maxBank,
        cyclesNeeded: Math.max(1, Math.ceil((p.maxBank - p.minBank) / Math.max(1, p.cycleProfit)))
    }));
}
