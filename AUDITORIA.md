# Relatório de Auditoria — Módulo de Gestão de Banca, Dimensionamento de Entrada e Controle de Risco

**Escopo:** `src/engine.js`, `src/actions.js`, `src/state.js`, `src/render.js`, `src/main.js`, `server/db.js`, `server/app.js`
**Data:** 07/12/2026 · **Testes:** `npm test` → **13/13 aprovados** (Node `node:test`, sem dependências extras)

---

## 1. Fórmulas e regras encontradas no código (estado anterior)

| # | O que existia | Problema | Situação |
|---|---------------|----------|----------|
| 1 | **Script do HTML original** não executava (`});` sem chave de abertura → `SyntaxError`) e **não havia listener para `btn-win`/`btn-loss`** | Painel era estático; nenhum cálculo rodava | ✅ Reescrito (`src/main.js`) |
| 2 | Recorrência da matriz `M[n][k]` com **denominador invertido** (`prevWin + (odds-1)·prevLoss`) | Gerava `M[n][k] > M[n-1][k]` → `s = C·(1 − M[n][k]/M[n−1][k])` **negativa** → entrada sempre no piso de **R$ 0,50** | ✅ Corrigido: denominador `prevLoss + payout·prevWin` |
| 3 | **Razão invertida** no cálculo da stake (`1 − M[n−1][k]/M[n][k]`) | Mesmo efeito: stake negativa/piso | ✅ Corrigido: `s = C·(1 − M[n][k]/M[n−1][k])`, derivada de `(C−s)·M[n−1][k] = (C+s·payout)·M[n−1][k−1] = M[n][k]·C` |
| 4 | Sem **dobro 2x / Martingale / gale** em lugar algum do código | — | ✅ **Confirmado ausente** (busca por `2x`, `martingale`, `gale`, `dobrar` em `src/` e `server/`) |
| 5 | Modo Soros usava **heurística sobre o histórico** (`prevOp.stake >= lastOp.stake`) | Frágil (dependia da ordem global do histórico, não do ciclo) | ✅ Substituído por `contarVitoriasConsecutivas(cycleEvents)` + `calcularSoros()` |
| 6 | Mão base dos modos B/C era **2,85% fixo para ambos** | Especificação pede **2,75%** no Soros e 2,75%–3% no Proporcional | ✅ `SOROS_BASE_PCT = 2,75` · `PROPORTIONAL_PCT = 2,85` |
| 7 | Fases em `0,27`/`0,63` da trajetória → degraus em **321 / 409** | Especificação exige **320 / 410** | ✅ `PHASE_SPLIT_1 = 0,2653` · `PHASE_SPLIT_2 = 0,6327` (320 e 410 exatos) |
| 8 | Escalonamento era só **sugerido para cima** (botão, `≥408`/`≥320`) | Sem rebaixamento automático (proteção de drawdown) | ✅ `verificarEscalonamentoFase()` + rebaixa **automática** |
| 9 | **Sem Stop Loss Diário** (apenas trava de 3 perdas por ciclo) | Perdas seguidas atravessando ciclos não bloqueavam | ✅ Novo: `contarPerdasConsecutivasDoDia()` + `validarTravaRisco()` |
| 10 | Histórico gravava só `time` (HH:MM:SS), sem **timestamp/ativo/timeframe/setup/modo/status** | Sem auditabilidade completa (item 5.3) | ✅ Novas colunas + migração automática do SQLite |
| 11 | Textos fixos do mockup (“Entrada base ~R$ 7,25”, “Meta: +R$ 13,50”) | Inconsistentes com a matemática | ✅ Todos calculados em tempo real |

**Nota (item 2.1 — recuperação):** não foi encontrado nenhum cálculo de recuperação tradicional no código.
Ainda assim, a fórmula correta foi implementada e testada:
`calcularEntradaRecuperacao(perdaAcumulada, lucroAlvo, payoutPct) = (perda + alvo) / payout`
— em 85%, `R$ 7` de perda exigem **R$ 8,24** (a fórmula cobre), enquanto **dobrar a mão falha no 3º gale** (`8 × 0,85 = 6,80 < 7,00` → líquido **−R$ 0,20**) e 5 gales de R$ 7 consomem **R$ 217** (> R$ 200 citados na spec).

