// Fichier Acquéreurs — espace cloisonné de « Madame Fichier Acquéreurs »
// (cahier des charges du 18/11/2026). Rien ici ne lit ni n'écrit les tables
// des relances de Chrystelle ou du courtage de Marine, sauf en lecture pour
// signaler un appel récent du même numéro.
const express = require('express');
const crypto = require('crypto');
const { db } = require('../database');
const { requireAuth } = require('../auth');
const R = require('../utils/opRegles');
const { dateValide } = require('../utils/paris');
const A = require('../utils/acqRegles');
const I = require('../utils/acqImport');
const M = require('../utils/acqModelo');
const L = require('../utils/modeloLignes');
const { journaliser } = require('../utils/journal');
const { cleTel } = require('../blocs');
const D = require('../utils/acqDoublons');

const router = express.Router();
router.use(requireAuth);

function moi(req) {
  const u = db.prepare('SELECT id, prenom, nom, role, acces_acquereurs FROM users WHERE id = ?').get(req.user.id);
  if (!u) return null;
  return { id: u.id, nom_complet: `${u.prenom} ${u.nom}`.trim(), role: u.role, admin: u.role === 'admin', acces: !!u.acces_acquereurs || u.role === 'admin' };
}
const acces = (req, res, next) => { const m = moi(req); if (!m || !m.acces) return res.status(403).json({ error: 'Accès refusé' }); req.moi = m; next(); };
const admin = (req, res, next) => { const m = moi(req); if (!m || !m.admin) return res.status(403).json({ error: 'Réservé à l’administration' }); req.moi = m; next(); };
const json = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

// Ce que voit la personne : ses contacts. L'admin voit tout.
// Une ligne par personne : ses détails d'appels fusionnés (le dernier gagne).
function personnes(lignes) {
  const m = new Map();
  for (const l of lignes) {
    const d = json(l.details) || {};
    const p = m.get(l.id_contact) || {};
    m.set(l.id_contact, { ...p, ...d, vendre: { ...(p.vendre || {}), ...(d.vendre || {}) }, marine: { ...(p.marine || {}), ...(d.marine || {}) },
      mandat: d.mandat || p.mandat });
  }
  return [...m.values()];
}
const perimetre = (m) => m.admin ? { where: '1=1', params: [] } : { where: 'sans_casse(c.madame_fichier) = sans_casse(?)', params: [m.nom_complet] };

router.get('/mon-acces', (req, res) => {
  const m = moi(req);
  if (!m || !m.acces) return res.json({ acces: false });
  const { where, params } = perimetre(m);
  const n = db.prepare(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where} AND c.exclu IS NULL`).get(...params).n;
  res.json({ acces: true, admin: m.admin, contacts: n });
});

// Les compteurs d'un contact, pour la file et l'écran.
const SQL_COMPTEURS = `
  -- Le plafond mensuel compte les appels et les SMS, pas les mails.
  (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = c.id_contact AND a.canal <> 'MAIL' AND strftime('%Y-%m', a.horodatage) = ?) AS appels_ce_mois,
  (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = c.id_contact) AS appels_total,
  (SELECT MAX(a.horodatage) FROM acq_appels a WHERE a.id_contact = c.id_contact) AS dernier_appel_le,
  (SELECT a.issue FROM acq_appels a WHERE a.id_contact = c.id_contact ORDER BY a.horodatage DESC, a.id DESC LIMIT 1) AS derniere_issue,
  (SELECT a.canal FROM acq_appels a WHERE a.id_contact = c.id_contact ORDER BY a.horodatage DESC, a.id DESC LIMIT 1) AS dernier_canal,
  (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = c.id_contact AND a.issue IN ('PAS_DE_REPONSE','REPONDEUR')
     AND a.horodatage > COALESCE((SELECT MAX(b.horodatage) FROM acq_appels b WHERE b.id_contact = c.id_contact
       AND b.issue NOT IN ('PAS_DE_REPONSE','REPONDEUR')), '')) AS sans_reponse_de_suite,
  (SELECT COUNT(*) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS nb_fiches,
  (SELECT GROUP_CONCAT(DISTINCT f.ancien_conseiller) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS anciens_conseillers`;

// --- La file (cahier, section 3 : l'ordre de la file) ----------------------
router.get('/file', acces, (req, res) => res.json(calculerFile(req.moi)));

function calculerFile(m) {
  const { where, params } = perimetre(m);
  const maintenant = new Date();
  const tous = db.prepare(`SELECT c.*, ${SQL_COMPTEURS} FROM acq_contacts c
    WHERE ${where} AND c.exclu IS NULL`).all(R.moisCourant(), ...params);
  const recents = A.appelsRecentsAilleurs();

  const journal = A.oppositions();
  const ouverts = tous.filter(c => !A.STATUTS_FINAUX.includes(c.statut) && !c.stop_tel && !A.opposee(c, journal));
  const plafonnes = ouverts.filter(c => c.appels_ce_mois >= R.PLAFOND_MENSUEL);
  const possibles = ouverts.filter(c => c.appels_ce_mois < R.PLAFOND_MENSUEL);
  const neuf = (c) => !c.appels_total;
  const ancien = (c) => `${c.derniere_note_date || ''}`;

  // 1. Rappels convenus arrivés à échéance, par heure.
  const rappels = possibles.filter(c => c.statut === 'A_RAPPELER' && R.rappelDu(c.rappel_le, maintenant))
    .sort((a, b) => String(a.rappel_le).localeCompare(String(b.rappel_le)));
  const reste = possibles.filter(c => !rappels.includes(c) && c.statut !== 'A_RAPPELER');
  // 2. Délégués jamais appelés. 3. Acheteurs-vendeurs jamais appelés.
  const delegues = reste.filter(c => neuf(c) && c.source === 'DELEGUE');
  const vendeurs = reste.filter(c => neuf(c) && c.source !== 'DELEGUE' && c.acheteur_vendeur);
  // 4. Les autres jamais appelés, du plus récent au plus ancien : la dernière
  // note d'abord (elle dit quand on a parlé au client), sinon la période de
  // modification de la fiche.
  const periodes = new Map(db.prepare('SELECT id_contact, MAX(modifiee_periode) p FROM acq_fiches GROUP BY id_contact').all().map(x => [x.id_contact, x.p || '']));
  const cleRecence = (c) => [ancien(c), periodes.get(c.id_contact) || ''].sort().pop();
  // Avec eux : les fiches déjà appelées, sans statut, dont le dernier appel
  // n'est pas un sans-réponse — un faux numéro corrigé puis remis dans la
  // file, par exemple. Sans cela, elles n'entraient dans aucun groupe.
  const aReprendre = (c) => !neuf(c) && !['PAS_DE_REPONSE', 'REPONDEUR'].includes(c.derniere_issue);
  const autres = reste.filter(c => (neuf(c) && !delegues.includes(c) && !vendeurs.includes(c)) || aReprendre(c))
    .map(c => ({ c, k: cleRecence(c) })).sort((a, b) => b.k.localeCompare(a.k)).map(x => x.c);
  // 5. Sans-réponse dont le délai est passé (48 h, puis 7 jours), l'autre
  // tranche horaire d'abord.
  const sansRep = reste.filter(c => !neuf(c) && ['PAS_DE_REPONSE', 'REPONDEUR'].includes(c.derniere_issue));
  const retourLe = (c) => { const d = R.depuisSqlite(c.dernier_appel_le); return d ? d.getTime() + R.delaiRelanceMs(c.sans_reponse_de_suite) : null; };
  const relancables = sansRep.filter(c => retourLe(c) <= maintenant.getTime());
  const autreTranche = (c) => !R.memeTranche(R.depuisSqlite(c.dernier_appel_le), maintenant);
  const aRelancer = [...relancables.filter(autreTranche), ...relancables.filter(c => !autreTranche(c))];
  const enAttente = sansRep.filter(c => !relancables.includes(c));
  const prochain = enAttente.map(retourLe).filter(Boolean).sort((a, b) => a - b)[0];

  const file = [...rappels, ...delegues, ...vendeurs, ...autres, ...aRelancer].map(c => ({
    id_contact: c.id_contact, civilite: c.civilite, nom: c.nom, prenom: c.prenom, tel_portable: c.tel_portable,
    commune: c.commune, nb_fiches: c.nb_fiches, appels_ce_mois: c.appels_ce_mois, appels_total: c.appels_total,
    derniere_issue: c.derniere_issue, statut: c.statut, rappel_le: c.rappel_le, source: c.source,
    acheteur_vendeur: c.acheteur_vendeur, derniere_note_date: c.derniere_note_date,
    appel_recent: A.appelRecent(c, recents),
    // Pour la liste « Sans réponse » (26/11/2026) : quand, et par quel moyen.
    dernier_appel_le: c.dernier_appel_le, dernier_canal: c.dernier_canal, sans_reponse_de_suite: c.sans_reponse_de_suite,
    groupe: rappels.includes(c) ? 'RAPPEL' : delegues.includes(c) ? 'DELEGUE' : vendeurs.includes(c) ? 'VENDEUR' : aRelancer.includes(c) ? 'RELANCE' : 'NOUVEAU',
  }));
  return ({
    plage: R.plageAppelOk(maintenant), file,
    groupes: { rappels: rappels.length, delegues: delegues.length, vendeurs: vendeurs.length, nouveaux: autres.length,
      relances: aRelancer.length, en_attente: enAttente.length, plafonnes: plafonnes.length,
      rappels_a_venir: possibles.filter(c => c.statut === 'A_RAPPELER' && !rappels.includes(c)).length },
    prochain_retour: prochain ? new Date(prochain).toISOString() : null,
  });
}

// --- Page d'accueil : où j'en suis, en un coup d'œil ----------------------
router.get('/accueil', acces, (req, res) => {
  const m = req.moi;
  const { where, params } = perimetre(m);
  const f = calculerFile(m);
  const n = (sql) => db.prepare(sql).get(...params).n;
  // Par PERSONNE : ce qu'on sait d'elle après tous ses appels. Depuis que
  // « vendre pour acheter » et le mandat sont repris d'un appel à l'autre,
  // compter les appels aurait compté deux fois la même vendeuse.
  const det = personnes(db.prepare(`SELECT a.id_contact, a.details FROM acq_appels a JOIN acq_contacts c ON c.id_contact = a.id_contact
    WHERE ${where} AND a.details IS NOT NULL AND a.statut_final IS NOT NULL ORDER BY a.horodatage`).all(...params));
  res.json({
    // Le texte d'accueil, écrit par Loïck dans Administration › Scripts.
    texte: db.prepare("SELECT texte FROM acq_scripts WHERE partie = 'accueil'").get()?.texte || '',
    a_appeler: f.file.length, rappels_dus: f.groupes.rappels, en_attente: f.groupes.en_attente, prochain_retour: f.prochain_retour,
    contacts: n(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where} AND c.exclu IS NULL`),
    projets: n(`SELECT COUNT(*) n FROM acq_fiches x JOIN acq_contacts c ON c.id_contact = x.id_contact WHERE ${where} AND c.exclu IS NULL AND COALESCE(x.type_recherche,'') <> 'Location'`),
    // (Une fiche marquée doublon sans avoir été appelée n'est plus « à appeler ».)
    jamais_appeles: n(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where} AND c.exclu IS NULL AND COALESCE(c.statut, '') <> 'DOUBLON' AND NOT EXISTS (SELECT 1 FROM acq_appels a WHERE a.id_contact = c.id_contact)`),
    joints: n(`SELECT COUNT(DISTINCT a.id_contact) n FROM acq_appels a JOIN acq_contacts c ON c.id_contact = a.id_contact WHERE ${where} AND a.issue = 'JOINT'`),
    requalifies: n(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where} AND c.statut = 'REQUALIFIE'`),
    projets_gardes: n(`SELECT COUNT(*) n FROM acq_fiches x JOIN acq_contacts c ON c.id_contact = x.id_contact WHERE ${where} AND x.decision = 'GARDER'`),
    fiches_nettoyees: n(`SELECT COUNT(*) n FROM acq_fiches x JOIN acq_contacts c ON c.id_contact = x.id_contact WHERE ${where} AND x.decision IN ('ARCHIVER','FUSIONNER')`),
    vendeurs: det.filter(d => d.vendre?.doit_vendre === 'OUI').length,
    estimations_proposees: det.filter(d => d.vendre?.estimation_proposee).length,
    estimations_acceptees: det.filter(d => d.vendre?.estimation_acceptee).length,
    courtage_proposes: det.filter(d => d.marine?.proposee).length,
    courtage_accords: det.filter(d => d.marine?.accord).length,
    mandats_proposes: det.filter(d => d.mandat).length,
    mandats_acceptes: det.filter(d => d.mandat?.etat === 'ACCEPTE').length,
    // Les dossiers partis chez Marine, et ce qu'elle en a fait.
    chez_marine: require('../utils/acqCourtage').suivi(db.prepare(`SELECT c.id_contact FROM acq_contacts c WHERE ${where}`).all(...params).map(x => x.id_contact)),
    // Ce qui est déjà dans Modelo : contacts dont tout le travail est reporté,
    // et ceux qui ont du nouveau depuis.
    reportes_modelo: n(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where} AND c.modelo_reporte_le IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM acq_appels a WHERE a.id_contact = c.id_contact AND a.horodatage > c.modelo_reporte_le)`),
    en_attente_modelo: n(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where}
      AND EXISTS (SELECT 1 FROM acq_appels a WHERE a.id_contact = c.id_contact AND a.horodatage > COALESCE(c.modelo_reporte_le, ''))`),
    // Pour l'administrateur : `a_reporter` compte les contacts qui ont une ligne
    // dans le prochain fichier (avant le 08/12/2026 : tous ceux qui avaient du
    // nouveau, alors même qu'une ligne retenue ou arrêtée ne sort pas), et
    // `a_decider` les lignes arrêtées qui attendent sa décision.
    ...(m.admin ? { ...(() => { const sv = M.apercu();
        return { a_reporter: new Set(sv.lignes.map(l => l.id_contact)).size, a_decider: sv.arretees.length }; })(),
      a_valider: M.archivagesEnAttente().length,
      a_transmettre: aTransmettre().filter(x => !x.transmis_le && x.pret).length,
      oppositions_ailleurs: oppositionsAilleurs().length } : {}),
  });
});

