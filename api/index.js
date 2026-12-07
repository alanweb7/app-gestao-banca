/**
 * Endpoint único do Vercel: expõe toda a API Express sob /api/*.
 * O vercel.json redireciona /api/:path* para esta função.
 */
module.exports = require('../server/app');