---

## 2. Status por item da especificação

### §2 — Problemas a corrigir
| Item | Status | Evidência |
|------|--------|-----------|
| 2.1 Fórmula exata de recuperação (sem 2x) | ✅ | `calcularEntradaRecuperacao` + teste “Recuperação exata… dobrar falha no 3º gale” |
| 2.2 Bloquear Martingale ilimitado | ✅ | Não existe; risco limitado ao `capitalCiclo` (≤ ~10% da banca) + travas §5.2 |
| 2.3 Entrada ligada a saldo/payout/meta + falta/ciclos | ✅ | `getDerivedMetrics` → `suggestedStake`, `remainingToGoal`, `cyclesRemaining`, `winsRemainingAtCurrentPace` (UI: “Distância para Meta”, “~N ciclos líquidos (ou M wins)”) |

### §3 — Modos de gestão
| Modo | Status | Detalhe |
|------|--------|---------|
| **A — Masaniello 2 de 5** (padrão) | ✅ | Alocação 9,8% (`cap1 = round(banca·0,098)` → R$ 25 em R$ 255); matriz de estado restante (`tentativasRestantes`, `vitoriasFaltantes`, `saldoCicloRestante`, `payout`); trava rígida de **3 perdas** → ciclo encerra, **sobra residual preservada**, alerta de pausa e novo ciclo **no mesmo patamar** (capital vem da fase, nunca é dobrado) |
| **B — Soros Nível 1** | ✅ | Base **2,75%** (R$ 7,01 em R$ 255); após LOSS/início → base; após 1º WIN → `base·(1+payout)` (R$ 12,97); após 2º WIN → ciclo fecha e reseta |
| **C — Mão Proporcional** | ✅ | `banca·2,85%` (faixa 2,75%–3%), **sem multiplicação após LOSS**; stop diário em 3 perdas consecutivas (configurável 1–10) |

### §4 — Escalonamento progressivo
| Degrau | Especificação | Código |
|--------|---------------|--------|
| Fase 1 | banca < 320 → cap **25** | ✅ `< 320` → 25 |
| Fase 2 | 320 – 409,99 → cap **32** | ✅ |
| Fase 3 | ≥ 410 → cap **40** | ✅ |
| Proteção | rebaixar **automaticamente** ao recuar | ✅ `autoEscalatePhase()` (aplicado a cada render quando `direction === 'down'`) |
| Risco | ≤ 10% da banca por fase | ✅ teste “Risco ≤ 10% em cada fase” |

### §5 — UI e integridade
| Item | Status |
|------|--------|
| 5.1 Sugestão preenchida no input (editável) | ✅ |
| 5.1 Simulação “Se WIN: +R$ X (novo saldo / % da meta)” e “Se LOSS: −R$ Y (próxima entrada sugerida)” | ✅ `updateStakePreview` |
| 5.1 Distância até a meta + ciclos/vitórias restantes | ✅ |
| 5.2 Trava do ciclo com confirmação explícita | ✅ banner + overlay + botões desabilitados |
| 5.2 **Stop Loss Diário** com confirmação explícita | ✅ novo (banner âmbar + overlay “Confirmar e Continuar” + `acknowledgeDailyStop`) |
| 5.3 Auditoria: timestamp, ativo, timeframe, setup, modoGestao, entrada, payout, resultado, lucro, banca, statusCiclo | ✅ gravados no SQLite (colunas novas com **migração automática**), exibidos no histórico e no **CSV** |

---

## 3. Funções entregues (tipagem estrita via JSDoc + validação em runtime)

