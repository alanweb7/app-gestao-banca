/**
 * Servidor local: sobe a API + entrega do build (dist/) na porta 3180.
 * Uso: `npm run server` ou `npm start`.
 */
const fs = require('fs');
const path = require('path');
const app = require('./app');

const PORT = Number(process.env.PORT) || 3180;
const DIST_DIR = path.join(__dirname, '..', 'dist');

app.listen(PORT, () => {
    console.log(`✔ API local: http://localhost:${PORT}/api`);
    console.log(`  Frontend (dist): ${fs.existsSync(DIST_DIR) ? 'servindo dist/' : 'não gerado (npm run build)'}`);
    if (process.env.TURSO_DATABASE_URL || process.env.LIBSQL_DATABASE_URL) {
        console.log('  Banco: Turso/libSQL (nuvem)');
    } else {
        console.log(`  Banco: SQLite local (${process.env.DB_PATH || 'data/masaniello.db'})`);
    }
}).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`✖ A porta ${PORT} já está em uso.`);
        console.error('  Outra instância da API parece estar rodando. Encerre-a ou use: PORT=3190 npm run server');
    } else {
        console.error('✖ Falha ao iniciar a API:', err.message);
    }
    process.exit(1);
});
