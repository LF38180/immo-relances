// Les deux portes à clé des reports Modelo (lot 2 du chantier des reports
// automatiques, 09/12/2026) : lire les lignes à reporter, déposer un retour.
// Elles servent au programme d'échange du Mac de Loïck, sans compte ni écran.
//
// - FERMÉES tant que la variable PONT_MODELO_CLE n'est pas posée chez
//   l'hébergeur : toute demande reçoit 404, comme si elles n'existaient pas.
//   Retirer la clé referme tout ; le téléchargement à la main ne change pas.
// - La clé n'ouvre RIEN d'autre : ni les contacts, ni les écrans, ni les
//   décisions de l'administrateur (renvoyer, classer, valider un archivage).
// - Elles appellent les mêmes fonctions que l'administrateur (acqRoutes.pont,
//   opRoutes.pont) : un fichier sorti par ici est suivi ligne par ligne comme
//   un fichier téléchargé, un retour déposé ici est contrôlé comme un retour
//   chargé à l'écran (même refus d'un fichier déjà chargé).
// - Chaque usage est noté au journal de l'appli, sous le nom « Échange automatique ».
// - Les lignes qui attendent le oui de Loïck (changement de consultant,
//   création de recherche, « à proposer à Loïck » ; règles dans modeloLignes.js)
//   sortent dans le fichier comme les autres, mais leur `id_ligne` est listé
//   dans `attendent_loick` tant qu'il n'a pas donné son accord à l'écran
//   (« À valider », lot 3). Accord « oui » : la ligne n'est plus listée. Accord
//   « sans » : elle est listée dans `sans_partie_sensible` et s'applique sans
//   les colonnes `colonnes_sensibles`.
//   Une ligne de `attendent_loick` : celui qui saisit ne l'applique pas et ne la rend pas
//   dans le retour ; elles restent en attente et repartent au fichier suivant,
//   sans retenir les lignes des autres personnes. (Un archivage ne sort, lui,
//   qu'une fois validé à l'écran : il a déjà son oui.)
//   LIMITE CONNUE, Mission Acquéreurs : si une ligne d'une personne est
//   reportée et qu'une autre de la même personne attend Loïck, ses appels
//   suivants ne sortent qu'une fois cette ligne tranchée (règle du suivi ligne
//   par ligne, modeloLignes.js, « on ne refabrique plus rien »). Rien n'est
//   perdu : ils partent au report qui suit la décision.
const express = require('express');
const crypto = require('crypto');
const MA = require('../utils/acqModelo');
const MO = require('../utils/opModelo');
const L = require('../utils/modeloLignes');
const { journaliser } = require('../utils/journal');

const router = express.Router();
const PONT = { id: null, nom_complet: 'Échange automatique' };

// Une clé utilisable : 24 caractères au moins, tous visibles, sans espace. Une
// clé posée avec un espace ou un retour à la ligne (copier-coller raté) ne
// vaut pas clé : la porte reste fermée.
const cle = () => { const v = process.env.PONT_MODELO_CLE; return v && /^[\x21-\x7e]{24,}$/.test(v) ? v : null; };

// Les essais ratés sont freinés : cinq par adresse, puis un quart d'heure d'attente.
const rates = new Map(), MAX_RATES = 5, ATTENTE = 15 * 60 * 1000;
const freine = (ip) => { const r = rates.get(ip); if (!r) return false; if (Date.now() - r.le > ATTENTE) { rates.delete(ip); return false; } return r.n >= MAX_RATES; };
const noterRate = (ip) => { if (rates.size > 1000) rates.clear(); const r = rates.get(ip); rates.set(ip, { n: r && Date.now() - r.le <= ATTENTE ? r.n + 1 : 1, le: Date.now() }); };

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const attendue = cle();
  if (!attendue) return res.status(404).json({ error: 'Introuvable' });
  // Comparaison en temps constant, sur deux empreintes de même longueur.
  const m = /^Pont (\S+)$/.exec(req.headers.authorization || ''), e = (v) => crypto.createHash('sha256').update(v, 'utf8').digest();
  // La bonne clé passe toujours : le frein ne ralentit que ceux qui la cherchent
  // (derrière l'hébergeur, toutes les demandes peuvent arriver de la même adresse).
  if (m && crypto.timingSafeEqual(e(m[1]), e(attendue))) return next();
  if (freine(req.ip)) return res.status(429).json({ error: 'Trop d’essais. Réessayez dans un quart d’heure.' });
  noterRate(req.ip);
  res.status(401).json({ error: 'Non autorisé' });
});