| Função | Arquivo | Papel |
|--------|---------|-------|
| `calcularProximaEntradaMasaniello(capitalCiclo, payoutPct, tentativasRestantes, vitoriasFaltantes, saldoCicloRestante)` | `src/engine.js` | Modo A (DP + igualação); lança `TypeError` para argumentos não numéricos |
| `calcularSoros(baseStake, payoutPct, vitoriasConsecutivas)` | `src/engine.js` | Modo B |
| `calcularEntradaRecuperacao(perdaAcumulada, lucroAlvo, payoutPct)` | `src/engine.js` | Fórmula do item 2.1 |
| `verificarEscalonamentoFase(bancaAtual, cfg)` | `src/engine.js` | Modo/§4: fase, capital sugerido, `up/down/none` |
| `validarTravaRisco(ctx)` | `src/engine.js` | §5.2: ciclo (3L) + diário (N seguidas) + saldo |
| `contarPerdasConsecutivasDoDia(history, dateKey, baseIndex)` | `src/engine.js` | Stop diário |
| `contarVitoriasConsecutivas(events)` | `src/engine.js` | Passo do Soros |
| `autoEscalatePhase()` | `src/render.js` | Rebaixa automática (drawdown) |
| `acknowledgeDailyStop()` | `src/actions.js` | Liberação explícita do stop diário |

Compatibilidade: `computeMasanielloStep` (antigo nome) continua exportado como delegação.

### Testes (`npm test` — `tests/engine.test.mjs`)
1. Entrada inicial correta (R$ 3,30 / meta +R$ 4,10 em ciclo de R$ 25 a 85%);
2. Invariantes para **payouts 75%–95%** (stake positiva, ≤ saldo, igualação das ramificações, conferência com implementação de referência independente);
3. **3 perdas consecutivas**: stakes crescentes, sobra residual > 0, trava `ciclo` com confirmação;
4. Soros: base → `base·(1+payout)` → reset no 2º WIN;
5. Proporcional: faixa 2,75%–3% e não multiplicação após LOSS;
6. Fases: **320/410 exatos**, capitais 25/32/40, risco ≤ 10%;
7. Proteção de drawdown (`direction: 'down'`);
8. Stop diário (contagem, dia anterior, base pós-confirmação, WIN zera, tipos de trava);
9. Timestamps locais auditáveis;
10. Recuperação exata × dobrar (2x);
11. Tipagem estrita (`TypeError`).

---

## 4. Divergências e decisões registradas

1. **“+54% sobre o capitalCiclo em payout 85%” (§3.A) não é alcançável de forma garantida.**
   O máximo que a igualação Masaniello assegura para **2 vitórias em 5 tentativas a 85%** é o fator
   **1,164 → +16,4%** (R$ 25 → +R$ 4,10). Os +54% (≈ +R$ 13,50) correspondem ao **texto fixo do mockup**,
   que pressupunha entradas de ~R$ 7,9 (31,8% do bloco) — ou seja, mão fixa, não Masaniello; com essas
   entradas **3 perdas consecutivas consomem o bloco inteiro** (o oposto do “risco travado”).
   **Decisão:** manter o máximo garantido (matriz de probabilidade restante, conforme §3.A) e exibir o
   valor calculado. Se a operação preferir o alvo de +54%, basta aumentar `Capital do Ciclo` ou baixar o
   `K`… lembrando que o risco deixa de ser travado.
2. **Trava de 3 perdas** é contada **dentro do ciclo** (não apenas seguidas). Mais estrita que “3 seguidas”:
   `W,L,L,L` também trava — o bloco matematicamente não fecha mais com folga.
3. **Escalonamento para cima é sugerido** (pílula “Escalonar Ciclo para R$ 32,00”, exige clique) e
   **para baixo é automático** — interpretação literal de “Sugerir/escalonar…” (§4) e
   “rebaixar **automaticamente**” (Regra de Proteção). Valores manuais **acima** do degrau da fase são
   rebaixados sozinhos (risco ≤ 10%); valores **abaixo** são respeitados (mais conservadores).
4. **Colunas legadas** (operações anteriores à auditoria) ficam com `timestamp/asset/…` vazios; a contagem do
   stop diário ignora data nesses registros e não bloqueia por conta deles.
5. **Duas confirmações consecutivas** quando ciclo e diário travam juntos: primeiro “Novo Ciclo Limpo”
   (§5.2), depois “Confirmar e Reiniciar Sequência” (stop diário).

---

## 5. Como validar

```bash
npm test          # 13 testes do motor
npm run dev       # painel em http://localhost:5173 (API :3180)
npm run db:info   # destino, motor, nº de operações e P&L
```
