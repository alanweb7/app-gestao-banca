# Gestão de Banca Masaniello — Painel Pro (Vite + SQLite local / Turso na nuvem)

App de gestão de banca (ciclo Masaniello **2 de 5** com trava de 3 perdas) baseado no modelo
`painel_de_gest_o_de_banca_masaniello.html`.

* **Local (localhost):** Vite + API Express + **SQLite em arquivo** (`data/masaniello.db`).
* **Vercel:** mesmo Express publicado como função serverless + **Turso/libSQL** (SQLite na nuvem).

## Stack

| Camada    | Local                          | Vercel                              |
|-----------|--------------------------------|-------------------------------------|
| Frontend  | Vite 5 (Vanilla JS + Tailwind CDN, Chart.js, Lucide) | idem (`dist/` servido pela Vercel) |
| API       | Express em `server/app.js` (porta 3180) | `api/index.js` → mesma app Express |
| Banco     | `better-sqlite3` em `data/masaniello.db` | `@libsql/client` → **Turso/libSQL** |
| Proxy     | Vite repassa `/api` → `:3180`  | rewrite `/api/*` → função única     |

O SQL é **idêntico nos dois ambientes** (o Turso é SQLite); só o driver muda.

## Rodando localmente

```bash
npm install        # 1) dependências (uma única vez)
npm run dev        # 2) API + painel → http://localhost:5173
```

Outros comandos:

```bash
npm run server     # só a API/SQLite (porta 3180)
npm run build      # gera o build em dist/
npm start          # modo produção local: serve dist/ + API em http://localhost:3180
npm test           # testes unitários do motor (node --test, sem dependências)
npm run preview    # serve o build via Vite (porta 4173) com proxy para a API
npm run db:info    # destino, motor, nº de operações e P&L do banco
npm run db:push    # envia o banco local para uma API remota (ex.: Vercel)
```

> Portas configuráveis: `PORT=3190 npm run server` (o proxy do Vite usa a mesma variável).

## Publicando na Vercel (Turso)

1. **Crie o banco no Turso** (plano gratuito):

   ```bash
   # instalação: https://docs.turso.tech/cli/installation (Windows: scoop install tursodatabase)
   turso db create masaniello-banca
   turso db show masaniello-banca --url        # => TURSO_DATABASE_URL
   turso db tokens create masaniello-banca      # => TURSO_AUTH_TOKEN
   ```

2. **Configure as variáveis de ambiente no Vercel** (Project → Settings → Environment Variables):

   | Nome                  | Valor                          |
   |-----------------------|--------------------------------|
   | `TURSO_DATABASE_URL`  | `https://…-db.turso.io`        |
   | `TURSO_AUTH_TOKEN`    | `eyJhbGciOi…` (token acima)    |

3. **Deploy:**

   ```bash
   npx vercel            # preview
   npx vercel --prod      # produção
   ```

   O `vercel.json` já define `buildCommand: npm run build`, `outputDirectory: dist` e o rewrite
   ` /api/:path* → /api/index ` (função única que expõe toda a API Express).

4. **Teste:** `https://<seu-projeto>.vercel.app/api/health` deve retornar `"mode":"serverless"` e
   `"engine":"libSQL/Turso …"`.

5. **Leve os dados locais para a nuvem** (opcional):

   ```bash
   npm run db:push -- https://<seu-projeto>.vercel.app
   ```

   Lê `data/masaniello.db` e faz um único `POST /api/state` no destino (sincronismo atômico).

Sem as env vars, a API responde `500` com instruções claras (o filesystem do serverless é efêmero e
**não** mantém um arquivo `.db`).

### `better-sqlite3` é opcional de propósito

Ele está em `optionalDependencies`: no Vercel (Node novo, sem binário pré-compilado) a compilação
nativa falha e o npm **continua a instalação** — por isso o `npm error gyp ERR! build error` que
quebrava o build não acontece mais. Localmente ele instala normalmente (Node 20/22 têm binário
pré-compilado). Se faltar, a API avisa como resolver.

## Estrutura