// --- Un contact, avec toutes ses fiches ------------------------------------
function chargerContact(req, res) {
  const m = req.moi;
  const { where, params } = perimetre(m);
  const c = db.prepare(`SELECT c.*, ${SQL_COMPTEURS} FROM acq_contacts c WHERE c.id_contact = ? AND ${where}`)
    .get(R.moisCourant(), req.params.id, ...params);
  if (!c) { res.status(404).json({ error: 'Contact introuvable' }); return null; }
  return c;
}

router.get('/contacts/:id', acces, (req, res) => {
  const c = chargerContact(req, res); if (!c) return;
  const fiches = db.prepare('SELECT * FROM acq_fiches WHERE id_contact = ? ORDER BY modifiee_periode DESC, id_fiche DESC').all(c.id_contact)
    .map(f => ({ ...f, donnees: undefined, requalif: json(f.requalif) }));
  const appels = db.prepare('SELECT id, horodatage, canal, issue, statut_final, prochaine_action, date_prochaine_action, notes, madame_fichier, details FROM acq_appels WHERE id_contact = ? ORDER BY horodatage DESC').all(c.id_contact)
    .map(a => ({ ...a, texte: json(a.details)?.texte || null, details: undefined }));
  // Ce que les appels précédents ont appris et qui reste vrai : la situation
  // de logement et le mandat. L'écran repart de là au lieu de repartir à vide.
  const memoire = personnes(db.prepare("SELECT id_contact, details FROM acq_appels WHERE id_contact = ? AND statut_final IS NOT NULL AND details IS NOT NULL ORDER BY horodatage").all(c.id_contact))[0] || {};
  const scripts = Object.fromEntries(db.prepare('SELECT partie, texte FROM acq_scripts').all().map(s => [s.partie, s.texte]));
  const prochainSansRep = c.sans_reponse_de_suite + 1;
  res.json({
    contact: c, fiches, appels, memoire: { vendre: memoire.vendre || {}, mandat: memoire.mandat || null }, scripts,
    blocages: A.blocages(c, c.appels_ce_mois), alertes: A.alertes(),
    appel_recent: A.appelRecent(c, A.appelsRecentsAilleurs()),
    // Transmise à Marine : où elle en est (lecture seule).
    courtage: require('../utils/acqCourtage').retour(c.id_contact),
    // Aussi dans la Mission Estimés : ce que Chrystelle en sait (lecture seule).
    estimes: require('../utils/acqEstimes').pourContact(c),
    // Marquée doublon : de qui, par qui, quand (l'écran le dit et n'enregistre plus rien).
    // (La clé n'existe que pour une fiche marquée doublon : la réponse des autres ne change pas.)
    ...(() => { const x = D.actif(c.id_contact); return x ? { doublon: { motif: D.motif(x), note: x.note, par: x.madame_fichier, le: x.le } } : {}; })(),
    conseil_tentative: prochainSansRep >= 4 ? 'Quatrième tentative : envoyez un SMS ou un mail si pas de réponse.'
      : prochainSansRep === 3 ? 'Troisième tentative : laissez un message sur le répondeur.' : null,
  });
});

// Ce qui bloque l'appel, et ce qui n'est qu'un avertissement (l'heure) :
// l'écran le redemande chaque minute.
router.get('/contacts/:id/blocages', acces, (req, res) => {
  const c = chargerContact(req, res); if (!c) return;
  res.json({ blocages: A.blocages(c, c.appels_ce_mois), alertes: A.alertes() });
});

