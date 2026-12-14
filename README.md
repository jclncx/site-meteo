# Site météo

Site public de consultation des données de ma station Bresser 5-en-1, comparées aux prévisions AROME.

## Base de données (Neon / PostgreSQL)

- `db/schema.sql` : tables `stations` (stations et points de modèle), `observations` (mesures, UTC),
  `previsions` (runs AROME), et la vue `obs_journalieres` (synthèse par jour local).
- Le schéma accepte plusieurs stations : chaque mesure est rattachée à une station.

## Installation

```bash
npm install
export DATABASE_URL="postgresql://..."   # chaîne de connexion Neon
npm run db:schema
```

## Import des exports Weathercloud

```bash
node scripts/import-weathercloud.mjs --station jc2 exports/*.csv
```

Le script gère l'UTF-16, les virgules décimales, les séparateurs de milliers, l'heure locale
(y compris le changement d'heure) et ignore les lignes vides. Un réimport met à jour les mesures
sans créer de doublons.

Note : la colonne « Pluie (mm) » de Weathercloud est un cumul depuis minuit ; elle est stockée
telle quelle (`pluie_cumul_jour_mm`) et la pluie du jour vaut le maximum de la journée.

## Prévisions AROME

```bash
node scripts/fetch-arome.mjs --station jc2                          # J-3 à J+2
node scripts/fetch-arome.mjs --station jc2 --du 2024-01-01 --au 2026-12-16   # rattrapage
```

Source : [Open-Meteo](https://open-meteo.com/) (modèles Météo-France AROME France et AROME France HD,
au point de la station), API « previous runs » qui garde aussi la prévision émise la veille
(`echeance_j = 1`). Usage gratuit non commercial, sans clé.

Une action GitHub (`.github/workflows/arome-quotidien.yml`) lance la récupération toutes les 3 heures (02:30, 05:30, 08:30... UTC).
Elle a besoin du secret de dépôt `DATABASE_URL` (chaîne de connexion Neon).

Vues de comparaison : `comparaison_horaire` (température heure par heure) et
`comparaison_journaliere` (min/max et pluie par jour, avec les écarts prévu − mesuré).

## Connexion uniquement en HTTPS

Si le port Postgres n'est pas joignable (certains environnements), `NEON_HTTP=1` fait passer
les scripts par le pilote HTTP de Neon.
