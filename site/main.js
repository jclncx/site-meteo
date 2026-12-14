import {
  Chart, LineController, BarController, LineElement, BarElement, PointElement,
  CategoryScale, LinearScale, Tooltip, Legend, Filler,
} from 'chart.js';

Chart.register(LineController, BarController, LineElement, BarElement, PointElement,
  CategoryScale, LinearScale, Tooltip, Legend, Filler);

// ---------- utilitaires ----------
const $ = s => document.querySelector(s);
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const fmt = (v, u = '', f = nf1) => (num(v) === null ? '–' : `${f.format(num(v))}${u}`);
const signe = (v, u) => (num(v) === null ? '–' : `${num(v) > 0 ? '+' : ''}${nf1.format(num(v))}${u}`);
const dateFr = iso => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const isoJour = d => d.toISOString().slice(0, 10);
const ajouterJours = (iso, n) => isoJour(new Date(Date.parse(iso) + n * 86400000));

async function api(chemin) {
  const rep = await fetch(`/api/${chemin}`);
  const data = await rep.json();
  if (!rep.ok) throw new Error(data.erreur || `Erreur ${rep.status}`);
  return data;
}

function etiquette(periode, pas) {
  const d = new Date(periode.length > 10 ? periode : `${periode}T12:00:00`);
  if (pas === 'heure') return d.toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (pas === 'mois') return d.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' });
  if (pas === 'annee') return String(d.getFullYear());
  if (pas === 'semaine') return `sem. du ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' })}`;
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
}

// ---------- graphiques ----------
const graphes = {};
function options({ unite = '', zero = false, maxMin } = {}) {
  const texte = css('--text-secondary');
  const grille = css('--grille');
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'top', align: 'start', labels: { color: texte, boxWidth: 12, boxHeight: 12, usePointStyle: true } },
      tooltip: {
        callbacks: { label: c => ` ${c.dataset.label} : ${c.parsed.y === null ? '–' : nf1.format(c.parsed.y)}${unite}` },
      },
    },
    scales: {
      x: { ticks: { color: texte, maxRotation: 0, autoSkipPadding: 18 }, grid: { display: false } },
      y: {
        beginAtZero: zero, suggestedMax: maxMin,
        ticks: { color: texte, callback: v => `${Number.isInteger(v) ? nf0.format(v) : nf1.format(v)}${unite}` },
        grid: { color: grille }, border: { display: false },
      },
    },
  };
}
function dessiner(id, config) {
  graphes[id]?.destroy();
  graphes[id] = new Chart(document.getElementById(id), config);
}
const ligne = (label, data, couleur, extra = {}) => ({
  type: 'line', label, data, borderColor: couleur, backgroundColor: couleur,
  borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 10, tension: 0.25, spanGaps: false, ...extra,
});
const barres = (label, data, couleur) => ({
  type: 'bar', label, data, backgroundColor: couleur, borderRadius: { topLeft: 4, topRight: 4 },
  borderSkipped: 'bottom', categoryPercentage: 0.9, barPercentage: 0.9,
});

// ---------- onglets ----------
const chargeurs = {};
let ongletCourant = 'mesures';
document.querySelectorAll('.onglets button').forEach(b => b.addEventListener('click', () => {
  ongletCourant = b.dataset.onglet;
  document.querySelectorAll('.onglets button').forEach(x => x.setAttribute('aria-selected', x === b));
  document.querySelectorAll('.onglet').forEach(s => { s.hidden = s.id !== `onglet-${ongletCourant}`; });
  history.replaceState(null, '', ongletCourant === 'mesures' ? location.pathname : `#${ongletCourant}`);
  if (chargeurs[ongletCourant] && !chargeurs[ongletCourant].fait) { chargeurs[ongletCourant].fait = true; chargeurs[ongletCourant](); }
}));

// ---------- onglet Mesures ----------
let resumeDonnees;

function tuile(etiq, valeur, detail = '') {
  return `<div class="tuile"><div class="etiquette">${etiq}</div><div class="valeur">${valeur}</div><div class="detail">${detail}</div></div>`;
}