// --- Une tentative sans réponse (ou faux numéro), SMS, mail ----------------
router.post('/contacts/:id/tentative', acces, (req, res) => {
  const c = chargerContact(req, res); if (!c) return;
  const b = req.body || {};
  const canal = ['APPEL', 'SMS', 'MAIL'].includes(b.canal) ? b.canal : 'APPEL';
  const issue = canal === 'APPEL' ? b.issue : 'PAS_DE_REPONSE';
  if (!['PAS_DE_REPONSE', 'REPONDEUR', 'FAUX_NUMERO'].includes(issue)) return res.status(400).json({ error: 'Issue invalide' });
  if (typeof b.cle === 'string' && b.cle) { const deja = db.prepare('SELECT id FROM acq_appels WHERE cle = ?').get(b.cle); if (deja) return res.json({ id: deja.id, deja: true }); }
  if (c.statut === 'DOUBLON') return res.status(409).json({ error: 'Cette fiche est marquée doublon. À remettre dans la file côté administration avant d’enregistrer un appel.' });
  if (canal === 'MAIL') {
    // Un mail n'est pas un appel : ni plage, ni plafond. Mais pas de mail à
    // qui n'en veut pas, ni à qui a demandé à ne plus être contacté.
    if (c.stop_mail) return res.status(409).json({ error: 'Stop mail : envoi de mail impossible.' });
    if (c.statut === 'NE_PLUS_CONTACTER' || A.opposee(c)) return res.status(409).json({ error: 'Cette personne a demandé à ne plus être contactée.' });
  } else {
    const bl = A.blocages(c, c.appels_ce_mois);
    if (bl.length) return res.status(409).json({ error: bl[0], blocages: bl });
  }
  const notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 4000) : null;
  const cleAppel = typeof b.cle === 'string' ? b.cle.slice(0, 200) : null;
  const r = db.transaction(() => {
    // Le texte du SMS ou du mail, s'il a été noté : il part dans la note Modelo.
    // « SMS dans la foulée » : un répondeur suivi d'un SMS, c'est UNE tentative
    // (un seul appel compté au plafond), avec le texte du SMS gardé.
    const foulee = canal === 'APPEL' && b.sms === true && issue !== 'FAUX_NUMERO';
    const texte = (canal !== 'APPEL' || foulee) && typeof b.texte === 'string' && b.texte.trim() ? b.texte.trim().slice(0, 2000) : null;
    const details = foulee ? { sms: true, ...(texte ? { texte } : {}) } : texte ? { texte } : null;
    const id = db.prepare(`INSERT INTO acq_appels (id_contact, madame_fichier, user_id, canal, issue, notes, details, cle)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id_contact, req.moi.nom_complet, req.moi.id, canal, issue, notes,
      details ? JSON.stringify(details) : null, cleAppel).lastInsertRowid;
    // Le statut ne bouge que s'il n'est pas déjà acquis : un sans-réponse sur
    // un contact requalifié qu'on rappelle ne défait pas sa requalification.
    let statut = c.statut;
    if (!A.STATUTS_FINAUX.includes(c.statut)) {
      // Faux numéro : la fiche sort de la file, à corriger côté admin.
      if (issue === 'FAUX_NUMERO') statut = 'FAUX_NUMERO';
      // Quatrième tentative sans réponse : SANS_REPONSE, elle sort aussi.
      else if (c.sans_reponse_de_suite + 1 >= A.TENTATIVES_MAX) statut = 'SANS_REPONSE';
      // Un rappel convenu resté sans réponse redevient un sans-réponse
      // ordinaire (48 h, puis 7 jours) : sinon il restait en tête de file.
      else if (c.statut === 'A_RAPPELER') statut = null;
    }
    if (statut !== c.statut) db.prepare("UPDATE acq_contacts SET statut = ?, statut_le = datetime('now'), rappel_le = NULL WHERE id_contact = ?").run(statut, c.id_contact);
    return { id, statut };
  })();
  res.status(201).json(r);
});

// --- L'appel abouti : tout ce que l'écran a recueilli ----------------------
router.post('/contacts/:id/cloture', acces, (req, res) => {
  const c = chargerContact(req, res); if (!c) return;
  const b = req.body || {};
  if (typeof b.cle === 'string' && b.cle) { const deja = db.prepare('SELECT id FROM acq_appels WHERE cle = ?').get(b.cle); if (deja) return res.json({ id: deja.id, deja: true }); }
  if (c.statut === 'DOUBLON') return res.status(409).json({ error: 'Cette fiche est marquée doublon. À remettre dans la file côté administration avant d’enregistrer un appel.' });
  const statut = b.statut_final;
  const notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 4000) : null;
  const cleAppel = typeof b.cle === 'string' ? b.cle.slice(0, 200) : null;
  const texteCourt = (v, n = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  if (!A.STATUTS.includes(statut)) return res.status(400).json({ error: 'Choisissez l’issue de l’appel.' });
  // Une opposition, une erreur d'identité ou un décès s'enregistrent toujours :
  // on ne refuse pas de noter que quelqu'un ne veut plus être appelé parce
  // qu'il est 13 h 05.
  const toujours = ['NE_PLUS_CONTACTER', 'ERREUR_IDENTITE', 'DECEDE'].includes(statut);
  const bl = toujours ? [] : A.blocages(c, c.appels_ce_mois, new Date(), { entrant: b.entrant === true });
  if (bl.length) return res.status(409).json({ error: bl[0], blocages: bl });
  if (statut === 'A_RAPPELER' && !b.date_prochaine_action) return res.status(400).json({ error: 'Indiquez quand rappeler.' });
  if (b.date_prochaine_action) {
    const t = String(b.date_prochaine_action);
    const h = /T(\d{2}):(\d{2})$/.exec(t);
    if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(t) || !dateValide(t.slice(0, 10)) || (h && (+h[1] > 23 || +h[2] > 59)))
      return res.status(400).json({ error: 'Date de la prochaine action illisible.' });
  }

  const fiches = db.prepare('SELECT id_fiche FROM acq_fiches WHERE id_contact = ?').all(c.id_contact).map(f => f.id_fiche);
  const dec = b.fiches || {};
  // Un appel qui a eu lieu traite TOUTES les fiches de la personne : on ne
  // laisse pas une recherche sans décision (sauf rappel convenu, opposition,
  // erreur d'identité ou décès, où la conversation n'a pas porté sur le projet).
  const sansProjet = ['A_RAPPELER', 'NE_PLUS_CONTACTER', 'ERREUR_IDENTITE', 'DECEDE'].includes(statut);
  if (!sansProjet) {
    const oublies = fiches.filter(id => !dec[id]?.decision);
    if (oublies.length) return res.status(400).json({ error: `Décision manquante sur ${oublies.length} recherche${oublies.length > 1 ? 's' : ''} (garder, fusionner ou archiver).` });
  }
  // Une décision fournie est vérifiée quelle que soit l'issue.
  for (const id of fiches) {
    const d = dec[id];
    if (!d?.decision) continue;
    if (!['GARDER', 'FUSIONNER', 'ARCHIVER'].includes(d.decision)) return res.status(400).json({ error: 'Décision inconnue sur une recherche.' });
    if (d.decision === 'FUSIONNER' && (!d.fusion_dans || !fiches.includes(String(d.fusion_dans)) || dec[d.fusion_dans]?.decision !== 'GARDER'))
      return res.status(400).json({ error: 'Une fiche fusionnée doit l’être dans une fiche gardée.' });
    if (d.decision === 'ARCHIVER' && !String(d.motif || '').trim()) return res.status(400).json({ error: 'Le motif d’archivage est obligatoire.' });
  }
  // Les nouveaux projets d'achat saisis pendant l'appel (26/11/2026) : ils
  // n'existent pas dans Modelo, ils y seront créés par le report.
  const nouvelles = Array.isArray(b.nouvelles) ? b.nouvelles.filter(n => n && n.projet && typeof n.projet === 'object') : [];
  if (nouvelles.length > 5) return res.status(400).json({ error: 'Cinq nouveaux projets au plus par appel.' });
  if (nouvelles.length && sansProjet) return res.status(400).json({ error: 'Un nouveau projet ne s’ajoute que sur un appel où le projet a été discuté.' });
  if (nouvelles.some(n => !String(n.projet.type_bien || '').trim())) return res.status(400).json({ error: 'Nouveau projet : indiquez le type de bien.' });
  // « Autre » n'existe pas dans Modelo : la recherche ne pourrait pas y être créée.
  if (nouvelles.some(n => /^autre$/i.test(String(n.projet.type_bien).trim()))) return res.status(400).json({ error: 'Nouveau projet : choisissez un type de bien précis, « Autre » n’existe pas dans Modelo.' });
  if (statut === 'REQUALIFIE') {
    const gardees = fiches.filter(id => dec[id]?.decision === 'GARDER');
    if (!gardees.length && !nouvelles.length) return res.status(400).json({ error: 'Requalifié : gardez au moins une recherche.' });
    // Décision de Loïck du 20/11 : « requalifié » = le projet est toujours d'actualité
    // et la fiche a été revue, qu'elle ait été modifiée, complétée ou simplement
    // confirmée telle quelle. Il n'est plus exigé que tout soit renseigné : ce qui
    // manque (budget, secteur, délai, financement) reste un rappel à l'écran.
    if (!gardees.some(id => dec[id].projet?.etat_projet === 'ACTIF') && !nouvelles.some(n => n.projet.etat_projet === 'ACTIF'))
      return res.status(400).json({ error: 'Requalifié : le projet doit être « Actif » sur au moins une recherche gardée.' });
  }

  // Le mandat de recherche (complément au cahier, 18/11) : proposé pendant
  // l'appel à un contact requalifié ou en passe de l'être. Un mandat accepté
  // porte sa date d'acceptation, et la suite est le rendez-vous de signature
  // (la signature elle-même se fait hors du module).
  const ETATS_MANDAT = ['NON_PROPOSE', 'PROPOSE', 'ACCEPTE', 'REFUSE', 'A_REPROPOSER'];
  const m0 = b.mandat || {};
  const mandat = ETATS_MANDAT.includes(m0.etat) && m0.etat !== 'NON_PROPOSE' ? {
    etat: m0.etat,
    type: ['SIMPLE', 'EXCLUSIF'].includes(m0.type) ? m0.type : 'NON_PRECISE',
    date_acceptation: m0.etat === 'ACCEPTE' ? (m0.date_acceptation || null) : null,
    motif_refus: m0.etat === 'REFUSE' ? (String(m0.motif_refus || '').trim().slice(0, 300) || null) : null,
    // La date du rendez-vous de signature, si elle est calée ; sinon « à fixer ».
    rdv_signature: m0.etat === 'ACCEPTE' && b.prochaine_action === 'Rendez-vous de signature' && b.date_prochaine_action ? String(b.date_prochaine_action) : null,
  } : null;
  if (mandat?.etat === 'ACCEPTE') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(mandat.date_acceptation || '')) return res.status(400).json({ error: 'Mandat de recherche accepté : indiquez la date d’acceptation.' });
    // Le rendez-vous de signature peut rester « à fixer » (décision du 18/11) :
    // le client dit oui sans que le créneau soit calé.
  }
  const objet = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  // Une coordonnée « modifiée » sans nouvelle valeur ne dit rien : refusée,
  // sinon le report sortait un « avant » rempli et un « après » vide.
  const coordonnees = objet(b.coordonnees);
  for (const k of ['tel_portable', 'tel_fixe', 'email']) {
    const x = coordonnees[k]; if (!x) continue;
    if (['MODIFIE', 'AJOUTE'].includes(x.etat) && !(typeof x.apres === 'string' && x.apres.trim()))
      return res.status(400).json({ error: `Coordonnées : indiquez la nouvelle valeur (${k === 'email' ? 'e-mail' : k === 'tel_fixe' ? 'fixe' : 'portable'}), ou choisissez « Confirmé ».` });
    if (x.apres != null && typeof x.apres !== 'string') return res.status(400).json({ error: 'Coordonnées illisibles.' });
  }
  if (coordonnees.adresse && ['MODIFIE', 'AJOUTE'].includes(coordonnees.adresse.etat)) {
    const a = objet(coordonnees.adresse.apres);
    if (!texteCourt(a.adresse)) return res.status(400).json({ error: 'Coordonnées : indiquez la nouvelle adresse, ou choisissez « Confirmée ».' });
    coordonnees.adresse = { ...coordonnees.adresse, apres: { adresse: texteCourt(a.adresse), code_postal: texteCourt(a.code_postal, 10), commune: texteCourt(a.commune, 100) } };
  }
  const stopMail = b.stop_mail === true;
  const achat = texteCourt(b.achat);
  const details = { coordonnees, vendre: objet(b.vendre), marine: objet(b.marine), 
    ...(mandat ? { mandat } : {}), ...(b.entrant === true ? { entrant: true } : {}),
    ...(stopMail ? { stop_mail: true } : {}), ...(achat ? { achat } : {}) };
  const creees = [];
  const ecrire = db.transaction(() => {
    const issue = ['NE_PLUS_CONTACTER', 'ERREUR_IDENTITE', 'DECEDE'].includes(statut) ? statut : statut === 'A_RAPPELER' && !b.joint ? 'A_RAPPELER' : 'JOINT';
    const id = db.prepare(`INSERT INTO acq_appels (id_contact, madame_fichier, user_id, canal, issue, statut_final,
        prochaine_action, date_prochaine_action, duree_sec, notes, details, cle)
      VALUES (?, ?, ?, 'APPEL', ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id_contact, req.moi.nom_complet, req.moi.id, issue, statut,
      texteCourt(b.prochaine_action, 100), b.date_prochaine_action || null, null, notes,
      JSON.stringify(details), cleAppel).lastInsertRowid;
    // Les coordonnées modifiées remplacent celles de l'appli (l'ancienne
    // valeur reste dans le détail de l'appel, et part en note dans Modelo).
    const co = details.coordonnees;
    const sets = [], vals = [];
    for (const k of ['tel_portable', 'tel_fixe', 'email']) {
      const x = co[k]; if (!x) continue;
      if (['MODIFIE', 'AJOUTE'].includes(x.etat) && x.apres) { sets.push(`${k} = ?`); vals.push(String(x.apres).trim()); }
      if (x.etat === 'A_SUPPRIMER') { sets.push(`${k} = NULL`); }
    }
    if (co.adresse && ['MODIFIE', 'AJOUTE'].includes(co.adresse.etat) && co.adresse.apres) {
      sets.push('adresse = ?', 'code_postal = ?', 'commune = ?');
      vals.push(co.adresse.apres.adresse || null, co.adresse.apres.code_postal || null, co.adresse.apres.commune || null);
    }
    sets.push("statut = ?", "statut_le = datetime('now')", 'rappel_le = ?');
    vals.push(statut, statut === 'A_RAPPELER' ? b.date_prochaine_action : null);
    // Accord pour être recontacté : acquis d'office dès que la personne a été
    // eue sans demander à ne plus l'être (Loïck, 25/11). Plus de case à cocher.
    if (issue === 'JOINT') sets.push("consentement_rappel = 1", "consentement_le = COALESCE(consentement_le, datetime('now'))");
    if (stopMail) sets.push('stop_mail = 1');
    db.prepare(`UPDATE acq_contacts SET ${sets.join(', ')} WHERE id_contact = ?`).run(...vals, c.id_contact);
    for (const idf of fiches) {
      // Sans décision dans cet envoi, la fiche n'est pas touchée : un appel
      // « joint, à rappeler » ne doit pas effacer ce qui avait été saisi.
      const d = dec[idf]; if (!d?.decision) continue;
      const avant = db.prepare('SELECT decision, fusion_dans, motif_archivage, requalif, archivage_valide FROM acq_fiches WHERE id_fiche = ?').get(idf);
      const fusion = d.decision === 'FUSIONNER' ? String(d.fusion_dans) : null;
      const motif = d.decision === 'ARCHIVER' ? String(d.motif).trim() : null;
      // La validation de l'admin ne retombe que si la décision a changé.
      const inchangee = avant.decision === d.decision && (avant.fusion_dans || null) === fusion && (avant.motif_archivage || null) === motif;
      db.prepare(`UPDATE acq_fiches SET decision = ?, fusion_dans = ?, motif_archivage = ?, requalif = ?,
          decision_le = datetime('now'), decision_par = ?, archivage_valide = ? WHERE id_fiche = ?`)
        .run(d.decision, fusion, motif, d.decision === 'GARDER' && d.projet ? JSON.stringify(d.projet) : avant.requalif,
          req.moi.nom_complet, inchangee ? avant.archivage_valide : null, idf);
    }
    // Les nouveaux projets : une recherche de plus, gardée, marquée « créée
    // dans l'appli ». Son identifiant provisoire ne ressemble à aucun numéro
    // Modelo, un réimport ne peut donc pas l'écraser.
    let rang = db.prepare("SELECT COUNT(*) n FROM acq_fiches WHERE id_contact = ? AND creee_appli = 1").get(c.id_contact).n;
    for (const n of nouvelles) {
      let idf; do { rang++; idf = `N-${c.id_contact}-${rang}`; } while (db.prepare('SELECT 1 FROM acq_fiches WHERE id_fiche = ?').get(idf));
      const pr = n.projet, entier = (v) => Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null;
      db.prepare(`INSERT INTO acq_fiches (id_fiche, id_contact, type_recherche, type_bien, budget_min, budget_max, surface_min, pieces_min, chambres_min,
          communes, decision, requalif, decision_le, decision_par, creee_appli, creee_le, creee_par)
        VALUES (?, ?, 'Achat', ?, ?, ?, ?, ?, ?, ?, 'GARDER', ?, datetime('now'), ?, 1, datetime('now'), ?)`)
        .run(idf, c.id_contact, String(pr.type_bien).trim(), entier(pr.budget_min), entier(pr.budget_max), entier(pr.surface_min), entier(pr.pieces), entier(pr.chambres),
          Array.isArray(pr.secteurs) ? pr.secteurs.join(', ') : (pr.secteurs || null), JSON.stringify(pr), req.moi.nom_complet, req.moi.nom_complet);
      creees.push(idf);
    }
    // « Ne plus contacter » : écrit tout de suite dans le journal commun des
    // oppositions. La personne sort de toutes les files de tous les modules.
    if (statut === 'NE_PLUS_CONTACTER') {
      db.prepare(`INSERT INTO op_journal_opposition (id_modelo, canal, origine, agent, nom, prenom, telephone)
        VALUES (?, 'TELEPHONE', 'FICHIER_ACQUEREURS', ?, ?, ?, ?)`).run(c.id_contact, req.moi.nom_complet, c.nom, c.prenom, c.tel_portable || c.tel_fixe);
      db.prepare('UPDATE acq_contacts SET stop_tel = 1 WHERE id_contact = ?').run(c.id_contact);
      // Dans l'opération anciens clients, la même personne (même identifiant
      // Modelo ou même numéro) reçoit son stop téléphone tout de suite. Les
      // fiches de Chrystelle et de Marine ne sont PAS touchées en silence :
      // elles sont signalées à l'administration (oppositionsAilleurs).
      const tels = [cleTel(c.tel_portable), cleTel(c.tel_fixe)].filter(Boolean);
      const stop = db.prepare('UPDATE op_contacts SET stop_telephone = 1 WHERE id_modelo = ?');
      stop.run(c.id_contact);
      if (tels.length) for (const o of db.prepare('SELECT id_modelo, tel_portable, tel_fixe FROM op_contacts WHERE stop_telephone = 0').all())
        if ([cleTel(o.tel_portable), cleTel(o.tel_fixe)].some(t => t && tels.includes(t))) stop.run(o.id_modelo);
    }
    return id;
  });
  const id = ecrire();
  // Accord pour être rappelé par Marine : la fiche part chez elle aussitôt.
  // Un échec ici ne doit jamais faire perdre l'appel, déjà enregistré.
  let courtage = null;
  if (objet(b.marine).proposee && objet(b.marine).accord) {
    try {
      courtage = require('../utils/acqCourtage').transmettre(c.id_contact, { par: req.moi.nom_complet, note: notes });
      if (courtage.ok && !courtage.deja) {
        journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_TRANSMIS_MARINE', { details: { id_contact: c.id_contact, fiche: courtage.fiche_id, existait: !!courtage.existait } });
        // Marine est prévenue par mail. Sans attendre : l'appel est déjà enregistré.
        require('../utils/alerteMail').prevenirTransmission({ fiche_id: courtage.fiche_id, par: req.moi.nom_complet, projets: courtage.projets, note: courtage.note, existait: !!courtage.existait });
      }
    } catch (e) { console.error('[acquéreurs] transmission à Marine :', e.message); courtage = { ok: false, motif: 'Transmission impossible, l’administration est prévenue par la liste « À transmettre »' }; }
  }
  res.status(201).json({ id, statut, courtage, nouveaux_projets: creees });
});

// --- Doublon : la fiche ouverte est la même personne qu'un autre contact ----
// (09/12/2026.) L'appelante cherche le contact que l'on garde, le choisit et
// valide : aucune validation de l'administration. Ce n'est pas un appel, rien
// n'est écrit dans acq_appels. La recherche porte sur TOUS les contacts de la
// mission (ceux des autres appelantes et ceux sortis de la file compris) : un
// doublon se cache justement là où on ne regarde pas. Voir utils/acqDoublons.js.
// (En POST : le texte cherché est un nom ou un téléphone, il n'a rien à faire
// dans une adresse, que les journaux du serveur gardent.)
router.post('/contacts/:id/doublon/recherche', acces, (req, res) => {
  const c = chargerContact(req, res); if (!c) return;
  const base = D.tous();
  const q = typeof req.body?.q === 'string' ? req.body.q.trim().slice(0, 100) : '';
  res.json({ memes: D.memesCoordonnees(c, base), ...(q ? D.chercher(q, c.id_contact, base) : { resultats: [], trop: false, court: false }), max: D.MAX_RESULTATS });
});
router.post('/contacts/:id/doublon', acces, (req, res) => {
  const c = chargerContact(req, res); if (!c) return;
  const r = D.valider(c, req.body, req.moi);
  if (!r.ok) return res.status(r.statut).json({ error: r.error });
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_DOUBLON', { details: { id_contact: c.id_contact, garde: r.id_contact_garde, numero_saisi: r.numero_saisi, non_retrouve: r.non_retrouve } });
  res.status(201).json(r);
});

// --- Retrouver quelqu'un : un client rappelle, ou on veut rouvrir sa fiche ---
// Tout le portefeuille, appelé ou non, y compris les fiches hors file (avec
// leur motif). Comme « Mes contacts » de l'opération anciens clients.
router.get('/mes-contacts', acces, (req, res) => {
  const { where, params } = perimetre(req.moi);
  const lignes = db.prepare(`SELECT c.id_contact, c.civilite, c.nom, c.prenom, c.tel_portable, c.tel_fixe, c.email, c.commune,
      c.statut, c.exclu, c.stop_tel, c.rappel_le,
      (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = c.id_contact) AS appels,
      (SELECT MAX(a.horodatage) FROM acq_appels a WHERE a.id_contact = c.id_contact) AS dernier_le,
      (SELECT a.issue FROM acq_appels a WHERE a.id_contact = c.id_contact ORDER BY a.horodatage DESC, a.id DESC LIMIT 1) AS derniere_issue,
      (SELECT a.canal FROM acq_appels a WHERE a.id_contact = c.id_contact ORDER BY a.horodatage DESC, a.id DESC LIMIT 1) AS dernier_canal,
      (SELECT COUNT(*) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS nb_fiches
    FROM acq_contacts c WHERE ${where} ORDER BY c.nom, c.prenom`).all(...params);
  res.json(lignes.map(l => ({ ...l, exclu_libelle: l.exclu ? (I.LIBELLES_EXCLUSION[l.exclu] || l.exclu) : null })));
});

// Ce que j'ai fait aujourd'hui (bouton « Effectués »), pour rouvrir une fiche.
router.get('/effectues', acces, (req, res) => {
  const { where, params } = perimetre(req.moi);
  res.json(db.prepare(`SELECT a.id, a.id_contact, a.horodatage, a.canal, a.issue, a.statut_final, a.details,
      c.civilite, c.nom, c.prenom
    FROM acq_appels a JOIN acq_contacts c ON c.id_contact = a.id_contact
    WHERE date(a.horodatage, 'localtime') = date('now', 'localtime') AND ${where}
      AND (sans_casse(a.madame_fichier) = sans_casse(?) OR ?)
    ORDER BY a.horodatage DESC`).all(...params, req.moi.nom_complet, req.moi.admin ? 1 : 0)
    .map(l => ({ ...l, texte: json(l.details)?.texte || null, details: undefined })));
});

