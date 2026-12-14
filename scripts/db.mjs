// Connexion à la base : Postgres classique (TCP), ou pilote HTTP de Neon si NEON_HTTP=1
// (utile quand seul le port 443 est ouvert, ex. fonctions serverless).
// En HTTP, chaque requête est atomique à elle seule ; BEGIN/COMMIT/ROLLBACK sont ignorés,
// ce qui suffit puisque les imports sont idempotents.
import pg from 'pg';

export async function connecter(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('DATABASE_URL manquant');
  if (process.env.NEON_HTTP === '1') {
    const { neon, neonConfig } = await import('@neondatabase/serverless');
    neonConfig.fetchEndpoint = h => `https://${h}/sql`;
    const sql = neon(url);
    return {
      query: async (text, params = []) => {
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { rows: [] };
        return { rows: await sql.query(text, params) };
      },
      end: async () => {},
    };
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

// INSERT ... ON CONFLICT DO UPDATE par lots.
export async function upsert(client, table, cles, colonnes, lignes, lot = 500) {
  const toutes = [...cles, ...colonnes];
  for (let d = 0; d < lignes.length; d += lot) {
    const params = [];
    const tuples = lignes.slice(d, d + lot).map(r =>
      '(' + toutes.map(c => { params.push(r[c] ?? null); return `$${params.length}`; }).join(',') + ')');
    await client.query(
      `INSERT INTO ${table} (${toutes.join(', ')}) VALUES ${tuples.join(',')}
       ON CONFLICT (${cles.join(', ')}) DO UPDATE SET ${colonnes.map(c => `${c} = EXCLUDED.${c}`).join(', ')}`,
      params);
  }
}
