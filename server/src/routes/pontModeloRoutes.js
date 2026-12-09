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
// - Les lignes qui attendent le oui de Loïck (changement de conseiller,
//   fusion, création de recherche, « à proposer à Loïck ») sortent dans le
//   fichier comme les autres, mais leur `id_ligne` est listé dans
//   `attendent_loick` : celui qui saisit ne les applique pas et ne les rend pas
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

const plein = (v) => String(v ?? '').trim() !== '';
const MISSIONS = {
  acquereurs: {
    pont: () => require('./acqRoutes').pont,
    attendLoick: (l) => plein(l.nego_contact_cible) || plein(l.nego_fiche_cible) || plein(l.fusion_dans) || plein(l.creer_fiche) || plein(l.a_proposer_a_loick),
    lignesDe: (suivi) => suivi.lignes,
    sortir(pont) { const { suivi, jusquA } = pont.sortirReport(PONT.nom_complet);
      return { lignes: suivi.lignes, csv: MA.enCsv(suivi.lignes), nom_fichier: `Report_Modelo_Acquereurs_${jusquA.slice(0, 16).replace(' ', '_').replace(':', 'h')}.csv` }; },
  },
  operation: {
    pont: () => require('./opRoutes').pont,
    attendLoick: (l) => plein(l.a_proposer_a_loick),
    lignesDe: (suivi) => suivi.fiches,
    sortir(pont) { const suivi = pont.sortirReport(true);
      const cellule = (v) => { const x = String(v ?? ''); return /[;"\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
      const csv = '﻿' + [MO.COLONNES_REPORT.join(';'), ...suivi.fiches.map(f => MO.COLONNES_REPORT.map(k => cellule(f[k])).join(';'))].join('\r\n');
      return { lignes: suivi.fiches, csv, nom_fichier: `modelo-a-reporter-${new Date().toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' })}.csv` }; },
  },
};
const mission = (req, res, next) => { req.mission = Object.hasOwn(MISSIONS, req.params.mission) ? MISSIONS[req.params.mission] : null; if (!req.mission) return res.status(404).json({ error: 'Introuvable' }); next(); };

// Lire les lignes à reporter. `?apercu=1` : le nombre seulement, rien n'est
// écrit et aucun nom ne sort (« rien à reporter = rien de lancé »). Sans lui,
// le fichier sort vraiment : ses lignes sont enregistrées comme sorties.
router.get('/:mission/a-reporter', mission, (req, res) => {
  const m = req.mission, pont = m.pont(), nom = req.params.mission;
  const avant = m.lignesDe(pont.apercu());
  const compte = (ls) => ({ lignes: ls.length, attendent_loick: ls.filter(m.attendLoick).length });
  if (req.query.apercu === '1' || !avant.length) {
    journaliser(PONT, 'PONT_MODELO_APERCU', { details: { mission: nom, ...compte(avant) } });
    return res.json({ mission: nom, ...compte(avant), sorti: false });
  }
  const { lignes, csv, nom_fichier } = m.sortir(pont);
  const attendent = lignes.filter(m.attendLoick).map(l => l.id_ligne);
  journaliser(PONT, 'PONT_MODELO_LECTURE', { details: { mission: nom, lignes: lignes.length, attendent_loick: attendent.length } });
  res.json({ mission: nom, lignes: lignes.length, sorti: true, nom_fichier, attendent_loick: attendent, csv });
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
  if (nom === 'acquereurs') { req.moi = { ...PONT, admin: true }; return req.mission.pont().retourReport(req, res); }
  // Opération : l'écran envoie les lignes déjà lues ; ici on lit le fichier
  // exactement comme lui (même lecteur, recopié ci-dessous), pour que le même
  // fichier donne les mêmes lignes et la même empreinte par les deux chemins.
  const lignes = lireCsvEcran(csv);
  if (!lignes.length || !('id_modelo' in lignes[0]) || !('statut' in lignes[0])) return res.status(400).json({ error: 'Colonnes attendues : id_modelo ; statut' });
  req.pont = PONT; req.body = { lignes };
  return req.mission.pont().retourReport(req, res);
});

router.lireCsvEcran = lireCsvEcran;
module.exports = router;
