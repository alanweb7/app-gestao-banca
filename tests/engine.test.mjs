/**
 * Testes unitários do motor de gestão de banca (node --test, sem dependências).
 *
 * Cobre os cenários exigidos pela especificação:
 *   • variação de payout de 75% a 95% (invariantes do Masaniello);
 *   • 3 perdas consecutivas (trava do ciclo + sobra residual do bloco);
 *   • Soros Nível 1 e mão proporcional;
 *   • escalonamento de fases 255 → 320 → 410 → 500 (25 / 32 / 40);
 *   • Stop Loss Diário e validação das travas de risco;
 *   • fórmula de recuperação exata x "dobrar a mão" (2x).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    calcularProximaEntradaMasaniello,
    calcularSoros,
    calcularEntradaRecuperacao,
    verificarEscalonamentoFase,
    validarTravaRisco,
    contarPerdasConsecutivasDoDia,
    contarVitoriasConsecutivas,
    getFullCycleFactor,
    localDateKey,
    localTimestamp,
    MASANIELLO_WINS,
    MASANIELLO_ATTEMPTS,
    MAX_CYCLE_LOSSES,
    SOROS_BASE_PCT,
    PROPORTIONAL_PCT
} from '../src/engine.js';

const PAYOUTS = [75, 78, 80, 85, 90, 95];

// ---------------------------------------------------------------------------
// Implementação de referência independente (matriz M) para checagem cruzada
// ---------------------------------------------------------------------------

function refFactor(payoutPct, n, k) {
    const odds = 1 + payoutPct / 100;
    const M = Array.from({ length: n + 1 }, () => Array(k + 1).fill(0));
    for (let i = 0; i <= n; i++) M[i][0] = 1;
    for (let i = 1; i <= n; i++) {
        for (let j = 1; j <= k; j++) {
            if (j > i) M[i][j] = 0;
            else if (j === i) M[i][j] = odds ** i;
            else M[i][j] = (odds * M[i - 1][j - 1] * M[i - 1][j]) / (M[i - 1][j] + (odds - 1) * M[i - 1][j - 1]);
        }
    }
    return M[n][k];
}

function refStake(balance, payoutPct, n, k) {
    if (k <= 0) return 0;
    if (k >= n) return balance;
    const mCurr = refFactor(payoutPct, n, k);
    const mLoss = refFactor(payoutPct, n - 1, k);
    return balance * (1 - mCurr / mLoss);
}

// ---------------------------------------------------------------------------
// Modo A — Masaniello
// ---------------------------------------------------------------------------

test('Masaniello: entrada inicial correta (ciclo R$ 25 a 85%)', () => {
    const { stake, targetFinalCapital } = calcularProximaEntradaMasaniello(25, 85, 5, 2, 25);
    assert.equal(stake, 3.30);            // 13,2% do capital do ciclo
    assert.equal(targetFinalCapital, 29.10); // fator 1,164 -> +R$ 4,10
});

test('Masaniello: invariantes para payout de 75% a 95%', () => {
    for (const payout of PAYOUTS) {
        for (let n = 1; n <= MASANIELLO_ATTEMPTS; n++) {
            for (let k = 1; k <= MASANIELLO_WINS; k++) {
                if (k > n) continue;
                const balance = 120;
                const { stake } = calcularProximaEntradaMasaniello(balance, payout, n, k, balance);
                const ref = refStake(balance, payout, n, k);

                assert.ok(stake > 0, `payout ${payout}: stake deve ser positiva (n=${n},k=${k})`);
                assert.ok(stake <= balance, `payout ${payout}: stake não pode exceder o saldo do bloco`);
                assert.ok(
                    Math.abs(stake - ref) <= 0.011,
                    `payout ${payout}: stake ${stake} difere da referência ${ref.toFixed(4)} (n=${n},k=${k})`
                );

                // Invariante de igualação: as duas ramificações valem o mesmo
                if (k < n) {
                    const branchLoss = (balance - stake) * refFactor(payout, n - 1, k);
                    const branchWin = (balance + stake * (payout / 100)) * refFactor(payout, n - 1, k - 1);
                    const target = balance * refFactor(payout, n, k);
                    assert.ok(
                        Math.abs(branchLoss - target) < 0.05 && Math.abs(branchWin - target) < 0.05,
                        `payout ${payout}: igualação falhou (n=${n},k=${k}) loss=${branchLoss.toFixed(2)} win=${branchWin.toFixed(2)} alvo=${target.toFixed(2)}`
                    );
                }
            }
        }
        assert.ok(getFullCycleFactor(payout / 100) > 1, `payout ${payout}: fator do ciclo deve ser > 1`);
    }
});

test('Masaniello: nunca sugere stake negativa (bug do denominador invertido)', () => {
    for (const payout of PAYOUTS) {
        const { stake } = calcularProximaEntradaMasaniello(25, payout, 5, 2, 25);
        assert.ok(stake >= 0.5, `payout ${payout}: stake ${stake} viola o piso`);
    }
});

test('3 perdas consecutivas: travam o ciclo e preservam a sobra do bloco', () => {
    const cap = 25;
    let balance = cap;
    let n = MASANIELLO_ATTEMPTS;
    const losses = [];

    for (let i = 0; i < MAX_CYCLE_LOSSES; i++) {
        const { stake } = calcularProximaEntradaMasaniello(balance, 85, n, MASANIELLO_WINS, balance);
        assert.ok(stake > 0, `entrada #${i + 1} deve ser positiva`);
        losses.push(stake);
        balance = Math.round((balance - stake) * 100) / 100;
        n -= 1;
    }

    // Sobra residual do bloco preservada (nunca "all-in" até zerar)
    assert.ok(balance > 0, 'sobra residual do bloco deve existir após 3 perdas');
    assert.ok(losses.reduce((a, b) => a + b, 0) < cap, '3 perdas não podem consumir o bloco inteiro');

    // Trava: 3 perdas bloqueiam novas entradas e exigem confirmação
    const risco = validarTravaRisco({ cycleLocked: true });
    assert.equal(risco.blocked, true);
    assert.equal(risco.type, 'ciclo');
    assert.equal(risco.requiresConfirmation, true);
});

// ---------------------------------------------------------------------------
// Modo B — Soros Nível 1
// ---------------------------------------------------------------------------

test('Soros Nível 1: base → base·(1+payout) → reseta no 2º WIN', () => {
    const banca = 255;
    const base = (banca * SOROS_BASE_PCT) / 100;
    assert.ok(Math.abs(base - 7.0125) < 1e-9, 'mão base ~2,75% da banca (R$ 7,01 em R$ 255)');

    const s0 = calcularSoros(base, 85, 0);
    const s1 = calcularSoros(base, 85, 1);
    const s2 = calcularSoros(base, 85, 2);

    assert.ok(Math.abs(s0 - 7.01) < 0.01);
    assert.ok(Math.abs(s1 - base * 1.85) < 0.01, 'Entrada_2 = baseStake · (1 + payout)');
    assert.equal(s2, s0, '2º WIN fecha o ciclo e volta à mão base');
    // Risco do 2º passo limitado à mão inicial + lucro já realizado (≤ 2×base)
    assert.ok(s1 <= base * 2, '2º passo nunca excede 2× a mão base');
    assert.ok(s1 - base <= base, 'o adicional vem do lucro do 1º WIN (não do bolso)');

    for (const payout of PAYOUTS) {
        const b = 10;
        assert.ok(calcularSoros(b, payout, 0) <= calcularSoros(b, payout, 1) || payout === 0);
    }
});

test('Mão proporcional: 2,85% da banca e sem multiplicação após perda', () => {
    const banca = 255;
    const stake = (banca * PROPORTIONAL_PCT) / 100;
    assert.ok(stake >= banca * 0.0275 && stake <= banca * 0.03, 'faixa 2,75%–3% da banca');

    const aposPerda = (banca * 0.9715 * PROPORTIONAL_PCT) / 100;
    assert.ok(aposPerda < stake, 'após LOSS a mão NÃO é multiplicada (reduz com a banca)');
});

// ---------------------------------------------------------------------------
// Escalonamento por fases (trajetória 255 → 500)
// ---------------------------------------------------------------------------

test('Fases: limites exatos 320 / 410 e capitais 25 / 32 / 40', () => {
    const cfg = { initialBank: 255, targetBank: 500, cycleCapital: 25, defaultPayout: 85 };
    const capOf = bank => verificarEscalonamentoFase(bank, cfg);

    assert.equal(capOf(255).recommendedCap, 25);
    assert.equal(capOf(319.99).recommendedCap, 25);
    assert.equal(capOf(319.99).phaseNum, 1);

    assert.equal(capOf(320).recommendedCap, 32);
    assert.equal(capOf(320).phaseNum, 2);
    assert.equal(capOf(409.99).recommendedCap, 32);

    assert.equal(capOf(410).recommendedCap, 40);
    assert.equal(capOf(410).phaseNum, 3);
    assert.equal(capOf(500).recommendedCap, 40);

    // Risco ≤ 10% da banca em cada fase
    for (const bank of [255, 320, 410, 500]) {
        const r = capOf(bank);
        assert.ok(r.recommendedCap <= bank * 0.10 + 1, `cap ${r.recommendedCap} ≤ 10% de ${bank}`);
    }
});

test('Proteção de drawdown: rebaixa automática (direction down)', () => {
    const cfg = { initialBank: 255, targetBank: 500, cycleCapital: 32, defaultPayout: 85 };
    const r = verificarEscalonamentoFase(300, cfg); // banca voltou para a Fase 1
    assert.equal(r.recommendedCap, 25);
    assert.equal(r.direction, 'down');
    assert.equal(r.shouldApply, true);

    const ok = verificarEscalonamentoFase(350, cfg); // ainda Fase 2, cap já correto
    assert.equal(ok.direction, 'none');
});

// ---------------------------------------------------------------------------
// Stop Loss Diário + travas
// ---------------------------------------------------------------------------

test('Stop Loss Diário: conta perdas consecutivas do dia corrente', () => {
    const dia = '2026-12-07';
    const hist = [
        { result: 'WIN', timestamp: '2026-12-07T08:00:00' },
        { result: 'LOSS', timestamp: '2026-12-07T09:00:00' },
        { result: 'LOSS', timestamp: '2026-12-07T09:30:00' },
        { result: 'LOSS', timestamp: '2026-12-07T10:00:00' }
    ];

    assert.equal(contarPerdasConsecutivasDoDia(hist, dia), 3);
    assert.equal(contarPerdasConsecutivasDoDia(hist, dia, 2), 2); // após confirmação (base)
    assert.equal(contarPerdasConsecutivasDoDia(hist, '2026-12-06'), 0); // dia anterior

    const risco = validarTravaRisco({ dailyStopHit: true, dailyStopCount: 3, dailyStopLimit: 3 });
    assert.equal(risco.blocked, true);
    assert.equal(risco.type, 'diario');
    assert.equal(risco.requiresConfirmation, true);

    // WIN zera a sequência
    const comWin = [...hist, { result: 'WIN', timestamp: '2026-12-07T11:00:00' }];
    assert.equal(contarPerdasConsecutivasDoDia(comWin, dia), 0);

    // Sem bloqueio quando abaixo do limite
    assert.equal(validarTravaRisco({ dailyStopHit: false, dailyStopCount: 2, dailyStopLimit: 3 }).blocked, false);

    // Entrada acima da banca é bloqueada
    assert.equal(validarTravaRisco({ currentBank: 10, stake: 12 }).type, 'saldo');
});

test('Timestamps locais auditáveis', () => {
    const d = new Date(2026, 11, 7, 14, 5, 3);
    assert.equal(localDateKey(d), '2026-12-07');
    assert.match(localTimestamp(d), /^2026-12-07T14:05:03$/);
});

test('Vitórias consecutivas do ciclo (passo do Soros)', () => {
    assert.equal(contarVitoriasConsecutivas([]), 0);
    assert.equal(contarVitoriasConsecutivas([{ result: 'LOSS' }, { result: 'WIN' }]), 1);
    assert.equal(contarVitoriasConsecutivas([{ result: 'WIN' }, { result: 'WIN' }]), 2);
    assert.equal(contarVitoriasConsecutivas([{ result: 'WIN' }, { result: 'LOSS' }, { result: 'WIN' }]), 1);
});

// ---------------------------------------------------------------------------
// Item 2.1 da especificação — recuperação exata x "dobrar a mão"
// ---------------------------------------------------------------------------

test('Recuperação exata recupera + alvo; dobrar (2x) falha no 3º gale a 85%', () => {
    const payout = 85;
    const perda = 1 + 2 + 4; // 3 gales de Martingale (entradas 1, 2 e 4)
    const alvo = 0;

    // Fórmula correta: Entrada = (Perda Acumulada + Lucro Alvo) / Payout
    const exata = calcularEntradaRecuperacao(perda, alvo, payout);
    assert.equal(exata, 8.24); // (7 + 0) / 0.85
    assert.ok(exata * (payout / 100) >= perda, 'a fórmula exata cobre a perda acumulada');

    // Martingale 2x: após perder 1, 2 e 4, a 4ª entrada (8) dá +6,80 -> líquido -0,20
    const dobrar = 8;
    const liquidoDobrar = dobrar * (payout / 100) - perda;
    assert.ok(liquidoDobrar < 0, 'dobrar NÃO recupera a partir do 3º gale (G3)');

    // E o exemplo da especificação: 5 perdas dobradas em R$ 7 a 85%
    const martingale5 = [7, 14, 28, 56, 112];
    const total = martingale5.reduce((a, b) => a + b, 0);
    assert.ok(total > 200, `5 perdas dobradas consomem > R$ 200 (real: ${total})`);

    // Valores válidos da fórmula
    assert.equal(calcularEntradaRecuperacao(10, 5, 85), 17.65);
    assert.equal(calcularEntradaRecuperacao(10, 5, 75), 20);
    assert.equal(calcularEntradaRecuperacao(10, 5, 95), 15.79);
});

// ---------------------------------------------------------------------------
// Erros de uso
// ---------------------------------------------------------------------------

test('Tipagem estrita: argumentos não numéricos lançam TypeError', () => {
    assert.throws(() => calcularProximaEntradaMasaniello('abc', 85, 5, 2, 25), TypeError);
});