// --- Démonstration : trois acquéreurs fictifs, rien d'enregistré ----------
router.get('/demo', admin, (req, res) => {
  const scripts = Object.fromEntries(db.prepare('SELECT partie, texte FROM acq_scripts').all().map(x => [x.partie, x.texte]));
  res.json({ cas: require('../utils/acqDemo').cas(scripts) });
});

// --- Suivi (cahier, section 6) ---------------------------------------------
router.get('/suivi', acces, (req, res) => {
  const { where, params } = perimetre(req.moi);
  const debut = /^\d{4}-\d{2}-\d{2}$/.test(req.query.debut || '') ? req.query.debut : '2000-01-01';
  const q = (sql) => db.prepare(sql).get(debut, ...params).n;
  const base = `FROM acq_appels a JOIN acq_contacts c ON c.id_contact = a.id_contact WHERE date(a.horodatage, 'localtime') >= ? AND ${where}`;
  const lignes = db.prepare(`SELECT a.id_contact, a.details, a.statut_final FROM acq_appels a JOIN acq_contacts c ON c.id_contact = a.id_contact
    WHERE date(a.horodatage, 'localtime') >= ? AND ${where} AND a.statut_final IS NOT NULL ORDER BY a.horodatage`).all(debut, ...params);
  const d = personnes(lignes.filter(x => x.details));
  // Le dernier statut de chaque personne sur la période.
  const dernier = new Map(lignes.map(x => [x.id_contact, x.statut_final]));
  const statuts = [...dernier.values()];
  const issues = Object.fromEntries(db.prepare(`SELECT CASE WHEN a.canal = 'APPEL' THEN a.issue ELSE a.canal END k, COUNT(*) n ${base} GROUP BY k`).all(debut, ...params).map(x => [x.k, x.n]));
  const traites = q(`SELECT COUNT(DISTINCT a.id_contact) n ${base}`);
  const joints = q(`SELECT COUNT(DISTINCT a.id_contact) n ${base} AND a.issue = 'JOINT'`);
  res.json({
    appels: q(`SELECT COUNT(*) n ${base}`),
    traites, joints, taux_joints: traites ? Math.round((joints / traites) * 100) : null,
    issues,
    par_jour: db.prepare(`SELECT date(a.horodatage, 'localtime') j, COUNT(*) appels, COUNT(DISTINCT CASE WHEN a.issue = 'JOINT' THEN a.id_contact END) joints
      ${base} GROUP BY j ORDER BY j DESC LIMIT 14`).all(debut, ...params),
    par_personne: db.prepare(`SELECT a.madame_fichier qui, COUNT(*) appels, COUNT(DISTINCT a.id_contact) traites,
        COUNT(DISTINCT CASE WHEN a.issue = 'JOINT' THEN a.id_contact END) joints,
        COUNT(DISTINCT CASE WHEN a.statut_final = 'REQUALIFIE' THEN a.id_contact END) requalifies
      ${base} GROUP BY a.madame_fichier ORDER BY appels DESC`).all(debut, ...params),
    requalifies: statuts.filter(x => x === 'REQUALIFIE').length,
    archives: statuts.filter(x => ['ABANDONNE', 'DEJA_ACHETE', 'NE_PLUS_CONTACTER'].includes(x)).length,
    vendeurs: d.filter(x => x.vendre?.doit_vendre === 'OUI').length,
    estimations_proposees: d.filter(x => x.vendre?.estimation_proposee).length,
    estimations_acceptees: d.filter(x => x.vendre?.estimation_acceptee).length,
    marine: d.filter(x => x.marine?.proposee).length,
    // Accords : parmi les personnes à qui le rendez-vous a été proposé sur la
    // période. Envoyés : les fiches parties chez Marine sur la période (à leur
    // date d'envoi), même règle que « Chez Marine » sur l'accueil.
    marine_accords: d.filter(x => x.marine?.proposee && x.marine?.accord).length,
    marine_envoyes: db.prepare(`SELECT COUNT(DISTINCT t.id_contact) n FROM acq_transmissions t JOIN acq_contacts c ON c.id_contact = t.id_contact
      WHERE t.type = 'MARINE' AND t.courtage_fiche_id IS NOT NULL AND date(t.le, 'localtime') >= ? AND ${where}`).get(debut, ...params).n,
    mandats_proposes: d.filter(x => x.mandat).length,
    mandats_acceptes: d.filter(x => x.mandat?.etat === 'ACCEPTE').length,
    restants: db.prepare(`SELECT COUNT(*) n FROM acq_contacts c WHERE ${where} AND c.exclu IS NULL AND COALESCE(c.statut, '') <> 'DOUBLON'
      AND NOT EXISTS (SELECT 1 FROM acq_appels a WHERE a.id_contact = c.id_contact)`).get(...params).n,
  });
});

// --- Administration --------------------------------------------------------
router.post('/admin/import', admin, (req, res) => {
  const b = req.body || {};
  if (typeof b.csv !== 'string' || !b.csv.trim()) return res.status(400).json({ error: 'Aucun contenu à importer' });
  const r = I.importer(b.csv, { doublonsCsv: b.doublons_csv || null, madameFichier: b.madame_fichier, simulation: b.ecrire !== true });
  if (!r.ok) return res.status(400).json(r);
  if (b.ecrire === true) {
    journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'IMPORT', { details: { module: 'acquereurs', contacts: r.contacts, fiches: r.fiches } });
    // Les nouvelles personnes déjà présentes dans une autre mission sortent aussitôt.
    const fait = require('../utils/acqSortiesAuto').appliquer();
    if (fait.sortis) journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_SORTIE_HORS_MISSION', { details: { contacts: fait.sortis, origine: 'office', ...fait.par_origine } });
    r.sorties_d_office = fait;
  }
  res.json(r);
});

router.get('/admin/contacts', admin, (req, res) => {
  const lignes = db.prepare(`SELECT c.id_contact, c.civilite, c.nom, c.prenom, c.tel_portable, c.tel_fixe, c.email, c.commune,
      c.suivi_par, c.madame_fichier, c.exclu, c.statut, c.statut_le, c.stop_tel, c.stop_mail, c.modelo_reporte_le,
      (SELECT h.motif FROM acq_hors_mission h WHERE h.id_contact = c.id_contact AND h.leve_le IS NULL) AS sorti_motif,
      ${SQL_COMPTEURS} FROM acq_contacts c ORDER BY c.nom, c.prenom`).all(R.moisCourant());
  // Les fiches marquées doublon : « Doublon de … » ou « Doublon, contact non retrouvé ».
  const doublons = new Map(db.prepare('SELECT * FROM acq_doublons WHERE annule_le IS NULL ORDER BY id').all().map(x => [x.id_contact, x]));
  res.json({ contacts: lignes.map(l => (doublons.has(l.id_contact) ? { ...l, doublon_motif: D.motif(doublons.get(l.id_contact)), doublon_note: doublons.get(l.id_contact).note,
    doublon_par: doublons.get(l.id_contact).madame_fichier } : l)), libelles: I.LIBELLES_EXCLUSION });
});

// Remettre dans la file un contact écarté (un numéro retrouvé, par exemple).
router.post('/admin/contacts/:id/reintegrer', admin, (req, res) => {
  const b = req.body || {};
  const c = db.prepare('SELECT * FROM acq_contacts WHERE id_contact = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  // Une fiche sortie seulement parce qu'elle est marquée doublon n'avait pas de
  // motif d'exclusion : on ne pose pas « exclusion levée » sur elle.
  // Un doublon posé sur une fiche en stop téléphone ou en opposition : seul le
  // doublon se lève, l'exclusion reste (elle ne se lève pas d'ici).
  const seulDoublon = !!D.actif(c.id_contact) && (c.exclu == null || ['STOP_TEL', 'OPPOSITION'].includes(c.exclu));
  const sets = seulDoublon ? [] : ['exclu = NULL', 'exclu_leve = 1'], vals = [];
  const tel = typeof b.tel_portable === 'string' ? b.tel_portable.trim() : '';
  if (tel && !cleTel(tel)) return res.status(400).json({ error: 'Numéro illisible.' });
  if (tel) { sets.push('tel_portable = ?'); vals.push(tel); }
  if (c.statut === 'FAUX_NUMERO' && tel) sets.push('statut = NULL');
  let leve, doublon;
  db.transaction(() => {
    if (sets.length) db.prepare(`UPDATE acq_contacts SET ${sets.join(', ')} WHERE id_contact = ?`).run(...vals, c.id_contact);
    // Une sortie hors mission est levée, pas effacée : sinon le prochain import la reposerait.
    leve = db.prepare(`UPDATE acq_hors_mission SET leve_le = datetime('now'), leve_par = ?
      WHERE id_contact = ? AND leve_le IS NULL`).run(req.moi.nom_complet, c.id_contact);
    // Un doublon est levé de la même façon : le signalement reste, daté, et la
    // fiche retrouve le statut qu'elle avait avant.
    doublon = D.annuler(c, req.moi.nom_complet);
  })();
  if (leve.changes) journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_SORTIE_LEVEE', { details: { id_contact: c.id_contact } });
  if (doublon) journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_DOUBLON_LEVE', { details: { id_contact: c.id_contact, deja_parti: doublon.deja_parti } });
  // `dans_la_file` et `reste` : où est vraiment la fiche après la levée du doublon.
  res.json({ ok: true, ...(doublon ? { doublon_leve: true, doublon_deja_parti: doublon.deja_parti, dans_la_file: doublon.dans_la_file, reste: doublon.reste } : {}) });
});

// Ce que donnera la localisation d'une recherche dans Modelo : communes par
// leur nom, ou zones tracées. L'écran d'appel s'en sert pour prévenir l'agent
// avant d'enregistrer (plus de 3 zones, commune sans contour).
router.post('/zones/apercu', acces, (req, res) => {
  const l = require('../utils/acqZones').localisation({ secteurs: req.body?.secteurs, quartiers: req.body?.quartiers });
  res.json({ mode: l.mode, repli: l.repli, nb_zones: l.mode === 'ZONES' ? l.zones.length : (l.nb_zones || 0),
    zones: l.zones.map(z => ({ nom: z.nom, points: z.points.length })), inconnues: l.inconnues, englobes: l.englobes, texte: l.texte });
});

// Sorties d'office : les personnes aussi présentes dans la Mission Estimés ou
// dans l'opération anciens clients. Ce qui est sûr sort tout seul (à chaque
// import, au démarrage, puis régulièrement) ; le reste est proposé ici.
router.get('/admin/sorties-auto', admin, (req, res) => {
  const SA = require('../utils/acqSortiesAuto');
  const fait = SA.appliquer();
  if (fait.sortis) journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_SORTIE_HORS_MISSION', { details: { contacts: fait.sortis, origine: 'office', ...fait.par_origine } });
  const sorties = db.prepare(`SELECT h.id_contact, h.nom, h.prenom, h.motif, h.origine, h.le,
      (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = h.id_contact) AS appels_acq
    FROM acq_hors_mission h WHERE h.leve_le IS NULL AND h.origine IS NOT NULL ORDER BY h.nom, h.prenom`).all();
  res.json({ etat: SA.etat(), a_verifier: SA.candidats().filter(p => !p.sur), sorties, vient_de_sortir: fait.sortis });
});
router.post('/admin/sorties-auto/sortir', admin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (!ids.length) return res.status(400).json({ error: 'Aucune personne cochée' });
  const r = require('../utils/acqSortiesAuto').sortirChoisies(ids, { par: req.moi.nom_complet });
  if (!r.ok) return res.status(400).json(r);
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_SORTIE_HORS_MISSION', { details: { contacts: r.sortis.length, origine: 'à vérifier' } });
  res.json(r);
});

// Sortir des personnes de la mission, à partir d'un fichier (id_contact ; nom ;
// prenom ; motif). On vérifie d'abord, on enregistre ensuite.
router.post('/admin/sortir', admin, (req, res) => {
  const b = req.body || {};
  if (typeof b.csv !== 'string' || !b.csv.trim()) return res.status(400).json({ error: 'Aucun contenu à lire' });
  const r = require('../utils/acqSortie').sortir(b.csv, { simulation: b.ecrire !== true, par: req.moi.nom_complet, fichier: String(b.fichier || '').slice(0, 200) });
  if (!r.ok) return res.status(400).json(r);
  if (!r.simulation) journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_SORTIE_HORS_MISSION', { details: { contacts: r.sortis.length, inconnus: r.inconnus.length } });
  res.json(r);
});

