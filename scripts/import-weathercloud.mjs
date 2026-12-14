// Importe un ou plusieurs exports CSV Weathercloud dans la table observations.
//
// Usage : DATABASE_URL=... node scripts/import-weathercloud.mjs --station jc2 fichier1.csv [fichier2.csv ...]
//
// Particularités du format gérées ici :
//  - encodage UTF-16 (avec ou sans BOM) ou UTF-8
//  - séparateur « ; », virgule décimale, espace insécable comme séparateur de milliers (« 1 008,5 »)
//  - date « JJ/MM/AAAA HH:MM:SS » en heure locale (fuseau lu dans l'en-tête, ex. Europe/Paris),
//    y compris l'heure en double lors du passage à l'heure d'hiver
//  - lignes sans aucune mesure ignorées
//  - réimport idempotent : une mesure existante est mise à jour, jamais dupliquée
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { connecter, upsert } from './db.mjs';

// Colonnes Weathercloud (en-tête français) -> colonnes SQL
const COLONNES = {
  'Température intérieur (°C)': 'temp_int_c',
  'Température (°C)': 'temp_c',
  'Température ressentie (°C)': 'temp_ressentie_c',
  'Point de rosée intérieur (°C)': 'point_rosee_int_c',
  'Point de rosée (°C)': 'point_rosee_c',
  'Indice de chaleur intérieur (°C)': 'indice_chaleur_int_c',
  'Indice de chaleur (°C)': 'indice_chaleur_c',
  'Humidité intérieur (%)': 'humidite_int_pct',
  'Humidité (%)': 'humidite_pct',
  'Rafale maximale de vent (km/h)': 'rafale_kmh',
  'Vitesse moyenne du vent (km/h)': 'vent_moyen_kmh',
  'Direction moyenne du vent (°)': 'vent_dir_deg',
  'Pression atmosphérique (hPa)': 'pression_hpa',
  'Pluie (mm)': 'pluie_cumul_jour_mm',
  'Évapotranspiration (mm)': 'evapotranspiration_mm',
  'Intensité de pluie (mm/h)': 'pluie_intensite_mmh',
  'Rayonnement solaire (W/m²)': 'rayonnement_wm2',
  'Indice UV': 'indice_uv',
};
const COLS = Object.values(COLONNES);

export function decoder(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf.length > 3 && buf[1] === 0 && buf[3] === 0) return new TextDecoder('utf-16le').decode(buf);
  return new TextDecoder('utf-8').decode(buf).replace(/^﻿/, '');
}

export function nombre(txt) {
  const t = (txt ?? '').replace(/[\s  ]/g, '').replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

// Décalage (minutes) du fuseau à un instant UTC donné.
function decalage(utcMs, fuseau) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: fuseau, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  const local = Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return (local - utcMs) / 60000;
}

// Heure locale -> instants UTC possibles (0 si heure sautée, 2 si heure en double), triés.
export function versUtc(localMs, fuseau) {
  const res = new Set();
  for (const essai of [-14 * 60, 0, 14 * 60]) {
    const off = decalage(localMs + essai * 60000, fuseau);
    const utc = localMs - off * 60000;
    if (decalage(utc, fuseau) === off) res.add(utc);
  }
  return [...res].sort((a, b) => a - b);
}

export function analyser(texte) {
  const lignes = texte.split(/\r?\n/).filter(l => l.trim() !== '');
  const entete = lignes[0].split(';').map(s => s.trim());
  const fuseau = (entete[0].match(/\(([^)]+)\)/) || [])[1] || 'Europe/Paris';
  const index = entete.map(h => COLONNES[h] ?? null);
  const inconnues = entete.slice(1).filter((h, i) => h && !index[i + 1]);

  const resultat = [];
  let vides = 0;
  const vus = new Map(); // heure locale -> occurrences déjà vues (heure en double)
  for (const l of lignes.slice(1)) {
    const champs = l.split(';');
    // Deux formats selon l'époque de l'export : « JJ/MM/AAAA HH:MM:SS » ou « AAAA-MM-JJ HH:MM:SS »
    const d = champs[0].trim();
    let m = d.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) {
      const iso = d.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
      if (iso) m = [iso[0], iso[3], iso[2], iso[1], iso[4], iso[5], iso[6]];
    }
    if (!m) throw new Error(`Date illisible : « ${champs[0]} »`);
    const valeurs = {};
    let rempli = false;
    for (let i = 1; i < champs.length; i++) {
      if (!index[i]) continue;
      const v = nombre(champs[i]);
      valeurs[index[i]] = v;
      if (v !== null) rempli = true;
    }
    if (!rempli) { vides++; continue; }
    const localMs = Date.UTC(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0));
    const candidats = versUtc(localMs, fuseau);
    if (candidats.length === 0) throw new Error(`Heure inexistante dans ${fuseau} : ${champs[0]}`);
    const n = vus.get(localMs) || 0;
    vus.set(localMs, n + 1);
    resultat.push({ ts: new Date(candidats[Math.min(n, candidats.length - 1)]).toISOString(), ...valeurs });
  }
  return { fuseau, lignes: resultat, vides, inconnues };
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--station');
  if (i < 0 || !args[i + 1] || args.length < 3) {
    console.error('Usage : node scripts/import-weathercloud.mjs --station <code> fichier.csv [...]');
    process.exit(1);
  }
  const code = args[i + 1];
  const fichiers = args.filter((_, k) => k !== i && k !== i + 1);
  const client = await connecter(process.env.DATABASE_URL);
  const { rows } = await client.query(
    `INSERT INTO stations (code, nom, modele, source) VALUES ($1, $1, 'Bresser 5-en-1', 'weathercloud')
     ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`, [code]);
  for (const f of fichiers) {
    const { fuseau, lignes, vides, inconnues } = analyser(decoder(await readFile(f)));
    await client.query('BEGIN');
    try {
      await upsert(client, 'observations', ['station_id', 'ts'], COLS, lignes.map(l => ({ station_id: rows[0].id, ...l })));
      await client.query('COMMIT');
    }
    catch (e) { await client.query('ROLLBACK'); throw e; }
    console.log(`${f} : ${lignes.length} mesures importées, ${vides} lignes vides ignorées (${fuseau})` +
      (inconnues.length ? ` ; colonnes non reconnues : ${inconnues.join(', ')}` : ''));
  }
  await client.end();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
