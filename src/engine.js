/**
 * MOTOR MATEMÁTICO MASANIELLO (2 ACERTOS EM 5 TENTATIVAS) & GESTÃO DE ESTADO
 *
 * Tipagem: todas as funções públicas usam JSDoc estrito (@param {number} etc.).
 * Os testes em tests/engine.test.mjs validam os invariantes (payout 75%–95%,
 * 3 perdas consecutivas, travas de risco e escalonamento de fases).
 */

// ---------------------------------------------------------------------------
// Parâmetros do motor (fonte única de verdade)
// ---------------------------------------------------------------------------

/** K — vitórias necessárias para fechar o ciclo (Modo A). */
export const MASANIELLO_WINS = 2;
/** N — tentativas totais do ciclo (Modo A). */
export const MASANIELLO_ATTEMPTS = 5;
/** Trava rígida: no máximo 3 perdas no ciclo. */
export const MAX_CYCLE_LOSSES = 3;
/** Modo B — mão base do Soros Nível 1 (% da banca). */
export const SOROS_BASE_PCT = 2.75;
/** Modo C — mão fixa proporcional (% da banca, faixa 2,75%–3%). */
export const PROPORTIONAL_PCT = 2.85;
/** Stop Loss Diário: perdas consecutivas que travam novas entradas. */
export const DEFAULT_DAILY_STOP_LIMIT = 3;
/** Piso da entrada (R$). */
export const MIN_STAKE = 0.50;
/**
 * Frações da trajetória que reproduzem os degraus oficiais
 * 255 → 320 (Fase 1|2) e 255 → 410 (Fase 2|3) da especificação.
 */
export const PHASE_SPLIT_1 = 0.2653;
export const PHASE_SPLIT_2 = 0.6327;

// ---------------------------------------------------------------------------
// Modo A — Ciclos Masaniello
// ---------------------------------------------------------------------------

/**
 * CÁLCULO DA PRÓXIMA ENTRADA (MASANIELLO).
 * Monta a matriz binomial de estado restante do ciclo
 * (tentativasRestantes, vitoriasFaltantes, saldoCicloRestante, payout) e
 * resolve a igualação das ramificações
 *   (C − s)·M[n−1][k] = (C + s·payout)·M[n−1][k−1] = M[n][k]·C
 * => s = C · (1 − M[n][k] / M[n−1][k]).
 *
 * @param {number} capitalCiclo            capital alocado ao bloco
 * @param {number} payoutPct               payout real do ativo (ex.: 85)
 * @param {number} tentativasRestantes     N restante (0..5)
 * @param {number} vitoriasFaltantes       K restante (0..2)
 * @param {number} saldoCicloRestante      saldo vivo do bloco
 * @returns {{stake: number, targetFinalCapital: number}}
 */
export function calcularProximaEntradaMasaniello(
    capitalCiclo,
    payoutPct,
    tentativasRestantes,
    vitoriasFaltantes,
    saldoCicloRestante
) {
    const capital = Number(capitalCiclo);
    const payout = Math.max(0.01, Number(payoutPct) / 100);
    const winsNeeded = Math.trunc(Number(vitoriasFaltantes));
    const eventsLeft = Math.trunc(Number(tentativasRestantes));
    const balance = Number(saldoCicloRestante);

    if (![capital, payout, balance].every(Number.isFinite)) {
        throw new TypeError('calcularProximaEntradaMasaniello: argumentos numéricos inválidos.');
    }

    const odds = 1 + payout; // Retorno bruto por unidade apostada

    if (winsNeeded <= 0 || eventsLeft <= 0 || balance <= 0) {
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
                // Igualação das duas ramificações (denominador: perda + payout·vitória)
                M[n][k] = (odds * prevWin * prevLoss) / (prevLoss + (odds - 1) * prevWin);
            }
        }
    }

    const mCurr = M[nMax][kMax];          // M[n][k]    (fator do estado atual)
    const mLoss = M[nMax - 1][kMax];      // M[n-1][k]  (fator se der loss)

    let stake = 0;
    if (mCurr > 0 && mLoss > 0) {
        stake = balance * (1 - (mCurr / mLoss));
    } else {
        // Caso k === n (precisa acertar todas as restantes): all-in do saldo do bloco
        stake = balance;
    }

    const fullFactor = getFullCycleFactor(payout);
    const targetFinalCapital = capital * fullFactor;

    return {
        stake: Math.max(MIN_STAKE, Math.round(stake * 100) / 100),
        targetFinalCapital: Math.round(targetFinalCapital * 100) / 100
    };
}

