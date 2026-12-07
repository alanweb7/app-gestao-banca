/**
 * Driver de dados assíncrono único para a aplicação.
 *
 *  • Nuvem (Vercel): usa @libsql/client apontando para o Turso/libSQL (SQLite na nuvem).
 *  • Local: usa better-sqlite3 gravando em data/masaniello.db.
 *
 * Interface comum:
 *   all(sql, args)        -> Promise<rows[]>
 *   run(sql, args)        -> Promise<{ changes }>
 *   batch([{sql,args}])   -> Promise   (executa atomicamente, em ordem)
 *   exec(sql)             -> Promise   (múltiplas instruções, ex.: DDL)
 *   describe()            -> string   (rótulo para logs/health)
 *   kind                  -> 'libsql' | 'sqlite'
 */
const fs = require('fs');
const path = require('path');

function cloudConfig() {
    const url = process.env.TURSO_DATABASE_URL
        || process.env.LIBSQL_DATABASE_URL
        || process.env.DATABASE_URL;

    // Aceita URL remota do Turso (https://…) ou um arquivo local (file:…) para testes.
    if (!url || !/^(https?|file):/i.test(url)) return null;

    const authToken = process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN || undefined;
    const label = /^(https?):\/\//i.test(url)
        ? String(url).replace(/^(https?:\/\/)([^/]+).*$/i, '$1$2/…')
        : String(url);
    return { url, authToken, label };
}

function rowsToObjects(res) {
    const columns = res.columns || [];
    return (res.rows || []).map(row => {
        const obj = {};
        for (const col of columns) obj[col] = row[col];
        return obj;
    });
}

async function createCloudDriver(cfg) {
    const { createClient } = require('@libsql/client');
    const client = createClient({ url: cfg.url, authToken: cfg.authToken });

    return {
        kind: 'libsql',
        describe: () => `Turso/libSQL (${cfg.label})`,
        async all(sql, args = []) {
            return rowsToObjects(await client.execute({ sql, args }));
        },
        async run(sql, args = []) {
            const res = await client.execute({ sql, args });
            return { changes: res.rowsAffected || 0 };
        },
        async batch(statements) {
            const stmts = statements.map(s => ({ sql: s.sql, args: s.args || [] }));
            if (stmts.length === 0) return;
            // 'write' executa todos dentro de uma única transação
            await client.batch(stmts, 'write');
        },
        async exec(sql) {
            await client.executeMultiple(sql);
        }
    };
}

function createLocalDriver() {
    let Database;
    try {
        Database = require('better-sqlite3');
    } catch (err) {
        throw new Error(
            'Módulo nativo better-sqlite3 indisponível nesta instalação (Node sem binário pré-compilado sem ferramentas de compilação). ' +
            'Soluções: use Node 20 ou 22, reinstale com `npm install`, ou configure TURSO_DATABASE_URL + TURSO_AUTH_TOKEN para usar o banco na nuvem.'
        );
    }

    const DATA_DIR = path.join(__dirname, '..', 'data');
    const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'masaniello.db');
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

    const db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    return {
        kind: 'sqlite',
        describe: () => `SQLite local (${DB_PATH})`,
        path: DB_PATH,
        async all(sql, args = []) {
            return db.prepare(sql).all(...args);
        },
        async run(sql, args = []) {
            const info = db.prepare(sql).run(...args);
            return { changes: info.changes };
        },
        async batch(statements) {
            const tx = db.transaction(list => {
                for (const s of list) db.prepare(s.sql).run(...(s.args || []));
            });
            tx(statements);
        },
        async exec(sql) {
            db.exec(sql);
        },
        close() {
            db.close();
        }
    };
}

let driverPromise = null;

/** Cria (uma única vez) e devolve o driver adequado ao ambiente. */
function getDriver() {
    if (!driverPromise) {
        driverPromise = (async () => {
            if (process.env.DB_DRIVER === 'local') {
                return createLocalDriver(); // override explícito (testes/migração)
            }

            const cfg = cloudConfig();
            if (cfg) return createCloudDriver(cfg);

            if (process.env.VERCEL) {
                throw new Error(
                    'No Vercel é necessário configurar TURSO_DATABASE_URL e TURSO_AUTH_TOKEN ' +
                    '(o sistema de arquivos do serverless é efêmero e não mantém o arquivo .db).'
                );
            }

            return createLocalDriver();
        })();
    }
    return driverPromise;
}

module.exports = { getDriver, cloudConfig };