async function chargerResume() {
  resumeDonnees = await api('resume');
  const r = resumeDonnees;
  $('#periode-donnees').textContent = `mesures du ${dateFr(r.debut)} au ${dateFr(r.fin)}`;
  const d = r.derniere;
  $('#tuiles-resume').innerHTML = [
    tuile('Dernière mesure', fmt(d?.temp_c, ' °C'),
      d ? new Date(d.ts).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : ''),
    tuile('Record de chaleur', fmt(r.record_chaud?.valeur, ' °C'), r.record_chaud ? dateFr(r.record_chaud.jour) : ''),
    tuile('Record de froid', fmt(r.record_froid?.valeur, ' °C'), r.record_froid ? dateFr(r.record_froid.jour) : ''),
    tuile('Plus forte pluie en un jour', fmt(r.record_pluie?.valeur, ' mm'), r.record_pluie ? dateFr(r.record_pluie.jour) : ''),
    tuile('Plus forte rafale', fmt(r.record_rafale?.valeur, ' km/h', nf0), r.record_rafale ? dateFr(r.record_rafale.jour) : ''),
  ].join('');
  $('#au').value = r.fin;
  $('#du').value = ajouterJours(r.fin, -364);
}

function pasAuto(du, au) {
  const jours = (Date.parse(au) - Date.parse(du)) / 86400000;
  if (jours <= 10) return 'heure';
  if (jours <= 400) return 'jour';
  if (jours <= 1100) return 'semaine';
  return 'mois';
}

async function chargerMesures() {
  const du = $('#du').value, au = $('#au').value;
  let pas = $('#pas').value;
  if (pas === 'auto') pas = pasAuto(du, au);
  let lignes;
  try {
    lignes = await api(`serie?du=${du}&au=${au}&pas=${pas}`);
  } catch (e) {
    $('#legende-temp').innerHTML = `<span class="erreur">${e.message}</span>`;
    return;
  }
  const labels = lignes.map(l => etiquette(l.periode, pas));
  const nomPas = { heure: 'par heure', jour: 'par jour', semaine: 'par semaine', mois: 'par mois', annee: 'par année' }[pas];

  const tmax = lignes.map(l => num(l.temp_max)), tmin = lignes.map(l => num(l.temp_min));
  const maxi = Math.max(...tmax.filter(v => v !== null)), mini = Math.min(...tmin.filter(v => v !== null));
  $('#legende-temp').textContent = lignes.length
    ? `Minimales et maximales ${nomPas}. Sur la période : de ${fmt(mini, ' °C')} à ${fmt(maxi, ' °C')}.`
    : 'Aucune mesure sur cette période.';
  dessiner('graphe-temp', {
    type: 'line',
    data: {
      labels,
      datasets: [
        ligne('Maximale', tmax, css('--series-2')),
        ligne('Minimale', tmin, css('--series-1')),
      ],
    },
    options: options({ unite: ' °C' }),
  });

  const pluie = lignes.map(l => num(l.pluie));
  const total = pluie.reduce((s, v) => s + (v || 0), 0);
  $('#legende-pluie').textContent = `Cumul ${nomPas}. Total sur la période : ${fmt(total, ' mm')}.`;
  const o = options({ unite: ' mm', zero: true });
  o.plugins.legend.display = false;
  dessiner('graphe-pluie', { type: 'bar', data: { labels, datasets: [barres('Pluie', pluie, css('--series-1'))] }, options: o });

  $('#tableau-mesures').innerHTML = `<table><thead><tr><th>Période</th><th>Min (°C)</th><th>Max (°C)</th><th>Moy. (°C)</th><th>Pluie (mm)</th><th>Rafale (km/h)</th></tr></thead><tbody>${
    lignes.map(l => `<tr><td>${etiquette(l.periode, pas)}</td><td>${fmt(l.temp_min)}</td><td>${fmt(l.temp_max)}</td><td>${fmt(l.temp_moy)}</td><td>${fmt(l.pluie)}</td><td>${fmt(l.rafale, '', nf0)}</td></tr>`).join('')
  }</tbody></table>`;
}

$('#raccourcis').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  document.querySelectorAll('#raccourcis button').forEach(x => x.classList.toggle('actif', x === b));
  const fin = resumeDonnees.fin;
  $('#au').value = fin;
  $('#du').value = b.dataset.jours === 'tout' ? resumeDonnees.debut : ajouterJours(fin, -(Number(b.dataset.jours) - 1));
  chargerMesures();
});
['#du', '#au', '#pas'].forEach(s => $(s).addEventListener('change', () => {
  if (s !== '#pas') document.querySelectorAll('#raccourcis button').forEach(x => x.classList.remove('actif'));
  chargerMesures();
}));