/** @deprecated Use calcularProximaEntradaMasaniello (mantido por compatibilidade). */
export function computeMasanielloStep(capital, payoutPct, winsNeeded, eventsLeft, currentCycleBalance) {
    return calcularProximaEntradaMasaniello(capital, payoutPct, eventsLeft, winsNeeded, currentCycleBalance);
}

// ---------------------------------------------------------------------------
// Modo B — Alavancagem Segura (Soros Nível 1)
// ---------------------------------------------------------------------------

/**
 * Próxima entrada do Soros Nível 1.
 *  • 0 vitórias (início ou após LOSS) -> mão base
 *  • 1ª vitória                        -> base + lucro obtido = base · (1 + payout)
 *  • 2ª vitória consecutiva            -> ciclo fecha e a mão volta à base
 *
 * @param {number} baseStake            mão base (≈ 2,75% da banca)
 * @param {number} payoutPct            payout em %
 * @param {number} vitoriasConsecutivas  vitórias seguidas no ciclo atual (0..2)
 * @returns {number}
 */
export function calcularSoros(baseStake, payoutPct, vitoriasConsecutivas) {
    const base = Math.max(MIN_STAKE, Number(baseStake) || 0);
    const payout = Math.max(0, Number(payoutPct) || 0) / 100;
    const wins = Math.trunc(Number(vitoriasConsecutivas) || 0);

    if (wins <= 0) return round2(base);
    if (wins === 1) return round2(base * (1 + payout)); // reinveste base + lucro
    return round2(base); // 2º WIN fecha o ciclo -> reseta para a base
}

// ---------------------------------------------------------------------------
// Recuperação exata (fórmula da especificação — sem dobro 2x)
// ---------------------------------------------------------------------------

/**
 * Entrada que recupera integralmente as perdas acumuladas + lucro alvo de uma
 * única vez em payout < 100%:  Entrada = (Perda Acumulada + Lucro Alvo) / Payout.
 * (Substitui "dobrar a mão" — em 85%, dobrar NÃO recupera a partir da 3ª tentativa.)
 *
 * @param {number} perdaAcumulada soma das perdas a recuperar
 * @param {number} lucroAlvo      lucro desejado sobre a recuperação
 * @param {number} payoutPct       payout em %
 * @returns {number}
 */
export function calcularEntradaRecuperacao(perdaAcumulada, lucroAlvo, payoutPct) {
    const perda = Math.max(0, Number(perdaAcumulada) || 0);
    const alvo = Math.max(0, Number(lucroAlvo) || 0);
    const payout = Math.max(0.01, Number(payoutPct) || 0) / 100;
    return round2((perda + alvo) / payout);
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

/** Arredonda para 2 casas (centavos). */
function round2(v) {
    return Math.round(v * 100) / 100;
}

// ---------------------------------------------------------------------------
// Stop Loss Diário (perdas consecutivas no mesmo dia)
// ---------------------------------------------------------------------------

/**
 * Conta as perdas consecutivas no fim do histórico dentro do dia informado,
 * ignorando lançamentos anteriores a `baseIndex` (usado para liberar o bloqueio
 * após confirmação explícita do operador).
 *
 * @param {Array<{result: string, timestamp?: string}>} history
 * @param {string} dateKey   'YYYY-MM-DD' do dia corrente
 * @param {number} baseIndex índice a partir do qual contar (0 = início)
 * @returns {number}
 */
export function contarPerdasConsecutivasDoDia(history, dateKey, baseIndex = 0) {
    const list = Array.isArray(history) ? history : [];
    let count = 0;

    for (let i = list.length - 1; i >= Math.max(0, baseIndex); i--) {
        const op = list[i];
        if (op.timestamp && dateKey && op.timestamp.slice(0, 10) !== dateKey) break; // dia anterior
        if (op.result === 'LOSS') count += 1;
        else break; // um WIN zera a sequência
    }
    return count;
}

/** Vitórias consecutivas no fim dos eventos do ciclo (0, 1 ou 2). */
export function contarVitoriasConsecutivas(events) {
    const list = Array.isArray(events) ? events : [];
    let count = 0;
    for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].result === 'WIN') count += 1;
        else break;
    }
    return count;
}

