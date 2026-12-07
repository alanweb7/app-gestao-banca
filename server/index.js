/**
 * API local (Express) - serve o SQLite (data/masaniello.db) para o frontend Vite
 * e entrega o build estático em produção (dist/).
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const store = require('./db');

const PORT = Number(process.env.PORT) || 3180;
const DIST_DIR = path.join(__dirname, '..', 'dist');

const app = express();
app.use(express.json({ limit: '4mb' }));

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
    res.json({ ok: true, uptime: process.uptime(), ...store.getInfo() });
});

// Estado completo (configurações + histórico de operações)
app.get('/api/state', (_req, res) => {
    try {
        res.json({
            settings: store.getSettings(),
            history: store.listOperations(),
            meta: store.getInfo()
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Persistência completa (transacional) enviada pelo painel
app.post('/api/state', (req, res) => {
    try {
        const { settings, history } = req.body || {};
        const stats = store.syncState(settings, history);
        res.json({ ok: true, stats });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Zera o histórico (mantém os parâmetros da banca)
app.delete('/api/history', (_req, res) => {
    try {
        res.json({ ok: true, stats: store.clearOperations() });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Backup completo em JSON (arquivo baixável)
app.get('/api/backup', (_req, res) => {
    try {
        const payload = {
            app: 'gestao-banca-masaniello',
            exportedAt: new Date().toISOString(),
            settings: store.getSettings(),
            history: store.listOperations(),
            stats: store.getStats()
        };
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        res.setHeader('Content-Disposition', `attachment; filename="backup-masaniello-${stamp}.json"`);
        res.json(payload);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Exportação CSV do histórico
app.get('/api/operations.csv', (_req, res) => {
    try {
        const rows = store.listOperations();
        const header = ['id', 'ciclo', 'horario', 'entrada', 'payout', 'resultado', 'lucro_prejuizo', 'banca_resultante'];
        const escape = (v) => {
            const s = String(v ?? '');
            return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };

        const csv = [
            header.join(';'),
            ...rows.map(op => [
                op.id, op.cycle, op.time, op.stake.toFixed(2), op.payout, op.result,
                op.pnl.toFixed(2), op.resultingBank.toFixed(2)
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

// ---------------------------------------------------------------------------
// Frontend (build do Vite)
// ---------------------------------------------------------------------------

if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
        res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
} else {
    app.get('/', (_req, res) => {
        res.type('html').send(
            '<h1>API SQLite rodando</h1>' +
            '<p>Execute <code>npm run build</code> para gerar o frontend (dist/) ou use <code>npm run dev</code> para o Vite.</p>'
        );
    });
}

// 404 da API
app.use('/api', (_req, res) => res.status(404).json({ error: 'Rota não encontrada' }));

// Erros de parsing/validação
app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ error: err.message || 'Erro interno' });
});

app.listen(PORT, () => {
    console.log(`✔ API + SQLite local: http://localhost:${PORT}/api`);
    console.log(`  Banco de dados:   ${store.DB_PATH}`);
    console.log(`  Frontend (dist):  ${fs.existsSync(DIST_DIR) ? 'servindo dist/' : 'não gerado (npm run build)'}`);
}).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`✖ A porta ${PORT} já está em uso.`);
        console.error('  Outra instância da API parece estar rodando. Encerre-a ou inicie com outra porta: PORT=3190 npm run server');
    } else {
        console.error('✖ Falha ao iniciar a API:', err.message);
    }
    process.exit(1);
});