// ---------- onglet Comparaison ----------
async function chargerComparaison() {
  const params = `modele=${$('#modele').value}&echeance=${$('#echeance').value}&du=${$('#c-du').value}&au=${$('#c-au').value}`;
  const c = await api(`comparaison?${params}`);
  const ecartPluie = c.pluie.mesuree_mm ? (c.pluie.prevue_mm / c.pluie.mesuree_mm - 1) * 100 : null;
  $('#tuiles-comparaison').innerHTML = [
    tuile('Jours comparés', nf0.format(c.nb_jours)),
    tuile('Biais température max', signe(c.temp_max.biais, ' °C'), `erreur moyenne ${fmt(c.temp_max.erreur_moyenne, ' °C')}`),
    tuile('Biais température min', signe(c.temp_min.biais, ' °C'), `erreur moyenne ${fmt(c.temp_min.erreur_moyenne, ' °C')}`),
    tuile('Pluie prévue vs mesurée', ecartPluie === null ? '–' : `${ecartPluie > 0 ? '+' : ''}${nf0.format(ecartPluie)} %`,
      `${nf0.format(c.pluie.prevue_mm)} mm prévus, ${nf0.format(c.pluie.mesuree_mm)} mm mesurés`),
  ].join('');

  const labels = c.lignes.map(l => etiquette(l.jour, 'jour'));
  dessiner('graphe-comp-tmax', {
    type: 'line',
    data: {
      labels,
      datasets: [
        ligne('Mesurée (station)', c.lignes.map(l => num(l.temp_max_mesuree_c)), css('--series-1')),
        ligne('Prévue (AROME)', c.lignes.map(l => num(l.temp_max_prevue_c)), css('--series-2')),
      ],
    },
    options: options({ unite: ' °C' }),
  });

  // Écart moyen par mois
  const parMois = new Map();
  for (const l of c.lignes) {
    const m = l.jour.slice(0, 7);
    const a = parMois.get(m) || { max: [], min: [] };
    if (l.ecart_temp_max_c !== null) a.max.push(Number(l.ecart_temp_max_c));
    if (l.ecart_temp_min_c !== null) a.min.push(Number(l.ecart_temp_min_c));
    parMois.set(m, a);
  }
  const moy = t => (t.length ? t.reduce((x, y) => x + y, 0) / t.length : null);
  const mois = [...parMois.keys()];
  dessiner('graphe-comp-ecart', {
    type: 'bar',
    data: {
      labels: mois.map(m => etiquette(`${m}-01`, 'mois')),
      datasets: [
        { ...barres('Écart sur la max', mois.map(m => moy(parMois.get(m).max)), css('--series-2')), borderRadius: 4, borderSkipped: false },
        { ...barres('Écart sur la min', mois.map(m => moy(parMois.get(m).min)), css('--series-1')), borderRadius: 4, borderSkipped: false },
      ],
    },
    options: options({ unite: ' °C' }),
  });
}
chargeurs.comparaison = async () => {
  $('#c-du').value = '2024-01-01';
  $('#c-au').value = resumeDonnees?.fin || isoJour(new Date());
  await chargerComparaison();
};
['#modele', '#echeance', '#c-du', '#c-au'].forEach(s => $(s).addEventListener('change', chargerComparaison));

// ---------- onglet Prévision ----------
chargeurs.prevision = async () => {
  const p = await api('prevision');
  const labels = p.map(l => etiquette(l.heure, 'heure'));
  const o = options({ unite: ' °C' });
  o.plugins.legend.display = false;
  dessiner('graphe-prev-temp', { type: 'line', data: { labels, datasets: [ligne('Température', p.map(l => num(l.temp_c)), css('--series-2'))] }, options: o });
  const o2 = options({ unite: ' mm', zero: true, maxMin: 2 });
  o2.plugins.legend.display = false;
  dessiner('graphe-prev-pluie', { type: 'bar', data: { labels, datasets: [barres('Pluie', p.map(l => num(l.pluie_mm)), css('--series-1'))] }, options: o2 });
};

// ---------- démarrage ----------
(async () => {
  try {
    await chargerResume();
    await chargerMesures();
    const demande = location.hash.slice(1);
    if (demande) document.querySelector(`.onglets button[data-onglet="${CSS.escape(demande)}"]`)?.click();
  } catch (e) {
    $('#tuiles-resume').innerHTML = `<p class="erreur">Impossible de charger les données : ${e.message}</p>`;
  }
})();