/**
 * Valida as travas de segurança operacional antes de aceitar uma nova entrada.
 * Regras:
 *   • Stop Loss do Ciclo — 3 perdas no ciclo  -> bloqueia até "Novo Ciclo Limpo" (confirmação).
 *   • Stop Loss Diário   — N perdas seguidas no dia (padrão 3) -> bloqueia até confirmação.
 *   • Entrada maior que a banca disponível    -> bloqueia.
 *
 * @param {{cycleLocked?: boolean, dailyStopHit?: boolean, dailyStopCount?: number,
 *          dailyStopLimit?: number, currentBank?: number, stake?: number}} ctx
 * @returns {{blocked: boolean, type: 'ciclo'|'diario'|'saldo'|null,
 *            requiresConfirmation: boolean, message: string}}
 */
export function validarTravaRisco(ctx = {}) {
    const cycleLocked = Boolean(ctx.cycleLocked);
    const dailyStopHit = Boolean(ctx.dailyStopHit);
    const dailyStopCount = Math.max(0, Number(ctx.dailyStopCount) || 0);
    const dailyStopLimit = Math.max(1, Number(ctx.dailyStopLimit) || DEFAULT_DAILY_STOP_LIMIT);
    const currentBank = Number(ctx.currentBank) || 0;
    const stake = Number(ctx.stake) || 0;

    if (cycleLocked) {
        return {
            blocked: true,
            type: 'ciclo',
            requiresConfirmation: true,
            message: `Stop Loss do Ciclo: 3 perdas no bloco atual. Abra um novo ciclo limpo para continuar.`
        };
    }

    if (dailyStopHit) {
        return {
            blocked: true,
            type: 'diario',
            requiresConfirmation: true,
            message: `Stop Loss Diário: ${dailyStopCount} perdas consecutivas hoje (limite ${dailyStopLimit}). Confirme para reiniciar a sequência.`
        };
    }

    if (stake > 0 && stake > currentBank) {
        return {
            blocked: true,
            type: 'saldo',
            requiresConfirmation: false,
            message: `Entrada (${stake}) maior que a banca disponível (${currentBank}).`
        };
    }

    return { blocked: false, type: null, requiresConfirmation: false, message: '' };
}

// ---------------------------------------------------------------------------
// Escalonamento Progressivo por Fases (juros compostos + proteção de drawdown)
// ---------------------------------------------------------------------------

/**
 * Controlador de degraus de banca: devolve o capital de ciclo correto para a
 * fase atual (≈ 10% da banca), sinalizando subida (compound) ou rebaixamento
 * automático (proteção de drawdown).
 *
 * Trajetória oficial: 255 → Fase 1 < 320 (cap 25) · Fase 2 320–409,99 (cap 32)
 *                     → Fase 3 ≥ 410 (cap 40).
 *
 * @param {number} bancaAtual
 * @param {{initialBank: number, targetBank: number, cycleCapital: number,
 *          defaultPayout?: number}} cfg
 * @returns {{recommendedCap: number, phaseNum: number, phaseName: string,
 *            direction: 'up'|'down'|'none', shouldApply: boolean}}
 */