// Le Listing : chaque contact avec ce qu'on en sait, pour filtrer et exporter
// (comme le Listing de l'opération anciens clients).
router.get('/admin/listing', admin, (req, res) => {
  const lignes = db.prepare(`SELECT c.*, ${SQL_COMPTEURS},
      (SELECT a.details FROM acq_appels a WHERE a.id_contact = c.id_contact AND a.statut_final IS NOT NULL ORDER BY a.horodatage DESC LIMIT 1) AS details_fin,
      (SELECT COUNT(*) FROM acq_fiches f WHERE f.id_contact = c.id_contact AND f.decision = 'GARDER') AS fiches_gardees,
      (SELECT COUNT(*) FROM acq_fiches f WHERE f.id_contact = c.id_contact AND f.decision IN ('ARCHIVER','FUSIONNER')) AS fiches_archivees,
      (SELECT MAX(f.budget_max) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS budget_max,
      (SELECT GROUP_CONCAT(DISTINCT f.type_bien) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS types_bien,
      EXISTS (SELECT 1 FROM acq_appels a WHERE a.id_contact = c.id_contact AND a.horodatage > COALESCE(c.modelo_reporte_le, '')) AS a_reporter
    FROM acq_contacts c ORDER BY c.nom, c.prenom`).all(R.moisCourant());
  // Le courtage se lit sur tous les appels de la personne : l'écran d'appel
  // repart de zéro à chaque fois, un accord donné plus tôt reste un accord.
  const courtage = new Map();
  for (const a of db.prepare('SELECT id_contact, details FROM acq_appels WHERE details IS NOT NULL AND statut_final IS NOT NULL ORDER BY horodatage').all())
    courtage.set(a.id_contact, { ...courtage.get(a.id_contact), ...(json(a.details)?.marine || {}) });
  const envoyes = new Set(db.prepare("SELECT id_contact FROM acq_transmissions WHERE type = 'MARINE' AND courtage_fiche_id IS NOT NULL").all().map(x => x.id_contact));
  res.json({ libelles: I.LIBELLES_EXCLUSION, contacts: lignes.map(l => {
    const d = json(l.details_fin) || {}, marine = courtage.get(l.id_contact) || {};
    return { id_contact: l.id_contact, civilite: l.civilite, nom: l.nom, prenom: l.prenom, tel_portable: l.tel_portable,
      tel_fixe: l.tel_fixe, email: l.email, commune: l.commune, madame_fichier: l.madame_fichier, source: l.source,
      statut: l.statut, statut_le: l.statut_le, rappel_le: l.rappel_le, exclu: l.exclu, stop_tel: l.stop_tel, stop_mail: l.stop_mail,
      anciens_conseillers: l.anciens_conseillers, nb_fiches: l.nb_fiches, fiches_gardees: l.fiches_gardees, fiches_archivees: l.fiches_archivees,
      budget_max: l.budget_max, types_bien: l.types_bien,
      appels: l.appels_total, appels_ce_mois: l.appels_ce_mois, dernier_appel_le: l.dernier_appel_le, derniere_issue: l.derniere_issue,
      vendeur: d.vendre?.doit_vendre === 'OUI' ? 1 : 0, estimation_proposee: d.vendre?.estimation_proposee ? 1 : 0,
      estimation_acceptee: d.vendre?.estimation_acceptee ? 1 : 0, date_rdv_estimation: d.vendre?.date_rdv_estimation || null,
      marine_proposee: marine.proposee ? 1 : 0, marine_accord: marine.proposee && marine.accord ? 1 : 0,
      marine_envoyee: envoyes.has(l.id_contact) ? 1 : 0,
      mandat: d.mandat?.etat || null, mandat_type: d.mandat?.type || null,
      consentement_rappel: l.consentement_rappel, modelo_reporte_le: l.modelo_reporte_le, a_reporter: l.a_reporter ? 1 : 0 };
  }) });
});

router.get('/admin/a-valider', admin, (req, res) => res.json({ fiches: M.archivagesEnAttente() }));
router.post('/admin/valider', admin, (req, res) => {
  const items = (Array.isArray(req.body?.fiches) ? req.body.fiches : []).filter(f => f && f.id_fiche != null);
  const st = db.prepare(`UPDATE acq_fiches SET archivage_valide = ?, archivage_valide_par = ?, archivage_valide_le = datetime('now') WHERE id_fiche = ?`);
  db.transaction(() => { for (const f of items) st.run(f.accepte ? 1 : 0, req.moi.nom_complet, String(f.id_fiche)); })();
  res.json({ ok: true, n: items.length });
});

// Les nouveaux projets saisis à l'appel, qui attendent leur création dans Modelo.
router.get('/admin/creations', admin, (req, res) => res.json({ envoi_ouvert: M.ENVOI_CREATIONS, creations: M.creationsEnAttente() }));

// Depuis le 08/12/2026, un archivage à valider ne bloque plus tout le report
// (c'était une réponse 409) : les lignes des contacts concernés sont retenues
// et comptées dans `retenues`, le reste sort. Chaque ligne porte son `id_ligne`
// dès qu'elle est sortie dans un fichier ; l'aperçu (sans format=csv) n'écrit
// rien, une ligne jamais sortie y a un `id_ligne` vide.
// Le fichier sort vraiment : ses lignes sont enregistrées comme sorties. Sert au
// téléchargement de l'administrateur et à la porte à clé (pontModeloRoutes.js).
function sortirReport(par) {
  let suivi, contacts, jusquA;
  db.transaction(() => {
    // Le fichier est toujours fabriqué à l'instant, jamais depuis l'aperçu gardé en mémoire.
    jusquA = db.prepare("SELECT datetime('now') d").get().d;
    suivi = M.lignesSuivies(jusquA, { enregistrer: true });
    contacts = new Set(suivi.lignes.map(l => l.id_contact)).size;
    // Chaque fichier téléchargé laisse une trace : deux fichiers du même jour
    // envoyés à Exploration Modelo, ce sont des notes en double dans Modelo.
    db.prepare('INSERT INTO acq_telechargements (par, jusqu_a, contacts, lignes) VALUES (?, ?, ?, ?)').run(par, jusquA, contacts, suivi.lignes.length);
    // Aucun appel ne doit pouvoir s'écrire dans la seconde du fichier après lui.
    L.attendreApres(jusquA);
  })();
  return { suivi, contacts, jusquA };
}
router.get('/admin/report', admin, (req, res) => {
  const csv = req.query.format === 'csv';
  let suivi, contacts, jusquA;
  if (csv) ({ suivi, contacts, jusquA } = sortirReport(req.moi.nom_complet));
  else { suivi = M.apercu(); jusquA = suivi.jusqu_a; contacts = new Set(suivi.lignes.map(l => l.id_contact)).size; }
  const lignes = suivi.lignes;
  if (csv) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Report_Modelo_Acquereurs_${jusquA.slice(0, 16).replace(' ', '_').replace(':', 'h')}.csv"`);
    return res.send(M.enCsv(lignes));
  }
  res.json({ jusqu_a: jusquA, contacts, fiches: lignes.length, lignes,
    // Ce que ce report change dans Modelo, à relire avant de télécharger.
    reattributions: lignes.filter(l => l.nego_contact_cible).map(l => ({ id_contact: l.id_contact, nom: l.nom, prenom: l.prenom, vers: l.nego_contact_cible })),
    archivages: lignes.filter(l => l.archiver_fiche).length,
    creations: lignes.filter(l => l.creer_fiche).length,
    // Retenues : en attente de la validation d'un archivage. Arrêtées : deux
    // échecs, en attente d'une décision. Ni les unes ni les autres ne sortent.
    retenues: suivi.retenues, arretees: suivi.arretees.length, a_valider: M.archivagesEnAttente().length,
    // Les créations arrêtées ne retiennent pas les notes d'appel : l'écran le dit.
    creations_arretees: suivi.arretees.filter(l => l.nature === 'CREATION').length });
});

// Où en est le report : le dernier fichier téléchargé, s'il attend son retour,
// et les échecs du dernier retour (ils restaient affichés un instant, puis
// plus rien ne disait qui avait échoué ni pourquoi).
router.get('/admin/report/etat', admin, (req, res) => {
  const tel = db.prepare('SELECT le, par, jusqu_a, contacts, lignes FROM acq_telechargements ORDER BY id DESC LIMIT 1').get() || null;
  const retour = db.prepare('SELECT le, par, contacts, fiches FROM acq_reports ORDER BY id DESC LIMIT 1').get() || null;
  const echecs = db.prepare(`SELECT r.id_contact, c.nom, c.prenom, r.motif, r.importe_le FROM acq_modelo_reports r
    JOIN acq_contacts c ON c.id_contact = r.id_contact
    WHERE r.statut = 'ECHEC' AND r.id = (SELECT MAX(x.id) FROM acq_modelo_reports x WHERE x.id_contact = r.id_contact AND x.statut = 'ECHEC')
      AND r.importe_le >= COALESCE(c.modelo_reporte_le, '')
      AND NOT EXISTS (SELECT 1 FROM acq_modelo_reports y WHERE y.id_contact = r.id_contact AND y.statut = 'REPORTE' AND y.id > r.id)
    ORDER BY c.nom, c.prenom`).all();
  // Le suivi ligne par ligne (08/12/2026) : ce qui sortirait maintenant, ce qui
  // est retenu par un archivage à valider, ce qui est en échec et repartira, et
  // ce qui s'est arrêté au deuxième échec et attend une décision.
  const suivi = M.apercu();
  // La liste des échecs par contact reste celle d'avant (contact et motif du
  // dernier échec, tant qu'aucun retour « reporté » ne l'a suivi), quel que
  // soit le format du retour. Deux cas en sortent, parce que l'écran dit de ces
  // personnes qu'elles « restent à reporter » : celles dont une ligne est
  // arrêtée (elles sont dans « en attente de votre décision »), et celles dont
  // l'échec a été tranché depuis (ligne classée sans report, numéro saisi).
  // (Un contact qui a une ligne arrêtée ET une autre ligne en échec simple y reste.)
  const aDecider = new Set(suivi.arretees.map(l => l.id_contact)), repartent = new Set(suivi.enEchec.map(l => l.id_contact));
  const tranche = db.prepare(`SELECT 1 FROM modelo_lignes WHERE mission = 'ACQ' AND id_ref = ? AND decision IN ('CLASSEE', 'NUMERO_SAISI') AND decision_le >= ?`);
  const echecsAffiches = echecs.filter(e => repartent.has(e.id_contact) || (!aDecider.has(e.id_contact) && !tranche.get(e.id_contact, e.importe_le)));
  // Le compte rendu du dernier retour chargé, d'où qu'il l'ait été.
  const dernier = db.prepare('SELECT le, par, compte_rendu FROM acq_reports ORDER BY id DESC LIMIT 1').get();
  // Les recherches créées dont les zones ne sont pas enregistrées (30 derniers jours).
  const sansZones = db.prepare(`SELECT l.id_ligne, l.id_ref AS id_contact, c.nom, c.prenom, f.id_modelo_cree AS numero, l.motif, l.retour_le FROM modelo_lignes l
    JOIN acq_contacts c ON c.id_contact = l.id_ref LEFT JOIN acq_fiches f ON f.id_fiche = l.id_fiche AND f.id_contact = l.id_ref
    WHERE l.mission = 'ACQ' AND l.nature = 'CREATION' AND l.statut = 'REPORTE' AND l.motif IS NOT NULL AND l.retour_le >= datetime('now', '-30 days') ORDER BY l.retour_le DESC`).all();
  const nomDe = db.prepare('SELECT nom, prenom FROM acq_contacts WHERE id_contact = ?');
  // Un fichier téléchargé n'attend son retour que s'il reste quelque chose à reporter :
  // une fois les contacts d'essai effacés, plus rien n'est en attente. (Une ligne
  // retenue ou arrêtée ne sort dans aucun fichier : elle n'attend pas de retour.)
  res.json({ telechargement: tel, retour, en_attente_de_retour: !!tel && (!retour || retour.le < tel.le) && suivi.lignes.length > 0, echecs: echecsAffiches,
    lignes: { a_reporter: suivi.lignes.length,
      en_attente_de_validation: suivi.retenues,
      en_echec: suivi.enEchec,
      en_attente_de_decision: suivi.arretees,
      creations_sans_zones: sansZones,
      // Les lignes classées sans report par l'administrateur, avec leur motif.
      classees: L.classees('ACQ').map(x => ({ id_ligne: x.id_ligne, id_contact: x.id_ref, ...(nomDe.get(x.id_ref) || {}), nature: x.nature, id_fiche: x.id_fiche,
        le: x.decision_le, par: x.decision_par, motif: x.decision_motif })) },
    compte_rendu: dernier && dernier.compte_rendu ? { le: dernier.le, par: dernier.par, ...(json(dernier.compte_rendu) || {}) } : null });
});

// Le fichier de retour d'Exploration Modelo, comme pour l'opération anciens
// clients : le fichier de report, avec pour chaque ligne une colonne
// « statut » (reporté ou échec) et, si échec, « motif_echec ». Un contact est
// marqué reporté quand toutes ses lignes le sont ; une seule ligne en échec et
// il reste « à reporter », avec son motif.
// Ce que zones_enregistrees doit valoir pour une cellule zones_apres donnée.
function controleZones(cellule) {
  const z = json(String(cellule || '').trim());
  if (!Array.isArray(z) || !z.length) return null;
  const n = z.map(x => (x.points || []).length);
  return { cle: [z.length, ...n].join(' '), texte: `${z.length} (${n.join(' / ')})` };
}
// Ranger sur notre projet le numéro Modelo de la recherche créée : le seul
// chemin, que le numéro vienne d'un retour (ancien format ou ligne par ligne)
// ou soit saisi par l'administrateur. Rend PRIS (le numéro est déjà celui
// d'une autre recherche, rien n'est écrit), RANGE, ou RIEN (le projet avait
// déjà son numéro, ou n'est pas un projet à créer de ce contact).
function rangerNumero(idContact, ref, num) {
  const pris = db.prepare('SELECT id_fiche FROM acq_fiches WHERE id_fiche = ? OR id_modelo_cree = ?').get(num, num);
  if (pris && pris.id_fiche !== ref) return 'PRIS';
  const r = db.prepare(`UPDATE acq_fiches SET id_modelo_cree = ?, creation_reportee_le = datetime('now')
    WHERE id_fiche = ? AND id_contact = ? AND creee_appli = 1 AND id_modelo_cree IS NULL`).run(num, ref, idContact);
  return r.changes ? 'RANGE' : 'RIEN';
}