```
├── index.html                  # painel (gerado a partir do modelo HTML)
├── vite.config.mjs             # dev server + proxy /api
├── vercel.json                 # build, saída estática e rewrite de /api
├── api/index.js                # Vercel → exporta a app Express (server/app.js)
├── src/
│   ├── main.js                 # bootstrap e ligação de todos os eventos
│   ├── api.js                  # cliente HTTP da API (mesmo origem nos dois ambientes)
│   ├── state.js                # estado global + carga/gravação no banco
│   ├── engine.js               # matemática Masaniello (DP 2 de 5), fases, métricas
│   ├── render.js               # KPIs, cards, roadmap, slots, tabela e gráfico
│   ├── actions.js              # WIN/LOSS, desfazer, reset, escalonamento
│   ├── ui.js                   # toasts, ícones, badge do banco
│   └── format.js               # moeda BRL
├── server/
│   ├── app.js                  # app Express compartilhada (API)
│   ├── index.js                # servidor local (listen + serve dist/)
│   ├── driver.js               # driver único: libSQL/Turso OU better-sqlite3
│   ├── db.js                  # schema, sync transacional, normalização
│   └── db-info.js              # npm run db:info
├── scripts/push-to-cloud.js    # npm run db:push (local → API remota)
├── data/masaniello.db          # banco local (criado no 1º uso)
├── tests/engine.test.mjs      # testes do motor (npm test)
├── AUDITORIA.md                # relatório de auditoria das fórmulas (Entregável 1)
└── dist/                       # build de produção
```

## Motor de risco (resumo)

* **Modo A — Masaniello 2 de 5** (padrão): matriz de estado restante (tentativas, vitórias faltantes,
  saldo do bloco, payout) → entrada = `C · (1 − M[n][k]/M[n−1][k])`; trava de **3 perdas** encerra o ciclo
  preservando a sobra do bloco e exige **“Novo Ciclo Limpo”**.
* **Modo B — Soros Nível 1**: base **2,75%** da banca → após 1º WIN `base·(1+payout)` → 2º WIN fecha e reseta.
* **Modo C — Proporcional**: `banca · 2,85%` (2,75%–3%), sem multiplicar após LOSS.
* **Escalonamento de fases** (255 → 320 → 410 → 500 ⇒ capitais 25/32/40, risco ≤ 10% da banca):
  subida **sugerida** pelo botão, **rebaixamento automático** em caso de drawdown.
* **Stop Loss Diário**: `N` perdas consecutivas no dia (padrão 3, configurável) bloqueiam novas entradas
  até **confirmação explícita**.
* Sem Martingale/2x em nenhum ponto; a recuperação exata `(perda + alvo)/Payout` está disponível em
  `calcularEntradaRecuperacao()`.

Detalhes, divergências e a lista de testes: **[AUDITORIA.md](./AUDITORIA.md)**.

## Banco de dados

* `settings` — linha única: banca inicial, meta, payout, capital do ciclo, modo de projeção,
  ciclo atual, trava e **stop diário** (limite, data e base da contagem).
* `operations` — uma linha por operação: id, ciclo, **timestamp**, horário, **ativo, timeframe, setup,
  modoGestao**, entrada, payout, resultado, P&L, banca resultante e **status do ciclo**
  (colunas novas entram por migração automática em bancos antigos).
* Gravação **transacional**: o painel envia o estado completo e o servidor faz *upsert* + remoção do
  que não existe mais (assim “Desfazer” e “Resetar” refletem no banco, local ou na nuvem).
* Local: `journal_mode = WAL`.

### Exportação

* **Backup** → `GET /api/backup` (JSON completo baixável).
* **CSV** → `GET /api/operations.csv` (com BOM, abre direto no Excel).
* `GET /api/state` (estado completo) · `DELETE /api/history` (zera o histórico).

## Correções em relação ao modelo HTML

O script do HTML original não executava (chaveamento quebrado) e não tinha os listeners de
**WIN/LOSS**. Além disso, a fórmula do Masaniello tinha dois erros:

1. **Denominador invertido** na recorrência `M[n][k]` — gerava stake negativa e o valor caía sempre
   no piso de **R$ 0,50**.
2. **Razão invertida** no cálculo da entrada: a correta é
   `s = C · (1 − M[n][k] / M[n−1][k])`, que vem da igualação
   `(C − s)·M[n−1][k] = (C + s·payout)·M[n−1][k−1] = M[n][k]·C`.

Para ciclo de **R$ 25,00 a 85%** de payout: entrada inicial **R$ 3,30** (13,2% do capital do ciclo),
meta do ciclo **+R$ 4,10** (fator 1,164), recalculada a cada evento (após win ≈ R$ 1,53, após loss
≈ R$ 5,38). Os números do modal de parâmetros e do roadmap são **calculados**, não texto fixo.

## Observações

* Os CDNs (Tailwind, Chart.js, Lucide, fontes) exigem internet; os dados, não.
* Uso na rede local: `npm run dev -- --host` e libere as portas 5173/3180.
* Backup manual: copie `data/masaniello.db` ou use o botão **Backup**.
