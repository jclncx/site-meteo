-- Schéma du site météo (PostgreSQL / Neon)
-- Conçu pour plusieurs stations et plusieurs sources (station perso, AROME, futures stations).

CREATE TABLE IF NOT EXISTS stations (
  id           serial PRIMARY KEY,
  code         text UNIQUE NOT NULL,          -- identifiant court, ex. 'jc2'
  nom          text NOT NULL,
  type         text NOT NULL DEFAULT 'station' -- 'station' (mesures) ou 'modele' (point de grille)
               CHECK (type IN ('station', 'modele')),
  modele       text,                           -- ex. 'Bresser 5-en-1', 'AROME 0.01°'
  source       text,                           -- ex. 'weathercloud', 'meteo-france'
  latitude     double precision,
  longitude    double precision,
  altitude_m   real,
  fuseau       text NOT NULL DEFAULT 'Europe/Paris',
  cree_le      timestamptz NOT NULL DEFAULT now()
);

-- Mesures brutes (pas de 10 min pour la Bresser). Horodatage en UTC.
CREATE TABLE IF NOT EXISTS observations (
  station_id          int NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  ts                  timestamptz NOT NULL,
  temp_c              real,
  temp_ressentie_c    real,
  point_rosee_c       real,
  indice_chaleur_c    real,
  humidite_pct        real,
  temp_int_c          real,
  point_rosee_int_c   real,
  indice_chaleur_int_c real,
  humidite_int_pct    real,
  vent_moyen_kmh      real,
  rafale_kmh          real,
  vent_dir_deg        real,
  pression_hpa        real,
  pluie_cumul_jour_mm real,   -- cumul depuis minuit heure locale (tel que fourni par Weathercloud)
  pluie_intensite_mmh real,
  evapotranspiration_mm real,
  rayonnement_wm2     real,
  indice_uv           real,
  PRIMARY KEY (station_id, ts)
);

-- Prévisions de modèle (AROME) au point d'une station, une ligne par heure prévue et ancienneté.
CREATE TABLE IF NOT EXISTS previsions (
  station_id     int NOT NULL REFERENCES stations(id) ON DELETE CASCADE, -- station comparée
  modele         text NOT NULL,          -- ex. 'meteofrance_arome_france_hd'
  valide_ts      timestamptz NOT NULL,   -- heure prévue (UTC)
  echeance_j     smallint NOT NULL DEFAULT 0, -- 0 = run le plus récent, 1 = prévision émise ~24 h avant...
  run_ts         timestamptz,            -- heure du run si connue
  temp_c         real,
  humidite_pct   real,
  pluie_mm       real,                   -- cumul sur l'heure précédente
  vent_moyen_kmh real,
  rafale_kmh     real,
  vent_dir_deg   real,
  pression_hpa   real,
  PRIMARY KEY (station_id, modele, valide_ts, echeance_j)
);
CREATE INDEX IF NOT EXISTS previsions_valide_idx ON previsions (station_id, valide_ts);

-- Synthèse journalière (jour en heure locale), base des tableaux de bord.
CREATE OR REPLACE VIEW obs_journalieres AS
SELECT
  o.station_id,
  (o.ts AT TIME ZONE s.fuseau)::date        AS jour,
  min(o.temp_c)                             AS temp_min_c,
  max(o.temp_c)                             AS temp_max_c,
  round(avg(o.temp_c)::numeric, 1)          AS temp_moy_c,
  max(o.pluie_cumul_jour_mm)                AS pluie_mm,
  max(o.rafale_kmh)                         AS rafale_max_kmh,
  round(avg(o.vent_moyen_kmh)::numeric, 1)  AS vent_moyen_kmh,
  round(avg(o.humidite_pct)::numeric, 0)    AS humidite_moy_pct,
  round(avg(o.pression_hpa)::numeric, 1)    AS pression_moy_hpa,
  count(*)                                  AS nb_mesures
FROM observations o
JOIN stations s ON s.id = o.station_id
GROUP BY o.station_id, s.fuseau, (o.ts AT TIME ZONE s.fuseau)::date;

-- Comparaison heure par heure : température prévue (instantanée à l'heure pile)
-- contre la moyenne des mesures à ±10 min autour de cette heure.
CREATE OR REPLACE VIEW comparaison_horaire AS
SELECT p.station_id, p.modele, p.echeance_j, p.valide_ts,
       p.temp_c AS temp_prevue_c,
       round(avg(o.temp_c)::numeric, 1) AS temp_mesuree_c,
       round((p.temp_c - avg(o.temp_c))::numeric, 1) AS ecart_temp_c
FROM previsions p
JOIN observations o ON o.station_id = p.station_id
  AND o.ts BETWEEN p.valide_ts - interval '10 minutes' AND p.valide_ts + interval '10 minutes'
GROUP BY p.station_id, p.modele, p.echeance_j, p.valide_ts, p.temp_c;

-- Comparaison par jour local : min/max de température et cumul de pluie, prévus contre mesurés.
-- La pluie prévue d'une heure H couvre ]H-1h, H] : elle est rattachée au jour de H - 1 min.
CREATE OR REPLACE VIEW comparaison_journaliere AS
WITH prev AS (
  SELECT p.station_id, p.modele, p.echeance_j,
         ((p.valide_ts - interval '1 minute') AT TIME ZONE s.fuseau)::date AS jour,
         min(p.temp_c) AS temp_min_prevue_c, max(p.temp_c) AS temp_max_prevue_c,
         round(sum(p.pluie_mm)::numeric, 1) AS pluie_prevue_mm, count(*) AS nb_heures
  FROM previsions p JOIN stations s ON s.id = p.station_id
  GROUP BY 1, 2, 3, 4
)
SELECT prev.*, o.temp_min_c AS temp_min_mesuree_c, o.temp_max_c AS temp_max_mesuree_c,
       round(o.pluie_mm::numeric, 1) AS pluie_mesuree_mm,
       round((prev.temp_max_prevue_c - o.temp_max_c)::numeric, 1) AS ecart_temp_max_c,
       round((prev.temp_min_prevue_c - o.temp_min_c)::numeric, 1) AS ecart_temp_min_c,
       round((prev.pluie_prevue_mm - o.pluie_mm)::numeric, 1) AS ecart_pluie_mm
FROM prev JOIN obs_journalieres o ON o.station_id = prev.station_id AND o.jour = prev.jour
WHERE prev.nb_heures = 24 AND o.nb_mesures >= 130;
