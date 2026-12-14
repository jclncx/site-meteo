// API en lecture seule du site météo (fonction Netlify).
// Toutes les requêtes sont fixes et paramétrées : aucune saisie de l'utilisateur n'entre dans le SQL.
// Variable d'environnement : DATABASE_URL (rôle Neon en lecture seule).
import { neon, neonConfig } from '@neondatabase/serverless';

const STATION = 'jc2';
const MODELES = ['meteofrance_arome_france_hd', 'meteofrance_arome_france'];
const PAS = ['heure', 'jour', 'semaine', 'mois', 'annee'];

let sql;
function db() {
  if (!sql) {
    if (process.env.NEON_FETCH_ENDPOINT === 'host') neonConfig.fetchEndpoint = h => `https://${h}/sql`;
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}

const json = (data, status = 200, cache = 300) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${cache}` },
});

function dateParam(url, nom, defaut) {
  const v = url.searchParams.get(nom);
  if (!v) return defaut;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new ErreurParam(`${nom} invalide (AAAA-MM-JJ)`);
  return v;
}
class ErreurParam extends Error {}

// Résumé : période couverte, dernière mesure, records.
async function resume() {
  const [r] = await db().query(`
    WITH s AS (SELECT id, fuseau FROM stations WHERE code = $1),
    j AS (SELECT o.* FROM obs_journalieres o, s WHERE o.station_id = s.id)
    SELECT
      (SELECT to_char(min(jour), 'YYYY-MM-DD') FROM j) AS debut,
      (SELECT to_char(max(jour), 'YYYY-MM-DD') FROM j) AS fin,
      (SELECT count(*) FROM j) AS nb_jours,
      (SELECT json_build_object('ts', ts, 'temp_c', temp_c, 'humidite_pct', humidite_pct,
              'pression_hpa', pression_hpa, 'vent_moyen_kmh', vent_moyen_kmh, 'pluie_jour_mm', pluie_cumul_jour_mm)
         FROM observations o, s WHERE o.station_id = s.id ORDER BY ts DESC LIMIT 1) AS derniere,
      (SELECT json_build_object('jour', to_char(jour, 'YYYY-MM-DD'), 'valeur', temp_max_c) FROM j WHERE temp_max_c IS NOT NULL ORDER BY temp_max_c DESC LIMIT 1) AS record_chaud,
      (SELECT json_build_object('jour', to_char(jour, 'YYYY-MM-DD'), 'valeur', temp_min_c) FROM j WHERE temp_min_c IS NOT NULL ORDER BY temp_min_c ASC LIMIT 1) AS record_froid,
      (SELECT json_build_object('jour', to_char(jour, 'YYYY-MM-DD'), 'valeur', round(pluie_mm::numeric, 1)) FROM j WHERE pluie_mm IS NOT NULL ORDER BY pluie_mm DESC LIMIT 1) AS record_pluie,
      (SELECT json_build_object('jour', to_char(jour, 'YYYY-MM-DD'), 'valeur', rafale_max_kmh) FROM j WHERE rafale_max_kmh IS NOT NULL ORDER BY rafale_max_kmh DESC LIMIT 1) AS record_rafale,
      (SELECT max(valide_ts) FROM previsions p, s WHERE p.station_id = s.id AND p.echeance_j = 0) AS prevision_jusqua
  `, [STATION]);
  return r;
}

// Série temporelle agrégée par pas (heure, jour, semaine, mois, année), en heure locale.
async function serie(du, au, pas) {
  if (pas === 'heure') {
    const jours = (Date.parse(au) - Date.parse(du)) / 86400000;
    if (jours > 31) throw new ErreurParam('Le pas horaire est limité à 31 jours');
    return db().query(`
      WITH s AS (SELECT id, fuseau FROM stations WHERE code = $1),
      o AS (
        SELECT o.ts AT TIME ZONE s.fuseau AS loc, o.temp_c, o.humidite_pct, o.rafale_kmh,
               greatest(o.pluie_cumul_jour_mm - coalesce(lag(o.pluie_cumul_jour_mm) OVER (
                 PARTITION BY (o.ts AT TIME ZONE s.fuseau)::date ORDER BY o.ts), 0), 0) AS pluie
        FROM observations o, s
        WHERE o.station_id = s.id
          AND o.ts >= ($2::date::timestamp AT TIME ZONE s.fuseau)
          AND o.ts <  (($3::date + 1)::timestamp AT TIME ZONE s.fuseau)
      )
      SELECT to_char(date_trunc('hour', loc), 'YYYY-MM-DD"T"HH24:MI') AS periode,
             min(temp_c) AS temp_min, max(temp_c) AS temp_max, round(avg(temp_c)::numeric, 1) AS temp_moy,
             round(sum(pluie)::numeric, 1) AS pluie, round(avg(humidite_pct)::numeric) AS humidite,
             max(rafale_kmh) AS rafale
      FROM o GROUP BY 1 ORDER BY 1`, [STATION, du, au]);
  }
  const trunc = { jour: 'day', semaine: 'week', mois: 'month', annee: 'year' }[pas];
  return db().query(`
    SELECT to_char(date_trunc($4, j.jour), 'YYYY-MM-DD') AS periode,
           min(temp_min_c) AS temp_min, max(temp_max_c) AS temp_max, round(avg(temp_moy_c), 1) AS temp_moy,
           round(sum(pluie_mm)::numeric, 1) AS pluie, round(avg(humidite_moy_pct)) AS humidite,
           max(rafale_max_kmh) AS rafale, count(*) AS nb_jours
    FROM obs_journalieres j JOIN stations s ON s.id = j.station_id
    WHERE s.code = $1 AND j.jour BETWEEN $2::date AND $3::date
    GROUP BY 1 ORDER BY 1`, [STATION, du, au, trunc]);
}

// Comparaison AROME / station, par jour, avec indicateurs de synthèse.
async function comparaison(du, au, modele, echeance) {
  const lignes = await db().query(`
    SELECT to_char(c.jour, 'YYYY-MM-DD') AS jour,
           c.temp_min_prevue_c, c.temp_min_mesuree_c, c.temp_max_prevue_c, c.temp_max_mesuree_c,
           c.pluie_prevue_mm, c.pluie_mesuree_mm, c.ecart_temp_min_c, c.ecart_temp_max_c, c.ecart_pluie_mm
    FROM comparaison_journaliere c JOIN stations s ON s.id = c.station_id
    WHERE s.code = $1 AND c.modele = $2 AND c.echeance_j = $3 AND c.jour BETWEEN $4::date AND $5::date
    ORDER BY c.jour`, [STATION, modele, echeance, du, au]);
  const moy = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const ind = cle => {
    const v = lignes.map(l => Number(l[cle])).filter(Number.isFinite);
    return { biais: moy(v), erreur_moyenne: moy(v.map(Math.abs)) };
  };
  const somme = cle => lignes.reduce((s, l) => s + (Number(l[cle]) || 0), 0);
  return {
    nb_jours: lignes.length,
    temp_max: ind('ecart_temp_max_c'),
    temp_min: ind('ecart_temp_min_c'),
    pluie: { prevue_mm: somme('pluie_prevue_mm'), mesuree_mm: somme('pluie_mesuree_mm') },
    lignes,
  };
}

// Prévision AROME la plus récente, des 6 dernières heures jusqu'à la fin de l'échéance.
async function prevision(modele) {
  return db().query(`
    SELECT to_char(p.valide_ts AT TIME ZONE s.fuseau, 'YYYY-MM-DD"T"HH24:MI') AS heure,
           p.temp_c, p.pluie_mm, p.vent_moyen_kmh, p.rafale_kmh, p.humidite_pct
    FROM previsions p JOIN stations s ON s.id = p.station_id
    WHERE s.code = $1 AND p.modele = $2 AND p.echeance_j = 0 AND p.valide_ts >= now() - interval '6 hours'
    ORDER BY p.valide_ts`, [STATION, modele]);
}

export default async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/(\.netlify\/functions\/)?api\/?/, '');
  try {
    const auj = new Date().toISOString().slice(0, 10);
    switch (route) {
      case 'resume':
        return json(await resume());
      case 'serie': {
        const pas = url.searchParams.get('pas') || 'jour';
        if (!PAS.includes(pas)) throw new ErreurParam('pas invalide');
        return json(await serie(dateParam(url, 'du', '2000-01-01'), dateParam(url, 'au', auj), pas));
      }
      case 'comparaison': {
        const modele = url.searchParams.get('modele') || MODELES[0];
        const echeance = Number(url.searchParams.get('echeance') ?? 0);
        if (!MODELES.includes(modele) || ![0, 1].includes(echeance)) throw new ErreurParam('modèle ou échéance invalide');
        return json(await comparaison(dateParam(url, 'du', '2024-01-01'), dateParam(url, 'au', auj), modele, echeance));
      }
      case 'prevision': {
        const modele = url.searchParams.get('modele') || MODELES[0];
        if (!MODELES.includes(modele)) throw new ErreurParam('modèle invalide');
        return json(await prevision(modele), 200, 600);
      }
      default:
        return json({ erreur: 'Route inconnue' }, 404);
    }
  } catch (e) {
    if (e instanceof ErreurParam) return json({ erreur: e.message }, 400, 0);
    console.error(e);
    return json({ erreur: 'Erreur interne' }, 500, 0);
  }
};

export const config = { path: '/api/*' };