// Les contrôles d'une ligne de retour, les mêmes dans les deux formats.
function controleLigne(l) {
  let statut = /^report/i.test(String(l.statut || '').trim()) ? 'REPORTE' : 'ECHEC';
  let motif_echec = l.motif_echec;
  const ref = String(l.ref_creation || '').trim(), num = String(l.id_fiche || '').trim();
  // Contrôle des zones tracées : Exploration Modelo relit la fiche et écrit
  // « 2 (19 / 20) » dans zones_enregistrees (zones, puis points par zone).
  // Un écart avec ce que la ligne demandait, et la ligne reste à reporter.
  const attendu = controleZones(l.zones_apres);
  let zones = null;
  if (statut === 'REPORTE' && attendu) {
    const recu = (String(l.zones_enregistrees || '').match(/\d+/g) || []).join(' ');
    if (recu !== attendu.cle) zones = `zones : ${attendu.texte} attendu, ${String(l.zones_enregistrees || '').trim() || 'rien'} reçu`;
  }
  // Création d'une recherche : « reporté » sans le numéro créé ne suffit pas.
  // Sans lui, la recherche reviendrait en double au prochain export Modelo.
  if (ref && statut === 'REPORTE' && !/^\d+$/.test(num)) return { statut: 'ECHEC', motif_echec: 'création reportée sans le numéro de la recherche dans id_fiche' };
  // Création revenue avec son numéro, mais dont les zones ne sont pas (ou mal)
  // enregistrées (08/12/2026) : la recherche existe dans Modelo, son numéro
  // doit être rangé quoi qu'il arrive — sinon elle serait recréée au fichier
  // suivant. L'écart des zones est un échec à part : `creee_sans_zones`.
  if (ref && zones) return { statut: 'ECHEC', motif_echec: `recherche créée sous le n° ${num}, mais les zones ne sont pas enregistrées (${zones})`, creee_sans_zones: true };
  if (zones) { statut = 'ECHEC'; motif_echec = zones; }
  return { statut, motif_echec };
}
const dateRetour = L.dateRetour;

// Le retour quand le fichier porte des `id_ligne` (08/12/2026) : chaque ligne
// est marquée pour elle-même.
// - reportée : elle ne repartira plus jamais ;
// - en échec : elle repart seule au report suivant ; au deuxième échec elle
//   s'arrête et attend une décision de l'administrateur ;
// - la date de report du contact avance quand toutes les lignes d'un même
//   fichier (une émission) sont traitées — c'est-à-dire exactement quand,
//   avant, « toutes ses lignes » étaient reportées. Une création de recherche
//   est suivie à part : son échec ne retient pas les autres lignes du contact,
//   et son numéro est rangé sur le projet dès qu'il revient, comme avant,
//   quelle que soit la date du retour.
// Les contrôles sont ceux de l'ancien format, appliqués à la ligne : statut,
// zones, numéro de la recherche créée. La date « jusqu_a » n'est plus un motif
// de refus : l'appli a gardé celle de chaque fichier sorti. Une ligne revenue
// « reportée » l'est donc même si sa date est vide, illisible ou dans le futur
// (avant, on ne devinait pas et tout le contact repartait) ; on prend alors une
// date lisible du même retour, sinon celle gardée à la sortie de la ligne.
// Une ligne sans `id_ligne` n'est jamais ignorée en silence : création, elle
// est traitée par sa `ref_creation` comme avant ; sinon elle est rattachée à sa
// ligne suivie quand il n'y a pas de doute, et à défaut comptée dans `sans_id`.
function retourParLigne(req, res, lignes, colonnes, empreinte) {
  const txt = (v) => String(v || '').trim();
  const existe = db.prepare('SELECT modelo_reporte_le d FROM acq_contacts WHERE id_contact = ?');
  const inserer = db.prepare('INSERT INTO acq_modelo_reports (id_contact, id_fiche, le, statut, motif, par) VALUES (?, ?, ?, ?, ?, ?)');
  const maintenant = db.prepare("SELECT datetime('now') d").get().d;
  const metierComplet = M.COLONNES_METIER.every(k => colonnes.includes(k));
  const inconnus = new Set(), incomplets = [];
  const lignesInconnues = [], sansId = [], arretees = [], motifs = [], creations = [], creationsRefusees = [], creationsSansZones = [], histo = [];
  let reportes = 0, echecs = 0, dejaTraitees = 0, rattachees = 0, datesReprises = 0, lignesReportees = 0, lignesEnEchec = 0;
  const touches = new Map();
  let reponse = null;
  db.transaction(() => {
    for (const l of lignes) {
      const id = txt(l.id_contact);
      if (!id) continue;
      const contact = existe.get(id);
      const idl = txt(l.id_ligne), refFichier = txt(l.ref_creation);
      if (!contact) {
        // Le contact gardé d'un doublon, connu par son seul numéro Modelo (saisi
        // par l'appelante) : il n'est pas dans l'appli, mais sa ligne de note a
        // bien été sortie par nous. Elle est marquée pour elle-même.
        const suivie = idl ? L.parId(idl) : null;
        if (!suivie || suivie.mission !== 'ACQ' || suivie.id_ref !== id) { inconnus.add(id); continue; }
        const c0 = controleLigne(l), n0 = L.noterRetour(suivie, c0.statut, c0.motif_echec);
        if (n0.effet === 'DEJA_TRAITEE') { dejaTraitees++; continue; }
        if (n0.effet === 'ARRETEE') arretees.push({ id_ligne: suivie.id_ligne, id_contact: id, motif: n0.ligne.motif });
        if (c0.statut === 'REPORTE') lignesReportees++;
        // L'échec se lit aussi dans le résumé (echecs, motifs), comme pour un contact de l'appli.
        else { lignesEnEchec++; echecs++; motifs.push({ id_contact: id, motif: txt(c0.motif_echec) || null, id_ligne: suivie.id_ligne }); }
        continue;
      }
      let ligne = idl ? L.parId(idl) : null;
      // Un identifiant qui n'est pas celui de ce contact ne vaut rien.
      if (ligne && (ligne.mission !== 'ACQ' || ligne.id_ref !== id)) ligne = null;
      let parRef = false;
      if (!ligne && refFichier) { ligne = L.creation('ACQ', id, refFichier); parRef = true; }
      else if (!ligne && idl) { lignesInconnues.push(idl); continue; }
      else if (!ligne) {
        ligne = L.rattacher('ACQ', id, contact.d, { id_fiche: txt(l.id_fiche), empreinte: metierComplet ? L.empreinte(l, M.COLONNES_METIER) : null, lue: dateRetour(l.jusqu_a) });
        if (!ligne) { sansId.push({ id_contact: id, id_fiche: txt(l.id_fiche) }); continue; }
        rattachees++;
      }
      const creation = parRef || ligne.nature === 'CREATION';
      const ref = creation ? (ligne ? ligne.id_fiche : refFichier) : '';
      // Ce que la ligne demandait est gardé ici : si le retour a perdu
      // `zones_apres` ou `ref_creation`, le contrôle se fait quand même.
      const demande = (ligne && json(ligne.contenu)) || {};
      const controle = controleLigne({ ...l, zones_apres: txt(l.zones_apres) || demande.zones_apres, ref_creation: ref });
      let { statut, motif_echec } = controle;
      const num = txt(l.id_fiche);
      // Recherche créée, zones pas enregistrées : le numéro est rangé et la
      // ligne de création est reportée (on ne redemande jamais une création
      // faite). L'écart des zones est gardé sur la ligne et dit à l'administrateur.
      let sansZones = null;
      if (creation && controle.creee_sans_zones) { statut = 'REPORTE'; sansZones = motif_echec; motif_echec = null; }
      // La recherche créée : le numéro rendu par Modelo est rangé sur notre
      // projet, là où il arrivait déjà (id_modelo_cree), sans condition de
      // date. Un numéro déjà pris par une autre recherche est un échec de la ligne.
      if (creation && statut === 'REPORTE') {
        const rangement = rangerNumero(id, ref, num);
        if (rangement === 'PRIS') {
          creationsRefusees.push({ id_contact: id, ref, numero: num });
          statut = 'ECHEC'; motif_echec = `création : le numéro ${num} est déjà celui d’une autre recherche`;
          sansZones = null;
        } else if (rangement === 'RANGE') creations.push({ id_contact: id, ref, numero: num });
      }
      let lue = dateRetour(l.jusqu_a);
      if (statut === 'REPORTE' && !creation && (!lue || lue > maintenant)) { lue = null; datesReprises++; }
      let apres = null;
      if (ligne) {
        const n = L.noterRetour(ligne, statut, motif_echec);
        if (n.effet === 'DEJA_TRAITEE') { dejaTraitees++; continue; }
        if (n.effet === 'ARRETEE') arretees.push({ id_ligne: ligne.id_ligne, id_contact: id, motif: n.ligne.motif });
        apres = n.ligne;
        if (sansZones) db.prepare('UPDATE modelo_lignes SET motif = ? WHERE id = ?').run(sansZones, ligne.id);
      }
      if (sansZones) creationsSansZones.push({ id_contact: id, ref, numero: num, motif: sansZones });
      histo.push({ id, id_fiche: num || null, le: txt(l.horodatage) || maintenant, statut, motif: txt(motif_echec) || null });
      if (statut === 'REPORTE') lignesReportees++; else lignesEnEchec++;
      if (!touches.has(id)) touches.set(id, { ordinaires: [], echec: null });
      const t = touches.get(id);
      if (statut === 'ECHEC' && !t.echec) t.echec = { motif: txt(motif_echec) || null, id_ligne: ligne ? ligne.id_ligne : null };
      if (apres && !creation) t.ordinaires.push({ ligne: apres, lue });
    }
    // L'historique, comme avant ; pour un même contact, les échecs en dernier :
    // l'état du report montre l'échec tant qu'aucun retour « reporté » ne l'a suivi.
    for (const h of [...histo.filter(x => x.statut === 'REPORTE'), ...histo.filter(x => x.statut !== 'REPORTE')])
      inserer.run(h.id, h.id_fiche, h.le, h.statut, h.motif, req.moi.nom_complet);
    for (const [id, t] of touches) {
      // Chaque ligne revenue désigne un fichier sorti (une émission). La date
      // du contact avance jusqu'au plus récent des fichiers entièrement traités,
      // même s'il a été fabriqué avant un report déjà pris en compte (deux
      // fichiers sortis à la suite et tous deux saisis). Elle ne recule jamais.
      const lues = [...new Set(t.ordinaires.map(x => x.lue).filter(Boolean))];
      const parDepuis = new Map();
      for (const { ligne, lue } of t.ordinaires) {
        const j = L.emissionDe(ligne, lue || lues.find(d => L.sortiesDe(ligne).includes(d)));
        if (!parDepuis.has(ligne.depuis)) parDepuis.set(ligne.depuis, []);
        parDepuis.get(ligne.depuis).push(j);
      }
      let clos = null;
      for (const [depuis, dates] of parDepuis) { const j = L.emissionClose('ACQ', id, depuis, dates); if (j && (clos == null || j > clos)) clos = j; }
      if (clos) db.prepare(`UPDATE acq_contacts SET modelo_reporte_le = CASE WHEN COALESCE(modelo_reporte_le, '') > ? THEN modelo_reporte_le ELSE ? END
        WHERE id_contact = ?`).run(clos, clos, id);
      if (t.echec) { echecs++; motifs.push({ id_contact: id, motif: t.echec.motif, id_ligne: t.echec.id_ligne }); }
      // Une création seule, revenue avec son numéro : le contact est compté,
      // sa date de report ne bouge pas (aucun appel n'était dans le fichier).
      else if (clos || !t.ordinaires.length) reportes++;
      // Des lignes du même fichier ne sont pas revenues : elles ressortiront.
      else incomplets.push(id);
    }
    // `sans_date` et `date_future` restent dans la réponse (l'écran les lit) mais
    // sont toujours vides ici : une date manquante ne retient plus rien.
    reponse = { ok: true, reportes, echecs, inconnus: [...inconnus], motifs, sans_date: [], date_future: [], creations, creations_refusees: creationsRefusees,
      par_ligne: true, incomplets, creations_sans_zones: creationsSansZones,
      lignes: { reportees: lignesReportees, en_echec: lignesEnEchec, arretees, inconnues: lignesInconnues, sans_id: sansId.length, sans_id_detail: sansId,
        rattachees, deja_traitees: dejaTraitees, dates_reprises: datesReprises } };
    db.prepare('INSERT INTO acq_reports (par, jusqu_a, contacts, fiches, empreinte, compte_rendu) VALUES (?, ?, ?, ?, ?, ?)').run(req.moi.nom_complet, maintenant, reportes, lignes.length, empreinte, JSON.stringify(reponse));
  })();
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'MODELO_RETOUR', { details: { module: 'acquereurs', par_ligne: true, reportes, echecs, inconnus: inconnus.size,
    lignes_reportees: lignesReportees, lignes_en_echec: lignesEnEchec, lignes_arretees: arretees.length, sans_id: sansId.length, lignes_inconnues: lignesInconnues.length } });
  res.json(reponse);
}