const MISSIONS = {
  acquereurs: {
    pont: () => require('./acqRoutes').pont,
    code: 'ACQ',
    lignesDe: (suivi) => suivi.lignes,
    enCsv: (lignes) => MA.enCsv(lignes),
    sortir(pont) { const { suivi, jusquA } = pont.sortirReport(PONT.nom_complet);
      return { lignes: suivi.lignes, nom_fichier: `Report_Modelo_Acquereurs_${jusquA.slice(0, 16).replace(' ', '_').replace(':', 'h')}.csv` }; },
  },
  operation: {
    pont: () => require('./opRoutes').pont,
    code: 'OPE',
    lignesDe: (suivi) => suivi.fiches,
    enCsv(fiches) { const cellule = (v) => { const x = String(v ?? ''); return /[;"\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
      return '﻿' + [MO.COLONNES_REPORT.join(';'), ...fiches.map(f => MO.COLONNES_REPORT.map(k => cellule(f[k])).join(';'))].join('\r\n'); },
    sortir(pont) { const suivi = pont.sortirReport(true);
      return { lignes: suivi.fiches, nom_fichier: `modelo-a-reporter-${new Date().toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' })}.csv` }; },
  },
};
const mission = (req, res, next) => { req.mission = Object.hasOwn(MISSIONS, req.params.mission) ? MISSIONS[req.params.mission] : null; if (!req.mission) return res.status(404).json({ error: 'Introuvable' }); next(); };

// Lire les lignes à reporter. `?apercu=1` : le nombre seulement, rien n'est
// écrit et aucun nom ne sort (« rien à reporter = rien de lancé »). Sans lui,
// le fichier sort vraiment : ses lignes sont enregistrées comme sorties.
router.get('/:mission/a-reporter', mission, (req, res) => {
  const m = req.mission, pont = m.pont(), nom = req.params.mission;
  const avant = m.lignesDe(pont.apercu());
  const etat = (l) => L.etatAccord(m.code, l);
  const compte = (ls) => ({ lignes: ls.length, attendent_loick: ls.filter(l => etat(l).attend).length });
  if (req.query.apercu === '1' || !avant.length) {
    journaliser(PONT, 'PONT_MODELO_APERCU', { details: { mission: nom, ...compte(avant) } });
    return res.json({ mission: nom, ...compte(avant), sorti: false });
  }
  const { lignes, nom_fichier } = m.sortir(pont);
  const etats = lignes.map(l => ({ id: l.id_ligne, ...etat(l) }));
  const attendent = etats.filter(e => e.attend).map(e => e.id), sans = etats.filter(e => e.sans).map(e => e.id);
  // « Sans ce changement » : la partie sensible est retirée du fichier lui-même,
  // pour qu'elle ne puisse pas être saisie par mégarde.
  const sansIds = new Set(sans), vides = Object.fromEntries(L.COLONNES_SENSIBLES[m.code].map(k => [k, '']));
  const csv = m.enCsv(lignes.map(l => sansIds.has(l.id_ligne) ? { ...l, ...vides } : l));
  journaliser(PONT, 'PONT_MODELO_LECTURE', { details: { mission: nom, lignes: lignes.length, attendent_loick: attendent.length, sans_partie_sensible: sans.length } });
  res.json({ mission: nom, lignes: lignes.length, sorti: true, nom_fichier, attendent_loick: attendent,
    sans_partie_sensible: sans, colonnes_sensibles: L.COLONNES_SENSIBLES[m.code], csv });
});

// Le lecteur du fichier de retour de l'opération, identique à `lireCsv` de
// l'écran (client/src/pages/operation/ListingPage.jsx) : en-têtes en
// minuscules, valeurs sans espaces autour, lignes vides ignorées. Un essai
// compare les deux textes : toute retouche de l'un doit être faite dans l'autre.
function lireCsvEcran(texte) {
  const lignes = []; let cur = '', champ = [], guillemets = false
  const t = texte.replace(/^\ufeff/, '').replace(/\r\n/g, '\n')
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]
    if (ch === '"') { if (guillemets && t[i + 1] === '"') { cur += '"'; i++ } else guillemets = !guillemets }
    else if (ch === ';' && !guillemets) { champ.push(cur); cur = '' }
    else if (ch === '\n' && !guillemets) { champ.push(cur); lignes.push(champ); champ = []; cur = '' }
    else cur += ch
  }
  if (cur || champ.length) { champ.push(cur); lignes.push(champ) }
  const [entete, ...corps] = lignes.filter(l => l.some(x => x.trim()))
  if (!entete) return []
  const cles = entete.map(h => h.trim().toLowerCase())
  return corps.map(l => Object.fromEntries(cles.map((k, i) => [k, (l[i] || '').trim()])))
}

