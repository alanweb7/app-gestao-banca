/**
 * Aplicação Express (compartilhada entre o servidor local e o Vercel).
 *
 *  • Local (npm run server): server/index.js sobe este app e serve também o dist/.
 *  • Vercel: api/index.js exporta este app e o vercel.json redireciona /api/* para cá.
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const store = require('./db');

const DIST_DIR = path.join(__dirname, '..', 'dist');
const IS_SERVERLESS = Boolean(process.env.VERCEL);

const app = express();
app.use(express.json({ limit: '4mb' }));

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

app.get('/api/health', async (_req, res) => {
    try {
        res.json({ ok: true, mode: IS_SERVERLESS ? 'serverless' : 'local', uptime: process.uptime(), ...(await store.getInfo()) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Estado completo (configurações + histórico de operações)
app.get('/api/state', async (_req, res) => {
    try {
        res.json({
            settings: await store.getSettings(),
            history: await store.listOperations(),
            meta: await store.getInfo()
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Persistência completa (transacional) enviada pelo painel
app.post('/api/state', async (req, res) => {
    try {
        const { settings, history } = req.body || {};
        const stats = await store.syncState(settings, history);
        res.json({ ok: true, stats });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Zera o histórico (mantém os parâmetros da banca)
app.delete('/api/history', async (_req, res) => {
    try {
        res.json({ ok: true, stats: await store.clearOperations() });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Backup completo em JSON (arquivo baixável)
app.get('/api/backup', async (_req, res) => {
    try {
        const payload = {
            app: 'gestao-banca-masaniello',
            exportedAt: new Date().toISOString(),
            settings: await store.getSettings(),
            history: await store.listOperations(),
            stats: await store.getStats()
        };
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        res.setHeader('Content-Disposition', `attachment; filename="backup-masaniello-${stamp}.json"`);
        res.json(payload);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Exportação CSV do histórico
app.get('/api/operations.csv', async (_req, res) => {
    try {
        const rows = await store.listOperations();
        const header = [
            'id', 'ciclo', 'timestamp', 'horario', 'ativo', 'timeframe', 'setup',
            'modo_gestao', 'entrada', 'payout', 'resultado', 'lucro_prejuizo',
            'banca_resultante', 'status_ciclo'
        ];
        const escape = (v) => {
            const s = String(v ?? '');
            return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };

        const csv = [
            header.join(';'),
            ...rows.map(op => [
                op.id, op.cycle, op.timestamp || '', op.time, op.asset, op.timeframe, op.setup,
                op.mode, op.stake.toFixed(2), op.payout, op.result,
                op.pnl.toFixed(2), op.resultingBank.toFixed(2), op.cycleStatus
            ].map(escape).join(';'))
        ].join('\r\n');

        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="operacoes-masaniello-${stamp}.csv"`);
        res.send('\uFEFF' + csv); // BOM para abrir corretamente no Excel
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 404 da API
app.use('/api', (_req, res) => res.status(404).json({ error: 'Rota não encontrada' }));

// ---------------------------------------------------------------------------
// Frontend (somente no servidor local; na Vercel o build é servido estaticamente)
// ---------------------------------------------------------------------------

if (!IS_SERVERLESS) {
    if (fs.existsSync(DIST_DIR)) {
        app.use(express.static(DIST_DIR));
        app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(DIST_DIR, 'index.html')));
    } else {
        app.get('/', (_req, res) => {
            res.type('html').send(
                '<h1>API SQLite local rodando</h1>' +
                '<p>Execute <code>npm run build</code> para gerar o frontend (dist/) ou use <code>npm run dev</code> para o Vite.</p>'
            );
        });
    }
}

// Erros de parsing/validação
app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ error: err.message || 'Erro interno' });
});

module.exports = app;
