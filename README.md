# Gestão de Banca Masaniello — Painel Pro (Vite + SQLite local)

App de gestão de banca (ciclo Masaniello **2 de 5** com trava de 3 perdas) baseado no modelo
`painel_de_gest_o_de_banca_masaniello.html`, rodando em **localhost** com **banco de dados local SQLite**
em `data/masaniello.db`.

## Stack

| Camada   | Tecnologia |
|----------|------------|
| Frontend | Vite 5 (Vanilla JS + Tailwind CDN, Chart.js, Lucide) |
| API local| Node + Express (`server/index.js`, porta **3180**) |
| Banco    | SQLite via `better-sqlite3` (`data/masaniello.db`) |
| Proxy    | Vite repassa `/api` → `http://localhost:3180` |

## Como rodar

```bash
npm install        # 1) dependências (uma única vez)
npm run dev        # 2) sobe API + painel → http://localhost:5173
```

Outros comandos:

```bash
npm run server     # só a API/SQLite (porta 3180)
npm run build      # gera o build em dist/
npm start          # modo produção: serve dist/ + API em http://localhost:3180
npm run db:info    # mostra arquivo, criado em, nº de operações e P&L do banco
npm run preview    # serve o build via Vite (porta 4173) com proxy para a API
```

> As portas são configuráveis: `PORT=3190 npm run server` (o proxy do Vite usa a mesma variável).

## Estrutura

```
├── index.html                  # painel (gerado a partir do modelo HTML)
├── vite.config.mjs             # dev server + proxy /api
├── src/
│   ├── main.js                 # bootstrap e ligação de todos os eventos
│   ├── api.js                  # cliente HTTP da API local
│   ├── state.js                # estado global + carga/gravação no SQLite
│   ├── engine.js               # matemática Masaniello (DP 2 de 5), fases, métricas
│   ├── render.js               # KPIs, cards, roadmap, slots, tabela e gráfico
│   ├── actions.js              # WIN/LOSS, desfazer, reset, escalonamento
│   ├── ui.js                   # toasts, ícones, badge do banco
│   └── format.js               # moeda BRL
├── server/
│   ├── index.js                # Express: API + entrega do build
│   ├── db.js                   # schema, sync transacional, normalização
│   └── db-info.js              # npm run db:info
├── data/masaniello.db          # banco local (criado no 1º uso)
└── dist/                       # build de produção
```

## Banco de dados local

* `settings` — linha única com banca inicial, meta, payout, capital do ciclo, modo de projeção,
  ciclo atual e trava (gravada a cada alteração).
* `operations` — uma linha por operação (id, ciclo, horário, entrada, payout, resultado, P&L, banca resultante).
* Gravação é **transacional**: o painel envia o estado completo e o servidor faz *upsert* + remoção do que
  não existe mais (assim “Desfazer” e “Resetar” também refletem no arquivo `.db`).
* Pragmas: `journal_mode = WAL` (leitura/escrita concorrentes seguras).

### Exportação

* Botão **Backup** no cabeçalho → `GET /api/backup` (JSON completo, arquivo baixável).
* Botão **CSV** no cabeçalho → `GET /api/operations.csv` (com BOM, abre direto no Excel).
* `GET /api/state` (estado completo) e `DELETE /api/history` (zera o histórico).

## Correções em relação ao modelo HTML

O script do HTML original não executava (chaveamento quebrado) e não tinha os listeners de
**WIN/LOSS**. Além disso, a fórmula do Masaniello tinha dois erros:

1. **Denominador invertido** na recorrência da matriz `M[n][k]` — gerava `M[n][k] > M[n-1][k]` e
   stake negativa (o valor caía sempre no piso de **R$ 0,50**).
2. **Razão invertida** no cálculo da entrada: correta é `s = C · (1 − M[n][k] / M[n−1][k])`,
   resultante da igualação `(C − s)·M[n−1][k] = (C + s·payout)·M[n−1][k−1] = M[n][k]·C`.

Com o correto, para ciclo de **R$ 25,00** a **85%** de payout: entrada inicial **R$ 3,30** (13,2% do
capital do ciclo) e meta do ciclo **+R$ 4,10** (fator 1,164), com recálculo a cada evento
(após win ≈ R$ 1,53; após loss ≈ R$ 5,38). Os números exibidos no rodapé do modal de parâmetros e no
roadmap são agora **calculados**, não texto fixo.

## Observações

* Os CDNs (Tailwind, Chart.js, Lucide, fontes) exigem internet; os dados, não.
* Para usar em outra máquina da rede: `npm run dev -- --host` e libere as portas 5173/3180.
* Backup manual: copie o arquivo `data/masaniello.db` (ou use o botão **Backup**).
