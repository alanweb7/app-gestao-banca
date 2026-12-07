/** Mostra informações do banco local (npm run db:info). */
const store = require('./db');

const info = store.getInfo();
console.log('Banco SQLite local');
console.log('  Arquivo :', info.file);
console.log('  Criado  :', info.createdAt);
console.log('  Operações:', info.stats.total, `(${info.stats.wins} W / ${info.stats.losses} L)`);
console.log('  P&L líquido:', info.stats.netPnL.toFixed(2));
console.log('  Configurações:', JSON.stringify(store.getSettings()));