// Déposer un retour : le fichier de report complété, en texte (`csv`). Mêmes
// contrôles et même réponse que le chargement à l'écran de l'administrateur.
router.post('/:mission/retour', mission, (req, res) => {
  const csv = req.body?.csv, nom = req.params.mission;
  if (typeof csv !== 'string' || !csv.trim()) return res.status(400).json({ error: 'Aucun fichier de retour' });
  res.on('finish', () => journaliser(PONT, 'PONT_MODELO_RETOUR', { details: { mission: nom, reponse: res.statusCode } }));
  // Une ligne qui attend l'accord de Loïck ne peut pas revenir « reportée » par
  // cette porte : le fichier entier est refusé, rien n'est marqué. (À l'écran,
  // le fichier remis par l'administrateur vaut accord : pas de contrôle.)
  const sansAccord = (lignes) => lignes.filter(l => /^report/i.test(String(l.statut || '').trim()) && String(l.id_ligne || '').trim())
    .filter(l => { const r = L.parId(l.id_ligne); let c = {}; try { c = JSON.parse(r?.contenu || '{}') || {}; } catch { /* illisible */ }
      return r && r.mission === req.mission.code && !r.accord && L.aPasser(r) && L.raisonsSensibles(r.mission, c).length; })
    .map(l => String(l.id_ligne).trim());
  const refuser = (ids) => res.status(409).json({ error: `Ce retour marque « reporté » ${ids.length} ligne(s) qui attendent l’accord de Loïck (${ids.join(', ')}). Rien n’a été modifié.`, attendent_loick: ids });
  if (nom === 'acquereurs') { const ids = sansAccord(require('../utils/acqImport').lire(csv).lignes); if (ids.length) return refuser(ids);
    req.moi = { ...PONT, admin: true }; return req.mission.pont().retourReport(req, res); }
  // Opération : l'écran envoie les lignes déjà lues ; ici on lit le fichier
  // exactement comme lui (même lecteur, recopié ci-dessous), pour que le même
  // fichier donne les mêmes lignes et la même empreinte par les deux chemins.
  const lignes = lireCsvEcran(csv);
  if (!lignes.length || !('id_modelo' in lignes[0]) || !('statut' in lignes[0])) return res.status(400).json({ error: 'Colonnes attendues : id_modelo ; statut' });
  { const ids = sansAccord(lignes); if (ids.length) return refuser(ids); }
  req.pont = PONT; req.body = { lignes };
  return req.mission.pont().retourReport(req, res);
});

router.lireCsvEcran = lireCsvEcran;
module.exports = router;
