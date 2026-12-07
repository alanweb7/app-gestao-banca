/**
 * Envia o banco LOCAL (data/masaniello.db) para uma API remota (ex.: Vercel + Turso).
 *
 *   npm run db:push -- https://<seu-projeto>.vercel.app
 *
 * Lê as configurações e o histórico locais (DB_DRIVER=local) e faz um único POST /api/state
 * no destino, garantindo sincronismo atômico (upsert + remoção do que não existe lá).
 */
process.env.DB_DRIVER = 'local';

const store = require('../server/db');

async function main() {
    const target = (process.argv[2] || process.env.CLOUD_URL || '').replace(/\/+$/, '');
    if (!target || !/^https?:\/\//i.test(target)) {
        console.error('Uso: npm run db:push -- https://<seu-projeto>.vercel.app');
        process.exit(1);
    }

    const settings = await store.getSettings();
    const history = await store.listOperations();

    if (history.length === 0) {
        console.log('Nenhuma operação local para enviar.');
    }

    console.log(`Origem : ${settings.initialBank.toFixed(2)} → ${settings.targetBank.toFixed(2)} (${history.length} operações)`);
    console.log(`Destino: ${target}/api/state`);

    const res = await fetch(`${target}/api/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings, history })
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        console.error(`✖ Falha ${res.status}: ${body.error || 'resposta inválida'}`);
        process.exit(1);
    }

    console.log(`✔ Sincronizado: ${JSON.stringify(body.stats)}`);
}

main().catch(err => {
    console.error('✖ Erro:', err.message);
    process.exit(1);
});