export function verificarEscalonamentoFase(bancaAtual, cfg) {
    const stateLike = {
        initialBank: Number(cfg.initialBank) || 0,
        targetBank: Number(cfg.targetBank) || 0,
        cycleCapital: Number(cfg.cycleCapital) || 0
    };
    const phases = getProjectionPhases(stateLike, Number(bancaAtual) || 0, cfg.defaultPayout || 85);
    const phase = phases.find(p => p.isCurrent) || phases[phases.length - 1];

    const recommendedCap = phase.cycleCap;
    const currentCap = stateLike.cycleCapital;
    const direction = currentCap > recommendedCap ? 'down' : currentCap < recommendedCap ? 'up' : 'none';

    return {
        recommendedCap,
        phaseNum: phase.num,
        phaseName: phase.name,
        direction,
        shouldApply: direction !== 'none'
    };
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

    // Mão base dos modos B e C (% da banca — sem multiplicação após perda)
    const sorosBase = Math.max(MIN_STAKE, round2((currentBank * SOROS_BASE_PCT) / 100));
    const proportionalBase = Math.max(MIN_STAKE, round2((currentBank * PROPORTIONAL_PCT) / 100));
    const sorosStep = contarVitoriasConsecutivas(state.cycleEvents);

    // Sugestão da próxima entrada conforme o modo de projeção ativo
    let suggestedStake = masaniello.stake;

    if (state.projectionMode === 'soros1') {
        // Modo B: base -> (1º WIN) base·(1+payout) -> (2º WIN) fecha e reseta
        suggestedStake = calcularSoros(sorosBase, payout, sorosStep);
    } else if (state.projectionMode === 'proportional') {
        // Modo C: mão fixa proporcional (2,85% da banca), idêntica após LOSS
        suggestedStake = proportionalBase;
    }

    // A sugestão não pode ultrapassar a banca atual
    suggestedStake = Math.min(currentBank, Math.max(MIN_STAKE, round2(suggestedStake)));

    // Simulação se a próxima entrada sugerida der WIN
    const winNetProfit = Math.round((suggestedStake * payoutDecimal) * 100) / 100;
    const projectedBankAfterWin = Math.round((currentBank + winNetProfit) * 100) / 100;
    const projectedGoalPctAfterWin = Math.max(0, Math.min(100, ((projectedBankAfterWin - state.initialBank) / totalDistance) * 100));

    // Simulação se a próxima entrada sugerida der LOSS
    const bankAfterLoss = Math.max(0, round2(currentBank - suggestedStake));
    const lossCycleRemaining = Math.max(0, round2(cycleBalance - suggestedStake));
    let nextStakeAfterLoss = Math.max(MIN_STAKE, round2(bankAfterLoss * PROPORTIONAL_PCT / 100));
    if (state.projectionMode === 'masaniello') {
        if (cycleLosses + 1 >= MAX_CYCLE_LOSSES || eventsLeft - 1 <= 0 || lossCycleRemaining <= 0) {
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
        // Após LOSS o Soros volta à mão base (nunca multiplica o prejuízo)
        nextStakeAfterLoss = sorosBase;
    }

    // Stop Loss Diário — perdas consecutivas no dia corrente (trava com confirmação)
    const dateKey = localDateKey(new Date());
    const dailyStopLimit = Math.max(1, Number(state.dailyStopLimit) || DEFAULT_DAILY_STOP_LIMIT);
    const dailyStopBase = state.dailyStopDate === dateKey ? Math.max(0, Number(state.dailyStopBase) || 0) : 0;
    const dailyStopCount = contarPerdasConsecutivasDoDia(state.history, dateKey, dailyStopBase);
    const dailyStopHit = dailyStopCount >= dailyStopLimit;

    // Validação conjunta das travas (ciclo + diário + saldo)
    const riskCheck = validarTravaRisco({
        cycleLocked: state.cycleLocked,
        dailyStopHit,
        dailyStopCount,
        dailyStopLimit,
        currentBank,
        stake: suggestedStake
    });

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
        winsRemainingAtCurrentPace,
        // Modos B e C
        sorosBase,
        sorosStep,
        proportionalBase,
        // Stop Loss Diário + validação conjunta das travas
        dateKey,
        dailyStopCount,
        dailyStopLimit,
        dailyStopHit,
        riskCheck,
        bankAfterLoss
    };
}

export function localDateKey(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Timestamp local auditável 'YYYY-MM-DDTHH:MM:SS'. */
export function localTimestamp(d = new Date()) {
    return `${localDateKey(d)}T${d.toTimeString().slice(0, 8)}`;
}

/** Gera as 3 fases escalonadas dinamicamente entre initialBank e targetBank. */
export function getProjectionPhases(state, currentBank, payoutPct) {
    const start = state.initialBank;
    const end = state.targetBank;
    const span = Math.max(30, end - start);

    const p1End = Math.round(start + span * PHASE_SPLIT_1); // 320 quando 255->500
    const p2End = Math.round(start + span * PHASE_SPLIT_2); // 410 quando 255->500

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
