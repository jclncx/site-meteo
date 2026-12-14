// Récupère les prévisions AROME (Météo-France) au point d'une station via Open-Meteo
// et les enregistre dans la table previsions.
//
// Usage :
//   node scripts/fetch-arome.mjs --station jc2                       # du jour J-3 à J+2 (usage quotidien)
//   node scripts/fetch-arome.mjs --station jc2 --du 2024-01-01 --au 2026-12-14   # rattrapage historique
//
// Pour chaque heure, on garde deux prévisions :
//   echeance_j = 0 : run le plus récent disponible pour cette heure
//   echeance_j = 1 : prévision émise environ 24 h avant (la « prévision de la veille »)
// Source : API Open-Meteo « previous runs » (archives depuis janvier 2024), sans clé, usage non commercial.
import { connecter, upsert } from './db.mjs';

const MODELES = ['meteofrance_arome_france_hd', 'meteofrance_arome_france'];
const ECHEANCES = [0, 1];
const VARIABLES = {
  temperature_2m: 'temp_c',
  relative_humidity_2m: 'humidite_pct',
  precipitation: 'pluie_mm',
  wind_speed_10m: 'vent_moyen_kmh',
  wind_gusts_10m: 'rafale_kmh',
  wind_direction_10m: 'vent_dir_deg',
  pressure_msl: 'pression_hpa',
};
const COLS = Object.values(VARIABLES);
const URL_API = 'https://previous-runs-api.open-meteo.com/v1/forecast';

const jour = d => d.toISOString().slice(0, 10);
const ajouter = (d, n) => new Date(d.getTime() + n * 86400000);

export async function telecharger(lat, lon, du, au) {
  const hourly = Object.keys(VARIABLES).flatMap(v => ECHEANCES.map(j => j === 0 ? v : `${v}_previous_day${j}`));
  const params = new URLSearchParams({
    latitude: lat, longitude: lon, start_date: du, end_date: au, timezone: 'UTC',
    hourly: hourly.join(','), models: MODELES.join(','), wind_speed_unit: 'kmh',
  });
  for (let essai = 1; ; essai++) {
    const rep = await fetch(`${URL_API}?${params}`);
    if (rep.ok) return rep.json();
    if (essai >= 3 || rep.status < 500 && rep.status !== 429) {
      throw new Error(`Open-Meteo ${rep.status} : ${(await rep.text()).slice(0, 300)}`);
    }
    await new Promise(r => setTimeout(r, 5000 * essai));
  }
}

export function convertir(donnees, stationId) {
  const h = donnees.hourly;
  const lignes = [];
  for (const modele of MODELES) {
    for (const j of ECHEANCES) {
      h.time.forEach((t, i) => {
        // Pour j >= 1, la prévision « émise j jours avant » n'existe que si ce moment d'émission est passé
        // (avec 3 h de marge pour la publication du run). Le run le plus récent (j = 0) couvre aussi le futur.
        if (j >= 1 && Date.parse(`${t}:00Z`) - j * 86400000 > Date.now() - 3 * 3600000) return;
        const l = { station_id: stationId, modele, valide_ts: `${t}:00Z`, echeance_j: j };
        let rempli = false;
        for (const [v, col] of Object.entries(VARIABLES)) {
          const cle = `${j === 0 ? v : `${v}_previous_day${j}`}_${modele}`;
          const val = h[cle]?.[i] ?? null;
          l[col] = val;
          if (val !== null) rempli = true;
        }
        if (rempli) lignes.push(l);
      });
    }
  }
  return lignes;
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
    .map(a => a.trim().split(/\s+/)).map(([k, v]) => [k, v]));
  if (!args.station) {
    console.error('Usage : node scripts/fetch-arome.mjs --station <code> [--du AAAA-MM-JJ --au AAAA-MM-JJ]');
    process.exit(1);
  }
  const auj = new Date();
  const du = new Date(args.du || jour(ajouter(auj, -3)));
  const au = new Date(args.au || jour(ajouter(auj, 2)));

  const client = await connecter();
  const { rows } = await client.query('SELECT id, latitude, longitude FROM stations WHERE code = $1', [args.station]);
  if (!rows.length || rows[0].latitude == null) throw new Error(`Station ${args.station} inconnue ou sans coordonnées`);
  const { id, latitude, longitude } = rows[0];

  // Par tranches de 31 jours pour garder des réponses de taille raisonnable.
  let total = 0;
  for (let d = du; d <= au; d = ajouter(d, 31)) {
    const fin = ajouter(d, 30) < au ? ajouter(d, 30) : au;
    const lignes = convertir(await telecharger(latitude, longitude, jour(d), jour(fin)), id);
    await upsert(client, 'previsions', ['station_id', 'modele', 'valide_ts', 'echeance_j'], COLS, lignes);
    total += lignes.length;
    console.log(`${jour(d)} → ${jour(fin)} : ${lignes.length} lignes`);
  }
  await client.end();
  console.log(`Terminé : ${total} prévisions horaires enregistrées.`);
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
