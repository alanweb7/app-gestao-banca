/** Mostra informações do banco de dados ativo (npm run db:info). */
const store = require('./db');

(async () => {
    const info = await store.getInfo();
    const settings = await store.getSettings();

    console.log('Banco de dados');
    console.log('  Destino    :', info.target);
    console.log('  Motor      :', info.engine);
    console.log('  Criado em  :', info.createdAt);
    console.log('  Operações  :', info.stats.total, `(${info.stats.wins} W / ${info.stats.losses} L)`);
    console.log('  P&L líquido:', (info.stats.netPnL || 0).toFixed(2));
    console.log('  Parâmetros :', JSON.stringify(settings));
})().catch(err => {
    console.error('Erro:', err.message);
    process.exit(1);
});