// La décision de l'administrateur sur une ligne arrêtée (deux échecs).
// - « Renvoyer » : elle repart au prochain report, compteur à zéro.
// - « Classer sans reporter » (pas pour une création) : elle ne partira pas
//   dans Modelo et ne retient plus le contact ; si c'était la dernière ligne à
//   traiter de son fichier, la date de report du contact avance et ses appels
//   suivants repartent. Comme cette date est celle que l'appelante lit sur la
//   fiche (« Mise à jour Modelo faite le… »), un motif est exigé et gardé.
// - « Saisir le numéro Modelo » (création seulement) : l'administrateur a créé
//   la recherche lui-même ; le numéro est contrôlé et rangé par le même chemin
//   qu'au retour, et la ligne est reportée. On ne classe pas une création : le
//   projet resterait « à créer » pour toujours.
const MOTIFS_CLASSEMENT = ['Saisie à la main dans Modelo', 'N’a pas à figurer dans Modelo'];
const deciderLigne = (choix) => (req, res) => {
  const ligne = L.parId(req.params.id_ligne);
  if (!ligne || ligne.mission !== 'ACQ') return res.status(404).json({ error: 'Ligne de report introuvable' });
  if (!L.arretee(ligne)) return res.status(409).json({ error: 'Cette ligne n’attend pas de décision.' });
  const creation = ligne.nature === 'CREATION';
  let motif = String(req.body?.motif || '').trim().slice(0, 500) || null;
  const num = String(req.body?.numero || '').trim();
  if (choix === 'CLASSER') {
    if (creation) return res.status(400).json({ error: 'Une création de recherche ne se classe pas : renvoyez-la, ou saisissez le numéro de la recherche créée dans Modelo.' });
    if (!motif) return res.status(400).json({ error: 'Indiquez pourquoi cette ligne est classée sans être reportée.' });
  }
  if (choix === 'NUMERO') {
    if (!creation) return res.status(400).json({ error: 'Seule une création de recherche attend un numéro Modelo.' });
    if (!/^\d+$/.test(num)) return res.status(400).json({ error: 'Le numéro Modelo de la recherche s’écrit en chiffres seulement.' });
  }
  let aJour = null, refus = null;
  db.transaction(() => {
    if (choix === 'NUMERO') {
      const rangement = rangerNumero(ligne.id_ref, ligne.id_fiche, num);
      if (rangement === 'PRIS') { refus = `Le numéro ${num} est déjà celui d’une autre recherche. Rien n’a été modifié.`; return; }
      if (rangement === 'RIEN' && db.prepare('SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = ? AND id_contact = ?').get(ligne.id_fiche, ligne.id_ref)?.x !== num)
        { refus = 'Ce projet n’attend plus de numéro. Rien n’a été modifié.'; return; }
      motif = motif || `numéro ${num} saisi par l’administrateur`;
    }
    L.decider(ligne, choix, req.moi.nom_complet, motif);
    if (choix === 'CLASSER') {
      aJour = L.emissionClose('ACQ', ligne.id_ref, ligne.depuis, L.sortiesDe(ligne));
      if (aJour) db.prepare(`UPDATE acq_contacts SET modelo_reporte_le = CASE WHEN COALESCE(modelo_reporte_le, '') > ? THEN modelo_reporte_le ELSE ? END
        WHERE id_contact = ?`).run(aJour, aJour, ligne.id_ref);
    }
  })();
  if (refus) return res.status(409).json({ error: refus });
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, { RENVOYER: 'MODELO_LIGNE_RENVOYEE', CLASSER: 'MODELO_LIGNE_CLASSEE', NUMERO: 'MODELO_NUMERO_SAISI' }[choix],
    { details: { module: 'acquereurs', id_ligne: ligne.id_ligne, id_contact: ligne.id_ref, nature: ligne.nature, id_fiche: ligne.id_fiche, motif, ...(choix === 'NUMERO' ? { numero: num } : {}) } });
  res.json({ ok: true, id_ligne: ligne.id_ligne, statut: L.parId(ligne.id_ligne).statut, contact_a_jour: !!aJour, ...(choix === 'NUMERO' ? { numero: num } : {}) });
};
router.get('/admin/report/motifs-classement', admin, (req, res) => res.json({ motifs: MOTIFS_CLASSEMENT }));
// Lot 3 (09/12/2026) : l'accord de l'administrateur sur les lignes sensibles
// déjà sorties (changement de consultant, création, « à proposer »), et le
// tableau de suivi. L'accord ne sert qu'à l'échange automatique : un fichier
// téléchargé et remis à la main vaut accord, comme avant.
const vueSensible = (nomDe) => (r) => ({ id_ligne: r.id_ligne, id_contact: r.id_ref, ...(nomDe.get(r.id_ref) || {}), nature: r.nature, id_fiche: r.id_fiche,
  raisons: r.raisons.map(x => x.texte), creation: r.nature === 'CREATION', accord: r.accord || null, accord_par: r.accord_par || null, accord_le: r.accord_le || null,
  sortie_le: r.premiere_emission, en_echec: r.statut === 'ECHEC', motif: r.statut === 'ECHEC' ? r.motif : null });
router.get('/admin/report/accords', admin, (req, res) => {
  const nomDe = db.prepare('SELECT nom, prenom FROM acq_contacts WHERE id_contact = ?');
  const lignes = L.lignesSensibles('ACQ').map(vueSensible(nomDe));
  res.json({ a_valider: lignes.filter(l => !l.accord), accordees: lignes.filter(l => l.accord), suivi: L.compteurs('ACQ'),
    fichiers: db.prepare('SELECT le, par, lignes FROM acq_telechargements ORDER BY id DESC LIMIT 5').all(),
    retours: db.prepare('SELECT le, par, contacts, fiches FROM acq_reports ORDER BY id DESC LIMIT 5').all() });
});
router.post('/admin/report/lignes/:id_ligne/accord', admin, (req, res) => {
  const ligne = L.parId(req.params.id_ligne);
  if (!ligne || ligne.mission !== 'ACQ') return res.status(404).json({ error: 'Ligne de report introuvable' });
  const valeur = String(req.body?.accord || '').trim().toUpperCase();
  const r = L.accorder(ligne, valeur, req.moi.nom_complet);
  if (r.erreur) return res.status(400).json({ error: r.erreur });
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'MODELO_LIGNE_ACCORD', { details: { module: 'acquereurs', id_ligne: ligne.id_ligne, id_contact: ligne.id_ref, accord: valeur } });
  res.json({ ok: true, id_ligne: ligne.id_ligne, accord: r.ligne.accord });
});
router.post('/admin/report/lignes/:id_ligne/renvoyer', admin, deciderLigne('RENVOYER'));
router.post('/admin/report/lignes/:id_ligne/classer', admin, deciderLigne('CLASSER'));
router.post('/admin/report/lignes/:id_ligne/numero', admin, deciderLigne('NUMERO'));

const retourReport = (req, res) => {
  const csv = req.body?.csv;
  if (typeof csv !== 'string' || !csv.trim()) return res.status(400).json({ error: 'Aucun fichier de retour' });
  const { lignes, colonnes } = I.lire(csv);
  const manque = ['id_contact', 'statut'].filter(c => !colonnes.includes(c));
  if (manque.length) return res.status(400).json({ error: `Colonnes attendues : id_contact ; id_fiche ; statut ; motif_echec ; jusqu_a (absentes : ${manque.join(', ')})` });
  // Le même fichier chargé deux fois : refusé. Un ancien fichier rechargé par
  // erreur faisait reculer la date de report, et les appels déjà reportés
  // repartaient dans le fichier suivant (notes en double dans Modelo).
  const empreinte = crypto.createHash('sha1').update(csv.replace(/\r\n/g, '\n').trim()).digest('hex');
  const dejaCharge = db.prepare('SELECT le, par FROM acq_reports WHERE empreinte = ?').get(empreinte);
  if (dejaCharge) return res.status(409).json({ error: `Ce fichier de retour a déjà été chargé le ${M.jour(dejaCharge.le)}${dejaCharge.par ? ` par ${dejaCharge.par}` : ''}. Rien n’a été modifié.` });
  // Le fichier porte des `id_ligne` : marquage ligne par ligne. Sinon (fichier
  // d'avant le 08/12/2026, ou colonne vide partout), l'ancien format ci-dessous,
  // inchangé : le contact est marqué quand toutes ses lignes sont reportées.
  if (colonnes.includes('id_ligne') && lignes.some(l => String(l.id_ligne || '').trim())) return retourParLigne(req, res, lignes, colonnes, empreinte);
  const existe = db.prepare('SELECT 1 FROM acq_contacts WHERE id_contact = ?');
  const inserer = db.prepare('INSERT INTO acq_modelo_reports (id_contact, id_fiche, le, statut, motif, par) VALUES (?, ?, ?, ?, ?, ?)');
  const parContact = new Map(); const inconnus = new Set();
  for (const l of lignes) {
    const id = String(l.id_contact || '').trim();
    if (!id) continue;
    if (!existe.get(id)) { inconnus.add(id); continue; }
    const { statut, motif_echec, creee_sans_zones } = controleLigne(l);
    if (!parContact.has(id)) parContact.set(id, []);
    parContact.get(id).push({ ...l, statut, motif_echec, creee_sans_zones });
  }
  const maintenant = db.prepare("SELECT datetime('now') d").get().d;
  let reportes = 0, echecs = 0, reponse = null; const motifs = [], sansDate = [], dateFuture = [], creations = [], creationsRefusees = [];
  db.transaction(() => {
    for (const [id, ls] of parContact) {
      for (const l of ls) inserer.run(id, String(l.id_fiche || '').trim() || null, String(l.horodatage || '').trim() || maintenant,
        l.statut, String(l.motif_echec || '').trim() || null, req.moi.nom_complet);
      // Les recherches créées : le numéro rendu par Modelo est rangé sur notre
      // projet. Dès lors il n'est plus « à créer », et ses mises à jour suivantes
      // partent sous ce numéro. Indépendant des autres lignes du contact.
      for (const l of ls) {
        const ref = String(l.ref_creation || '').trim(), num = String(l.id_fiche || '').trim();
        // (Depuis le 08/12/2026 : aussi quand la recherche est créée mais ses zones
        // pas enregistrées. La ligne reste en échec, le contact repart, mais la
        // recherche part alors sous son numéro, plus comme une création.)
        if (!ref || !(l.statut === 'REPORTE' || l.creee_sans_zones)) continue;
        const rangement = rangerNumero(id, ref, num);
        if (rangement === 'PRIS') { creationsRefusees.push({ id_contact: id, ref, numero: num }); continue; }
        // (La ligne de création suivie par identifiant, s'il y en a une, est soldée aussi.)
        if (rangement === 'RANGE') { creations.push({ id_contact: id, ref, numero: num }); L.solderCreation('ACQ', id, ref); }
      }
      if (ls.every(l => l.statut === 'REPORTE')) {
        // La date « jusqu_a » dit jusqu'où le fichier allait. Sans elle (colonne
        // perdue, ou reformatée par un tableur), on ne devine pas : marquer
        // « reporté à maintenant » ferait disparaître les appels passés depuis
        // l'export. Le contact reste à reporter, et on le dit.
        const j = ls.map(l => dateRetour(l.jusqu_a)).find(Boolean);
        if (!j) { sansDate.push(id); continue; }
        // Une date dans le futur rendrait invisibles tous les appels à venir.
        if (j > maintenant) { dateFuture.push(id); continue; }
        // La date de report ne recule jamais.
        const avant = db.prepare('SELECT modelo_reporte_le d FROM acq_contacts WHERE id_contact = ?').get(id).d || '';
        db.prepare(`UPDATE acq_contacts SET modelo_reporte_le = CASE WHEN COALESCE(modelo_reporte_le, '') > ? THEN modelo_reporte_le ELSE ? END
          WHERE id_contact = ?`).run(j, j, id);
        // Si la date a avancé, les lignes suivies de ce lot sont reportées elles
        // aussi (table modelo_lignes seulement ; rien d'autre ne change ici).
        if (j > avant) L.solder('ACQ', id, avant);
        reportes++;
      } else { echecs++; const e = ls.find(l => l.statut === 'ECHEC'); motifs.push({ id_contact: id, motif: String(e.motif_echec || '').trim() || null }); }
    }
    // Les recherches créées dans Modelo, avec leur numéro ; et celles dont le numéro rendu est déjà pris ici.
    reponse = { ok: true, reportes, echecs, inconnus: [...inconnus], motifs, sans_date: sansDate, date_future: dateFuture, creations, creations_refusees: creationsRefusees };
    db.prepare('INSERT INTO acq_reports (par, jusqu_a, contacts, fiches, empreinte, compte_rendu) VALUES (?, ?, ?, ?, ?, ?)').run(req.moi.nom_complet, maintenant, reportes, lignes.length, empreinte, JSON.stringify(reponse));
  })();
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'MODELO_RETOUR', { details: { module: 'acquereurs', reportes, echecs, inconnus: inconnus.size } });
  res.json(reponse);
};
router.post('/admin/report/retour', admin, retourReport);

// Ce qui part chez Marine et les estimations à caler (aucune fiche créée chez
// elles). Une ligne par personne et par type : le dernier appel qui en parle.
// `pret` : il y a quelque chose à transmettre (le client est d'accord, ou
// l'estimation est acceptée). `transmis_le` : c'est fait, la ligne sort de la
// liste « à transmettre ».
function aTransmettre() {
  const appels = db.prepare(`SELECT a.id_contact, a.horodatage, a.madame_fichier, a.details, c.nom, c.prenom, c.tel_portable, c.tel_fixe, c.source,
      (SELECT GROUP_CONCAT(DISTINCT f.ancien_conseiller) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS conseiller
    FROM acq_appels a JOIN acq_contacts c ON c.id_contact = a.id_contact
    WHERE a.details IS NOT NULL AND a.statut_final IS NOT NULL ORDER BY a.horodatage DESC`).all();
  const faites = db.prepare('SELECT id_contact, type, MAX(le) le, par FROM acq_transmissions GROUP BY id_contact, type').all();
  const transmis = (id, type) => faites.find(t => t.id_contact === id && t.type === type) || null;
  const vus = new Set(); const lignes = [];
  for (const l of appels) {
    const d = json(l.details) || {};
    const base = { id_contact: l.id_contact, horodatage: l.horodatage, madame_fichier: l.madame_fichier, nom: l.nom, prenom: l.prenom,
      tel: l.tel_portable || l.tel_fixe, conseiller: l.conseiller };
    if (d.marine?.proposee && !vus.has('M' + l.id_contact)) {
      vus.add('M' + l.id_contact); const t = transmis(l.id_contact, 'MARINE');
      // Une fiche déjà créée chez Marine vaut transmission, quel que soit l'appel.
      const fiche = require('../utils/acqCourtage').retour(l.id_contact);
      lignes.push({ ...base, type: 'MARINE', pret: !!d.marine.accord, transmis_le: fiche ? fiche.transmis_le : t && t.le >= l.horodatage ? t.le : null,
        transmis_par: t?.par || null, courtage: fiche });
    }
    if (d.vendre?.estimation_proposee && !vus.has('E' + l.id_contact)) {
      vus.add('E' + l.id_contact); const t = transmis(l.id_contact, 'ESTIMATION');
      lignes.push({ ...base, type: 'ESTIMATION', pret: !!d.vendre.estimation_acceptee, date_rdv: d.vendre.date_rdv_estimation || null,
        adresse: d.vendre.adresse_bien_a_vendre || null, transmis_le: t && t.le >= l.horodatage ? t.le : null, transmis_par: t?.par || null });
    }
  }
  return lignes;
}
router.get('/admin/transmettre', admin, (req, res) => {
  const l = aTransmettre();
  res.json({ marine: l.filter(x => x.type === 'MARINE'), estimations: l.filter(x => x.type === 'ESTIMATION'), oppositions: oppositionsAilleurs() });
});
router.post('/admin/transmettre', admin, (req, res) => {
  const b = req.body || {};
  if (!['MARINE', 'ESTIMATION'].includes(b.type)) return res.status(400).json({ error: 'Type inconnu' });
  const id = String(b.id_contact || '');
  if (!db.prepare('SELECT 1 FROM acq_contacts WHERE id_contact = ?').get(id)) return res.status(404).json({ error: 'Contact introuvable' });
  // Marine : le bouton envoie vraiment la fiche chez elle (accords d'avant le
  // 25/11, ou envoi automatique refusé puis corrigé).
  if (b.type === 'MARINE') {
    const r = require('../utils/acqCourtage').transmettre(id, { par: req.moi.nom_complet });
    if (!r.ok) return res.status(409).json({ error: r.motif });
    if (!r.deja) {
      journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ACQ_TRANSMIS_MARINE', { details: { id_contact: id, fiche: r.fiche_id, existait: !!r.existait } });
      require('../utils/alerteMail').prevenirTransmission({ fiche_id: r.fiche_id, par: req.moi.nom_complet, projets: r.projets, note: r.note, existait: !!r.existait });
    }
    return res.json({ ok: true, courtage: r });
  }
  db.prepare('INSERT INTO acq_transmissions (id_contact, type, par) VALUES (?, ?, ?)').run(id, b.type, req.moi.nom_complet);
  res.json({ ok: true });
});

