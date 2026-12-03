import pg from 'pg';

export type Db = pg.Pool;

export function createDb(databaseUrl: string): Db {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  pool.on('error', (err) => {
    // Erro em conexão ociosa: registra, mas não derruba o processo.
    console.error('[db] erro em conexão ociosa:', err.message);
  });
  return pool;
}