// Une personne qui a dit « ne plus me contacter » à l'appelante acquéreurs et
// qui a aussi une fiche chez Chrystelle (Estimés) ou chez Marine (courtage),
// encore ouverte. On ne touche pas à leurs fiches en silence (décision du
// 18/11) : on le signale ici, l'administration tranche avec elles.
function oppositionsAilleurs() {
  const vues = new Set(db.prepare('SELECT id_contact FROM acq_oppositions_vues').all().map(x => x.id_contact));
  // (Une opposition suivie d'un signalement de doublon reste une opposition :
  // le statut d'avant est gardé par le signalement en cours.)
  const opposes = db.prepare(`SELECT c.id_contact, c.nom, c.prenom, c.tel_portable, c.tel_fixe, COALESCE(d.statut_le_avant, c.statut_le) AS statut_le FROM acq_contacts c
      LEFT JOIN acq_doublons d ON d.id_contact = c.id_contact AND d.annule_le IS NULL AND c.statut = 'DOUBLON'
    WHERE c.statut = 'NE_PLUS_CONTACTER' OR d.statut_avant = 'NE_PLUS_CONTACTER'`).all()
    .filter(c => !vues.has(c.id_contact));
  if (!opposes.length) return [];
  const estimes = db.prepare("SELECT nom, prenom, telephone, telephone2 FROM contacts WHERE statut NOT IN ('pas_interesse','inactif')").all();
  const courtage = db.prepare("SELECT nom, prenom, telephone FROM courtage_fiches WHERE statut NOT IN ('gagne','perdu','ne_plus_contacter','faux_numero')").all();
  const res = [];
  for (const c of opposes) {
    const tels = [cleTel(c.tel_portable), cleTel(c.tel_fixe)].filter(Boolean);
    if (!tels.length) continue;
    const ou = [];
    if (estimes.some(e => [cleTel(e.telephone), cleTel(e.telephone2)].some(t => t && tels.includes(t)))) ou.push('Mission Estimés');
    if (courtage.some(e => tels.includes(cleTel(e.telephone)))) ou.push('Mission Courtage');
    if (ou.length) res.push({ id_contact: c.id_contact, nom: c.nom, prenom: c.prenom, tel: c.tel_portable || c.tel_fixe, le: c.statut_le, ou });
  }
  return res;
}
router.post('/admin/oppositions/:id/vue', admin, (req, res) => {
  db.prepare('INSERT OR IGNORE INTO acq_oppositions_vues (id_contact, par) VALUES (?, ?)').run(String(req.params.id), req.moi.nom_complet);
  res.json({ ok: true });
});

// --- Contacts d'essai -----------------------------------------------------------
//
// Pour éprouver le report Modelo sans toucher à un vrai client, on importe des
// contacts fictifs dont le NOM commence par « ZZTEST ». Ce sont les SEULS que
// l'application accepte d'effacer, et seule l'administration le peut : toute
// autre fiche se sort de la file, elle ne se supprime pas.
const ESSAI = "UPPER(TRIM(nom)) LIKE 'ZZTEST%'";
const contactsEssai = () => db.prepare(`SELECT c.id_contact, c.nom, c.prenom,
    (SELECT COUNT(*) FROM acq_fiches f WHERE f.id_contact = c.id_contact) AS fiches,
    (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = c.id_contact) AS appels
  FROM acq_contacts c WHERE ${ESSAI} ORDER BY c.prenom`).all();
router.get('/admin/essais', admin, (req, res) => res.json({ contacts: contactsEssai() }));
const effacerEssais = (req, res) => {
  // Un mot à retaper : on n'efface pas d'un clic distrait.
  if (String(req.body?.confirmer || '').trim().toUpperCase() !== 'ZZTEST') return res.status(400).json({ error: 'Tapez ZZTEST pour confirmer.' });
  const liste = contactsEssai();
  if (!liste.length) return res.json({ ok: true, retires: 0 });
  const ids = liste.map(c => c.id_contact);
  const ou = ids.map(() => '?').join(',');
  db.transaction(() => {
    // Les enfants d'abord (clés étrangères), le contact en dernier.
    for (const table of ['acq_appels', 'acq_modelo_reports', 'acq_transmissions', 'acq_oppositions_vues', 'acq_doublons', 'acq_fiches']) {
      db.prepare(`DELETE FROM ${table} WHERE id_contact IN (${ou})`).run(...ids);
    }
    // Leurs lignes de report suivies aussi : un contact d'essai recréé sous le
    // même numéro ne doit pas hériter d'un ancien lot.
    db.prepare(`DELETE FROM modelo_lignes WHERE mission = 'ACQ' AND id_ref IN (${ou})`).run(...ids);
    // Garde-fou final : la condition sur le nom est répétée dans l'effacement lui-même.
    db.prepare(`DELETE FROM acq_contacts WHERE id_contact IN (${ou}) AND ${ESSAI}`).run(...ids);
  })();
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'ESSAIS_RETIRES', { details: { module: 'acquereurs', contacts: liste.map(c => `${c.prenom} ${c.nom} (n° ${c.id_contact})`) } });
  // Leurs appels partis, ils ne sont plus « à reporter » : le fichier de report est vide d'eux.
  res.json({ ok: true, retires: liste.length, a_reporter: M.aReporter().length });
};
router.delete('/admin/essais', admin, effacerEssais);
// Même geste en POST : certains réseaux retirent le contenu d'une requête DELETE.
router.post('/admin/essais/effacer', admin, effacerEssais);

// --- Vider les données de la mission ------------------------------------------
//
// Même geste que pour la Mission Estimés : le mot EFFACER, exigé par le serveur,
// une sauvegarde complète écrite juste avant, et rien de détruit : contacts,
// recherches, appels et reports partent dans une corbeille, par lot, d'où l'on
// peut tout remettre. Les scripts et les accès ne sont pas concernés.
// L'ordre compte : les enfants d'abord à l'aller, les parents d'abord au retour.
// (acq_doublons suit les contacts : le statut DOUBLON est sur le contact, la trace doit rester avec lui.)
const TABLES_DONNEES = ['acq_appels', 'acq_modelo_reports', 'acq_transmissions', 'acq_oppositions_vues', 'acq_doublons', 'acq_fiches', 'acq_contacts', 'acq_reports', 'acq_telechargements'];
const lotsCorbeille = () => db.prepare(`SELECT lot, MAX(par) AS par, COUNT(*) AS lignes,
    SUM(table_nom = 'acq_contacts') AS contacts, SUM(table_nom = 'acq_fiches') AS fiches, SUM(table_nom = 'acq_appels') AS appels
  FROM acq_corbeille GROUP BY lot ORDER BY lot DESC`).all();
router.get('/admin/corbeille', admin, (req, res) => res.json({ lots: lotsCorbeille(),
  en_base: { contacts: db.prepare('SELECT COUNT(*) n FROM acq_contacts').get().n, appels: db.prepare('SELECT COUNT(*) n FROM acq_appels').get().n } }));

router.post('/admin/vider', admin, async (req, res) => {
  if (req.body?.confirmation !== 'EFFACER') return res.status(400).json({ error: 'Confirmation requise : EFFACER' });
  let sauvegarde = null;
  try { sauvegarde = require('path').basename(await require('../sauvegarde').sauvegarder()); }
  catch (e) { return res.status(500).json({ error: 'Sauvegarde impossible, rien n’a été effacé : ' + e.message }); }
  const lot = new Date().toISOString().slice(0, 23).replace('T', ' ');
  const compte = {};
  try {
    db.transaction(() => {
      const ranger = db.prepare('INSERT INTO acq_corbeille (lot, par, table_nom, ligne) VALUES (?, ?, ?, ?)');
      for (const table of TABLES_DONNEES) {
        const lignes = db.prepare(`SELECT * FROM ${table}`).all();
        for (const l of lignes) ranger.run(lot, req.moi.nom_complet, table, JSON.stringify(l));
        db.prepare(`DELETE FROM ${table}`).run();
        compte[table] = lignes.length;
      }
      // Les lignes de report suivies de la mission partent dans la corbeille
      // avec le reste (la table sert aussi à l'opération : seulement les nôtres).
      for (const l of db.prepare("SELECT * FROM modelo_lignes WHERE mission = 'ACQ'").all()) ranger.run(lot, req.moi.nom_complet, 'modelo_lignes', JSON.stringify(l));
      db.prepare("DELETE FROM modelo_lignes WHERE mission = 'ACQ'").run();
    })();
  } catch (e) {
    console.error('[acquereurs] vidage —', e);
    return res.status(500).json({ error: 'Vidage impossible. Rien n’a été modifié.' });
  }
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'DONNEES_VIDEES', { details: { module: 'acquereurs', lot, sauvegarde, contacts: compte.acq_contacts, fiches: compte.acq_fiches, appels: compte.acq_appels } });
  res.json({ ok: true, lot, sauvegarde, contacts: compte.acq_contacts, fiches: compte.acq_fiches, appels: compte.acq_appels });
});

// Remettre un lot. Refusé s'il reste des contacts en base : on ne mélange pas un
// ancien fichier avec un nouvel import.
router.post('/admin/corbeille/restaurer', admin, (req, res) => {
  const lot = String(req.body?.lot || '');
  const lignes = db.prepare('SELECT table_nom, ligne FROM acq_corbeille WHERE lot = ? ORDER BY id').all(lot);
  if (!lignes.length) return res.status(404).json({ error: 'Lot introuvable dans la corbeille' });
  if (db.prepare('SELECT COUNT(*) n FROM acq_contacts').get().n) return res.status(409).json({ error: 'La mission contient déjà des contacts. Videz-la d’abord, ou gardez ce lot en corbeille.' });
  const compte = {};
  db.transaction(() => {
    for (const table of [...TABLES_DONNEES, 'modelo_lignes'].reverse().sort((a, b) => (a === 'acq_contacts' ? -1 : b === 'acq_contacts' ? 1 : a === 'acq_fiches' ? -1 : b === 'acq_fiches' ? 1 : 0))) {
      const connues = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
      for (const l of lignes.filter(x => x.table_nom === table)) {
        const o = JSON.parse(l.ligne);
        const cols = Object.keys(o).filter(k => connues.has(k));
        db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(k => o[k]));
        compte[table] = (compte[table] || 0) + 1;
      }
    }
    db.prepare('DELETE FROM acq_corbeille WHERE lot = ?').run(lot);
  })();
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'DONNEES_RESTAUREES', { details: { module: 'acquereurs', lot, contacts: compte.acq_contacts || 0 } });
  res.json({ ok: true, lot, contacts: compte.acq_contacts || 0, fiches: compte.acq_fiches || 0, appels: compte.acq_appels || 0 });
});

const PARTIES = ['accueil', '0', '1', '2.1', '2.2', '2.3', '3', 'mandat', '4', 'repondeur', 'sms'];
router.get('/admin/scripts', admin, (req, res) => {
  const s = Object.fromEntries(db.prepare('SELECT partie, texte FROM acq_scripts').all().map(x => [x.partie, x.texte]));
  res.json({ parties: PARTIES.map(p => ({ partie: p, texte: s[p] || '' })) });
});
router.put('/admin/scripts/:partie', admin, (req, res) => {
  if (!PARTIES.includes(req.params.partie)) return res.status(400).json({ error: 'Partie inconnue' });
  db.prepare(`INSERT INTO acq_scripts (partie, texte, modifie_le, modifie_par) VALUES (?, ?, datetime('now'), ?)
    ON CONFLICT(partie) DO UPDATE SET texte = excluded.texte, modifie_le = excluded.modifie_le, modifie_par = excluded.modifie_par`)
    .run(req.params.partie, String(req.body?.texte || ''), req.moi.nom_complet);
  res.json({ ok: true });
});

router.get('/admin/acces', admin, (req, res) => {
  res.json({ users: db.prepare("SELECT id, prenom, nom, role, acces_acquereurs FROM users WHERE actif = 1 ORDER BY prenom, nom").all() });
});
router.put('/admin/acces/:id', admin, (req, res) => {
  db.prepare('UPDATE users SET acces_acquereurs = ? WHERE id = ?').run(req.body?.acces ? 1 : 0, req.params.id);
  journaliser({ id: req.moi.id, nom_complet: req.moi.nom_complet }, 'COMPTE_MODIFIE', { details: { acces_acquereurs: !!req.body?.acces, user_id: Number(req.params.id) } });
  res.json({ ok: true });
});

// Pour la page d'accueil des missions (adminRoutes).
router.calculerFile = calculerFile;

// Pour la porte à clé (pontModeloRoutes.js) : les mêmes fonctions que l'administrateur, rien d'autre.
router.pont = { sortirReport, retourReport, apercu: () => M.apercu() };
module.exports = router;
