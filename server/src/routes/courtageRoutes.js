// Espace courtage (Marine) — totalement cloisonné du reste de l'app.
// Écriture : rôle courtage uniquement. Lecture : courtage + manager + admin.
const express = require('express');
const { db } = require('../database');
const { requireAuth, requireRole } = require('../auth');
const CI = require('../utils/courtageImport');

const router = express.Router();
router.use(requireAuth);

const lireSeule = requireRole('courtage', 'manager', 'admin');
const ecriture = requireRole('courtage');
const importation = requireRole('courtage', 'admin');

// Helpers
// Normalisation du telephone : DELEGUEE a la lib d'import pour que la saisie manuelle et
// l'import appliquent exactement la meme regle. Un fragment ("336") ou un "/" ne doit pas
// passer pour un numero appelable d'un cote et etre rejete de l'autre.
const normTel = (t) => CI.normaliserTelephone(t);
const normMail = (m) => (m || '').trim().toLowerCase() || null;
const param = (cle, defaut) => { const r = db.prepare('SELECT valeur FROM parametres WHERE cle=?').get(cle); return r ? r.valeur : defaut; };
const dansNJours = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const enListeNoire = (tel, mail) => !!db.prepare('SELECT 1 FROM courtage_blacklist WHERE (telephone_norm IS NOT NULL AND telephone_norm = ?) OR (mail_norm IS NOT NULL AND mail_norm = ?)').get(tel || '∅', mail || '∅');

const STATUTS = ['a_qualifier', 'en_relance', 'simulation_faite', 'dossier_en_cours', 'gagne', 'perdu', 'injoignable', 'ne_plus_contacter', 'faux_numero'];

const insertAction = db.prepare(`INSERT INTO courtage_actions (fiche_id, type, commentaire, prochaine_relance, statut_avant, statut_apres)
  VALUES (@fiche_id, @type, @commentaire, @prochaine_relance, @statut_avant, @statut_apres)`);
function action(fiche_id, type, extra = {}) {
  insertAction.run({ fiche_id, type, commentaire: null, prochaine_relance: null, statut_avant: null, statut_apres: null, ...extra });
}
function getFiche(id) {
  return db.prepare('SELECT * FROM courtage_fiches WHERE id = ?').get(id);
}

// POST /fiches — création rapide
router.post('/fiches', ecriture, (req, res) => {
  const b = req.body || {};
  if (!b.nom || !String(b.nom).trim()) return res.status(400).json({ error: 'Le nom est requis' });
  const telephone_norm = normTel(b.telephone);
  const mail_norm = normMail(b.mail);
  if (enListeNoire(telephone_norm, mail_norm)) {
    return res.status(409).json({ error: 'Ce contact est en liste noire (ne plus contacter)' });
  }
  const prochaine_relance = b.prochaine_relance || dansNJours(parseInt(param('courtage_delai_relance_jours', '7'), 10));
  const r = db.prepare(`INSERT INTO courtage_fiches
    (nom, prenom, telephone, telephone_norm, mail, mail_norm, date_contact, montant_projet, reference_bien,
     source, attribution_cr, capacite_emprunt, categorie, priorite, statut, prochaine_relance, commentaire)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    String(b.nom).trim(), b.prenom || null, b.telephone || null, telephone_norm, b.mail || null, mail_norm,
    b.date_contact || null, b.montant_projet || null, b.reference_bien || null,
    b.source || 'CI Facile', b.attribution_cr || null, b.capacite_emprunt || null,
    b.categorie || 'manuel', b.priorite != null ? b.priorite : 1, 'en_relance', prochaine_relance, b.commentaire || null
  );
  const id = r.lastInsertRowid;
  action(id, 'creation', { commentaire: b.commentaire || null, prochaine_relance });
  if (b.reference_bien) {
    db.prepare('INSERT INTO courtage_demandes (fiche_id, reference_bien, date_demande) VALUES (?,?,?)')
      .run(id, b.reference_bien, b.date_contact || new Date().toISOString().slice(0, 10));
  }
  res.status(201).json(getFiche(id));
});

// GET /fiches — liste filtrable
router.get('/fiches', lireSeule, (req, res) => {
  const { statut, q } = req.query;
  let sql = 'SELECT * FROM courtage_fiches WHERE 1=1';
  const args = [];
  if (statut) { sql += ' AND statut = ?'; args.push(statut); }
  if (q) {
    sql += ' AND (nom LIKE ? OR prenom LIKE ? OR telephone LIKE ? OR telephone_norm LIKE ?)';
    const like = '%' + q + '%';
    args.push(like, like, like, '%' + (normTel(q) || q) + '%');
  }
  sql += ' ORDER BY updated_at DESC';
  res.json(db.prepare(sql).all(...args));
});

// Une fiche transmise par la Mission Acquéreurs (25/11/2026) reste « à traiter »
// tant que Marine n'a rien noté dessus depuis la transmission. Elle a sa propre
// série, en tête de l'écran, et ne compte dans aucune autre en attendant.
const TRANSMISE_A_TRAITER = `(f.categorie = 'acquereurs' AND NOT EXISTS (SELECT 1 FROM courtage_actions a
  WHERE a.fiche_id = f.id AND a.type <> 'creation'
    AND a.id > COALESCE((SELECT MAX(t.id) FROM courtage_actions t WHERE t.fiche_id = f.id
      AND t.commentaire LIKE 'Transmis par %(Mission Acquéreurs)%'), 0)))`;

// Alerte par mail à Marine : où en est le réglage, et un mail d'essai (admin).
router.get('/alerte', requireRole('admin'), (req, res) => res.json(require('../utils/alerteMail').etat()));
router.post('/alerte/essai', requireRole('admin'), async (req, res) => {
  const u = db.prepare('SELECT prenom, nom FROM users WHERE id = ?').get(req.user.id) || {};
  const r = await require('../utils/alerteMail').essai(`${u.prenom || ''} ${u.nom || ''}`.trim());
  if (!r.ok) return res.status(409).json({ error: `Mail d’essai non envoyé : ${r.motif}` });
  res.json({ ok: true });
});

// GET /fiches/relances-jour — fiches à relancer aujourd'hui (ou en retard)
router.get('/fiches/relances-jour', lireSeule, (req, res) => {
  // tri = 'recent' (defaut) | 'ancien' : sens sur la date du message, choisi par Marine.
  const sens = req.query.tri === 'ancien' ? 'ASC' : 'DESC';
  // qualification = 'qualifie' (OUI agent/Gabby + CI Facile) | 'a_qualifier' | '' (tout).
  const q = req.query.qualification;
  const filtreQualif = q === 'qualifie' ? " AND f.categorie IN ('acquereurs','manuel','oui_agent','oui_gabby')"
    : q === 'a_qualifier' ? " AND f.categorie = 'a_qualifier'" : '';
  // boite = 'relances' (fiches deja travaillees par Marine) | 'AAAA-MM' (mois du cahier,
  // uniquement les leads jamais travailles) | '' (tout, comportement historique).
  const boite = req.query.boite;
  const dejaTravaillee = "EXISTS (SELECT 1 FROM courtage_actions a WHERE a.fiche_id = f.id AND a.type <> 'creation')";
  let filtreBoite = '';
  const argsBoite = [];
  if (boite === 'acquereurs') {
    // Transmises par la Mission Acquéreurs, pas encore reprises par Marine.
    filtreBoite = ` AND ${TRANSMISE_A_TRAITER}`;
  } else if (boite === 'relances') {
    filtreBoite = ` AND ${dejaTravaillee} AND NOT ${TRANSMISE_A_TRAITER}`;
  } else if (/^\d{4}-\d{2}$/.test(boite || '')) {
    filtreBoite = ` AND NOT ${dejaTravaillee} AND NOT ${TRANSMISE_A_TRAITER} AND substr(COALESCE(f.date_contact, f.created_at), 1, 7) = ?`;
    argsBoite.push(boite);
  }
  const rows = db.prepare(`
    SELECT f.*,
      (SELECT a.commentaire FROM courtage_actions a
        WHERE a.fiche_id = f.id AND a.commentaire IS NOT NULL
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS dernier_commentaire,
      -- Derniere action de Marine (hors creation) : permet d'afficher "n'a pas repondu"
      -- meme quand aucun commentaire n'a ete saisi.
      (SELECT a.type FROM courtage_actions a
        WHERE a.fiche_id = f.id AND a.type <> 'creation'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS derniere_action,
      (SELECT a.created_at FROM courtage_actions a
        WHERE a.fiche_id = f.id AND a.type <> 'creation'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS derniere_action_le
    FROM courtage_fiches f
    WHERE f.statut NOT IN ('gagne','perdu','ne_plus_contacter','faux_numero')
      AND f.prochaine_relance IS NOT NULL
      AND f.prochaine_relance <= date('now')
      ${filtreQualif}
      ${filtreBoite}
    -- Priorite d'abord (1 CI Facile, 2 OUI agent, 3 OUI Gabby, 4 a qualifier), puis tri
    -- sur la DATE DU MESSAGE (pas prochaine_relance, qui bouge a chaque report et ferait
    -- perdre l'anciennete d'origine du lead). Sens par defaut : plus recent d'abord.
    ORDER BY f.priorite ASC, COALESCE(f.date_contact, f.created_at) ${sens}, f.prochaine_relance ${sens}
  `).all(...argsBoite);
  res.json(rows);
});

// GET /fiches/boites — regroupement de la file en "boites" cliquables :
// une boite par mois du cahier (leads jamais travailles) + une boite "Mes relances
// prevues" (fiches deja appelees/planifiees par Marine). Renvoie les compteurs.
router.get('/fiches/boites', lireSeule, (req, res) => {
  // Une fiche est "travaillee" des qu'une action de Marine existe (relance, trop tot,
  // pas de reponse, mail, changement de statut) — la creation ne compte pas.
  const rows = db.prepare(`
    SELECT f.id, f.date_contact, f.created_at, f.priorite,
      EXISTS (SELECT 1 FROM courtage_actions a
              WHERE a.fiche_id = f.id AND a.type <> 'creation') AS travaillee,
      ${TRANSMISE_A_TRAITER} AS transmise
    FROM courtage_fiches f
    WHERE f.statut NOT IN ('gagne','perdu','ne_plus_contacter','faux_numero')
      AND f.prochaine_relance IS NOT NULL
  `).all();

  const MOIS = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  const boites = new Map();
  let relancesPrevues = 0, transmises = 0;
  for (const f of rows) {
    if (f.transmise) { transmises++; continue; }
    if (f.travaillee) { relancesPrevues++; continue; }
    const d = String(f.date_contact || f.created_at || '').slice(0, 7);   // AAAA-MM
    if (!/^\d{4}-\d{2}$/.test(d)) continue;
    if (!boites.has(d)) {
      const [an, m] = d.split('-');
      boites.set(d, { cle: d, libelle: `${MOIS[parseInt(m, 10) - 1]} ${an}`, total: 0 });
    }
    boites.get(d).total++;
  }
  res.json({
    relancesPrevues, transmises,
    mois: [...boites.values()].sort((a, b) => b.cle.localeCompare(a.cle)),   // plus recent d'abord
  });
});

// GET /fiches/a-mailer — fiches joignables uniquement par mail : injoignables (2 tentatives),
// sans numero, ou faux numero. Uniquement celles qui ont un mail et pas encore contactees.
// Marine deroule la liste, un mail a la fois (mailto = un envoi par clic).
router.get('/fiches/a-mailer', lireSeule, (req, res) => {
  const rows = db.prepare(`
    SELECT f.*,
      (SELECT a.commentaire FROM courtage_actions a
        WHERE a.fiche_id = f.id AND a.commentaire IS NOT NULL
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS dernier_commentaire,
      -- Derniere action de Marine (hors creation) : permet d'afficher "n'a pas repondu"
      -- meme quand aucun commentaire n'a ete saisi.
      (SELECT a.type FROM courtage_actions a
        WHERE a.fiche_id = f.id AND a.type <> 'creation'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS derniere_action,
      (SELECT a.created_at FROM courtage_actions a
        WHERE a.fiche_id = f.id AND a.type <> 'creation'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS derniere_action_le
    FROM courtage_fiches f
    WHERE f.mail_norm IS NOT NULL
      AND f.statut NOT IN ('gagne','perdu','ne_plus_contacter')
      AND f.mail_propose_le IS NULL
      AND (f.statut IN ('injoignable','faux_numero') OR f.telephone_norm IS NULL)
    ORDER BY f.priorite ASC, COALESCE(f.date_contact, f.created_at) DESC
  `).all();
  res.json(rows);
});

// GET /fiches/:id — détail avec historique
router.get('/fiches/:id', lireSeule, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const actions = db.prepare('SELECT * FROM courtage_actions WHERE fiche_id = ? ORDER BY created_at DESC, id DESC').all(fiche.id);
  const demandes = db.prepare('SELECT * FROM courtage_demandes WHERE fiche_id = ? ORDER BY created_at DESC, id DESC').all(fiche.id);
  res.json({ ...fiche, actions, demandes });
});

// POST /fiches/:id/relance — relance faite (commentaire obligatoire)
router.post('/fiches/:id/relance', ecriture, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const { commentaire, prochaine_relance, statut } = req.body || {};
  if (!commentaire || !String(commentaire).trim()) return res.status(400).json({ error: 'Le commentaire est requis' });
  if (statut && !STATUTS.includes(statut)) return res.status(400).json({ error: 'Statut invalide' });
  const date = prochaine_relance || dansNJours(7);
  action(fiche.id, 'relance', { commentaire: String(commentaire).trim(), prochaine_relance: date });
  if (statut && statut !== fiche.statut) {
    action(fiche.id, 'statut', { statut_avant: fiche.statut, statut_apres: statut });
  }
  db.prepare(`UPDATE courtage_fiches SET prochaine_relance = ?, statut = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(date, statut || fiche.statut, fiche.id);
  res.json(getFiche(fiche.id));
});

// POST /fiches/:id/trop-tot — décale la relance
router.post('/fiches/:id/trop-tot', ecriture, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const { jours, date } = req.body || {};
  const nouvelle = date || dansNJours(jours != null ? parseInt(jours, 10) : 7);
  action(fiche.id, 'trop_tot', { prochaine_relance: nouvelle });
  db.prepare(`UPDATE courtage_fiches SET prochaine_relance = ?, updated_at = datetime('now') WHERE id = ?`).run(nouvelle, fiche.id);
  res.json(getFiche(fiche.id));
});

// POST /fiches/:id/pas-de-reponse — incrémente les tentatives, bascule injoignable au seuil
router.post('/fiches/:id/pas-de-reponse', ecriture, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const max = parseInt(param('courtage_tentatives_max', '2'), 10);
  const tentatives = fiche.tentatives_sans_reponse + 1;
  let statut = fiche.statut;
  if (tentatives >= max && statut !== 'injoignable') {
    action(fiche.id, 'statut', { statut_avant: fiche.statut, statut_apres: 'injoignable' });
    statut = 'injoignable';
  }
  // Règle de Loïck (18/11, tous modules) : 48 h après un premier
  // sans-réponse, 7 jours dès le deuxième d'affilée (celui-ci compris). La
  // série repart à zéro après une relance aboutie ; le compteur
  // tentatives_sans_reponse, lui, ne se remet jamais à zéro.
  const deSuite = 1 + db.prepare(`SELECT COUNT(*) n FROM courtage_actions
    WHERE fiche_id = ? AND type = 'pas_de_reponse'
      AND id > COALESCE((SELECT MAX(id) FROM courtage_actions WHERE fiche_id = ? AND type = 'relance'), 0)`)
    .get(fiche.id, fiche.id).n;
  const demain = dansNJours(deSuite >= 2 ? 7 : 2);
  // Commentaire optionnel ("repondeur", "rappelle ce soir") : trace l'appel dans l'historique.
  const commentaire = (req.body || {}).commentaire;
  action(fiche.id, 'pas_de_reponse', {
    prochaine_relance: demain,
    commentaire: commentaire && String(commentaire).trim() ? String(commentaire).trim() : null,
  });
  db.prepare(`UPDATE courtage_fiches SET tentatives_sans_reponse = ?, statut = ?, prochaine_relance = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(tentatives, statut, demain, fiche.id);
  res.json({ tentatives, statut });
});

// PUT /fiches/:id/categorie — Marine corrige une qualification erronee de l'import
// (un OUI classe Gabby alors qu'il vient d'un agent, un a-qualifier en fait qualifie...).
// La priorite suit automatiquement la categorie, la fiche se replace dans la file.
// « acquereurs » : transmis par l'appelante de la Mission Acquéreurs, en tête de file (25/11/2026).
const PRIORITE_PAR_CATEGORIE = { acquereurs: 0, manuel: 1, oui_agent: 2, oui_gabby: 3, a_qualifier: 4 };
router.put('/fiches/:id/categorie', ecriture, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const { categorie } = req.body || {};
  if (!Object.prototype.hasOwnProperty.call(PRIORITE_PAR_CATEGORIE, categorie)) {
    return res.status(400).json({ error: 'Catégorie invalide' });
  }
  const priorite = PRIORITE_PAR_CATEGORIE[categorie];
  action(fiche.id, 'statut', {
    commentaire: `Qualification corrigée : ${fiche.categorie} -> ${categorie}`,
  });
  db.prepare(`UPDATE courtage_fiches SET categorie = ?, priorite = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(categorie, priorite, fiche.id);
  res.json(getFiche(fiche.id));
});

// PUT /fiches/:id/statut — changement de statut
router.put('/fiches/:id/statut', ecriture, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const { statut } = req.body || {};
  if (!STATUTS.includes(statut)) return res.status(400).json({ error: 'Statut invalide' });
  let prochaine_relance = fiche.prochaine_relance;
  if (statut === 'ne_plus_contacter') {
    db.prepare('INSERT INTO courtage_blacklist (telephone_norm, mail_norm, motif) VALUES (?,?,?)')
      .run(fiche.telephone_norm, fiche.mail_norm, 'ne_plus_contacter');
    prochaine_relance = null;
  }
  if (statut === 'gagne' || statut === 'perdu' || statut === 'faux_numero') prochaine_relance = null;
  action(fiche.id, 'statut', { statut_avant: fiche.statut, statut_apres: statut });
  db.prepare(`UPDATE courtage_fiches SET statut = ?, prochaine_relance = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(statut, prochaine_relance, fiche.id);
  res.json(getFiche(fiche.id));
});

// POST /fiches/:id/mail-propose — trace l'envoi du mail injoignable
router.post('/fiches/:id/mail-propose', ecriture, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  const date = dansNJours(7);
  action(fiche.id, 'mail_propose', { prochaine_relance: date });
  db.prepare(`UPDATE courtage_fiches SET mail_propose_le = date('now'), prochaine_relance = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(date, fiche.id);
  res.json(getFiche(fiche.id));
});

// GET /mail-modele/:id — mailto prérempli depuis les paramètres
router.get('/mail-modele/:id', lireSeule, (req, res) => {
  const fiche = getFiche(req.params.id);
  if (!fiche) return res.status(404).json({ error: 'Fiche introuvable' });
  if (!fiche.mail) return res.status(400).json({ error: 'Cette fiche n\'a pas d\'adresse mail' });
  // Variables disponibles dans le modele (voir VARIABLES_MAIL, expose au client).
  const jolieDate = (d) => (d ? new Date(d.slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '');
  const remplacer = (t) => String(t || '')
    .replace(/\[Prénom\]/g, fiche.prenom || '')
    .replace(/\[Prenom\]/g, fiche.prenom || '')
    .replace(/\[NOM\]/g, (fiche.nom || '').toUpperCase())
    .replace(/\[Nom complet\]/g, [fiche.prenom, (fiche.nom || '').toUpperCase()].filter(Boolean).join(' '))
    .replace(/\[BIEN\]/g, fiche.reference_bien ? `(${fiche.reference_bien})` : 'immobilier')
    .replace(/\[REFERENCE\]/g, fiche.reference_bien || '')
    .replace(/\[SOURCE\]/g, fiche.source || '')
    .replace(/\[DATE_CONTACT\]/g, jolieDate(fiche.date_contact))
    .replace(/\[MONTANT\]/g, fiche.montant_projet || '')
    .replace(/\[TEL_MARINE\]/g, param('courtage_tel_marine', ''));
  const objet = remplacer(param('courtage_mail_objet', ''));
  const corps = remplacer(param('courtage_mail_corps', ''));
  const mailto = `mailto:${fiche.mail}?subject=${encodeURIComponent(objet)}&body=${encodeURIComponent(corps)}`;
  res.json({ mailto });
});

// Variables utilisables dans le modele de mail — source unique, affichee cote client.
const VARIABLES_MAIL = [
  { cle: '[Prénom]', libelle: 'Prénom', exemple: 'Sophie' },
  { cle: '[NOM]', libelle: 'NOM', exemple: 'DURAND' },
  { cle: '[Nom complet]', libelle: 'Prénom NOM', exemple: 'Sophie DURAND' },
  { cle: '[BIEN]', libelle: 'Le bien (phrase)', exemple: '(REF-042)' },
  { cle: '[REFERENCE]', libelle: 'Référence du bien', exemple: 'REF-042' },
  { cle: '[SOURCE]', libelle: 'Source du contact', exemple: 'LeBonCoin' },
  { cle: '[DATE_CONTACT]', libelle: 'Date du contact', exemple: '05/08/2026' },
  { cle: '[MONTANT]', libelle: 'Montant du projet', exemple: '250000' },
  { cle: '[TEL_MARINE]', libelle: 'Votre téléphone', exemple: '06 44 55 66 77' },
];

// POST /fiches/sortir-sans-telephone — maintenance : sort de la file d'appel les fiches
// sans numero exploitable (champ vide, "/", fragment). Elles ont ete importees avant que
// la regle ne soit en place. Avec un mail -> onglet "a contacter par mail" (injoignable) ;
// sans mail -> perdu (aucun canal). Idempotent : ne touche que ce qui est encore en file.
router.post('/fiches/sortir-sans-telephone', ecriture, (req, res) => {
  const cibles = db.prepare(`
    SELECT id, statut, mail_norm FROM courtage_fiches
    WHERE (telephone_norm IS NULL OR telephone_norm = '')
      AND prochaine_relance IS NOT NULL
      AND statut NOT IN ('gagne','perdu','ne_plus_contacter','faux_numero')
  `).all();
  let versMail = 0, versPerdu = 0;
  db.transaction(() => {
    for (const f of cibles) {
      const nouveau = f.mail_norm ? 'injoignable' : 'perdu';
      action(f.id, 'statut', {
        statut_avant: f.statut, statut_apres: nouveau,
        commentaire: f.mail_norm ? 'Pas de numero exploitable — a contacter par mail'
          : 'Ni telephone ni mail exploitables',
      });
      db.prepare(`UPDATE courtage_fiches SET statut = ?, prochaine_relance = NULL,
        updated_at = datetime('now') WHERE id = ?`).run(nouveau, f.id);
      if (f.mail_norm) versMail++; else versPerdu++;
    }
  })();
  res.json({ traitees: cibles.length, versMail, versPerdu });
});

// DELETE /donnees — remise a zero de l'espace courtage. RESERVE ADMIN, destructif.
// Exige { confirmation: 'EFFACER' } dans le corps : garde-fou contre l'appel accidentel.
// Supprime fiches, actions, demandes, liste noire et journal d'import ; le modele de mail
// et les parametres sont conserves.
router.delete('/donnees', requireRole('admin'), (req, res) => {
  if ((req.body || {}).confirmation !== 'EFFACER') {
    return res.status(400).json({ error: "Confirmation requise : { confirmation: 'EFFACER' }" });
  }
  const avant = {
    fiches: db.prepare('SELECT COUNT(*) c FROM courtage_fiches').get().c,
    actions: db.prepare('SELECT COUNT(*) c FROM courtage_actions').get().c,
    blacklist: db.prepare('SELECT COUNT(*) c FROM courtage_blacklist').get().c,
    lignes_import: db.prepare('SELECT COUNT(*) c FROM courtage_import_lignes').get().c,
  };
  db.transaction(() => {
    // Ordre : enfants d'abord (les FK sont en CASCADE, mais on reste explicite).
    db.exec('DELETE FROM courtage_actions');
    db.exec('DELETE FROM courtage_demandes');
    db.exec('DELETE FROM courtage_import_lignes');
    db.exec('DELETE FROM courtage_imports');
    db.exec('DELETE FROM courtage_blacklist');
    db.exec('DELETE FROM courtage_fiches');
  })();
  res.json({ ok: true, supprime: avant });
});

// POST /fiches/renormaliser-telephones — maintenance : reapplique la normalisation aux
// fiches existantes (les numeros francais notes 33.../330... deviennent 0X...). Les
// numeros etrangers (41 Suisse, 32 Belgique...) ne sont pas touches. Idempotent.
router.post('/fiches/renormaliser-telephones', ecriture, (req, res) => {
  const fiches = db.prepare('SELECT id, telephone, telephone_norm FROM courtage_fiches WHERE telephone IS NOT NULL').all();
  let corrigees = 0;
  const exemples = [];
  db.transaction(() => {
    for (const f of fiches) {
      const nouveau = CI.normaliserTelephone(f.telephone);
      if (nouveau && nouveau !== f.telephone_norm) {
        db.prepare("UPDATE courtage_fiches SET telephone_norm = ?, updated_at = datetime('now') WHERE id = ?")
          .run(nouveau, f.id);
        corrigees++;
        if (exemples.length < 5) exemples.push({ avant: f.telephone_norm, apres: nouveau });
      }
    }
  })();
  res.json({ examinees: fiches.length, corrigees, exemples });
});

// GET /modele-mail — le modele courant (objet + corps + telephone), pour edition par Marine.
router.get('/modele-mail', lireSeule, (req, res) => {
  res.json({
    objet: param('courtage_mail_objet', ''),
    corps: param('courtage_mail_corps', ''),
    telephone: param('courtage_tel_marine', ''),
    variables: VARIABLES_MAIL,
  });
});

// PUT /modele-mail — Marine ajuste son modele elle-meme (sans passer par l'admin).
router.put('/modele-mail', ecriture, (req, res) => {
  const { objet, corps, telephone } = req.body || {};
  if (objet !== undefined && !String(objet).trim()) return res.status(400).json({ error: "L'objet ne peut pas etre vide" });
  if (corps !== undefined && !String(corps).trim()) return res.status(400).json({ error: 'Le corps ne peut pas etre vide' });
  const set = db.prepare('INSERT OR REPLACE INTO parametres (cle, valeur) VALUES (?,?)');
  db.transaction(() => {
    if (objet !== undefined) set.run('courtage_mail_objet', String(objet));
    if (corps !== undefined) set.run('courtage_mail_corps', String(corps));
    if (telephone !== undefined) set.run('courtage_tel_marine', String(telephone));
  })();
  res.json({
    objet: param('courtage_mail_objet', ''),
    corps: param('courtage_mail_corps', ''),
    telephone: param('courtage_tel_marine', ''),
  });
});

// GET /dashboard — indicateurs courtage
router.get('/dashboard', lireSeule, (req, res) => {
  const parStatut = db.prepare('SELECT statut, COUNT(*) AS cnt FROM courtage_fiches GROUP BY statut').all();
  const relancesSemaine = db.prepare(`SELECT COUNT(*) AS cnt FROM courtage_actions WHERE type = 'relance' AND created_at >= datetime('now','-7 days')`).get().cnt;
  const simulations = db.prepare(`SELECT COUNT(*) AS cnt FROM courtage_fiches WHERE statut IN ('simulation_faite','dossier_en_cours','gagne')`).get().cnt;
  const dossiers = db.prepare(`SELECT COUNT(*) AS cnt FROM courtage_fiches WHERE statut IN ('dossier_en_cours','gagne')`).get().cnt;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM courtage_fiches').get().cnt;
  const tauxOuiSimulation = total ? Math.round((simulations / total) * 100) : 0;
  const tauxSimulationDossier = simulations ? Math.round((dossiers / simulations) * 100) : 0;
  const aRelancerAujourdhui = db.prepare(`
    SELECT COUNT(*) AS cnt FROM courtage_fiches
    WHERE statut NOT IN ('gagne','perdu','ne_plus_contacter')
      AND prochaine_relance IS NOT NULL AND prochaine_relance <= date('now')
  `).get().cnt;
  res.json({ parStatut, relancesSemaine, simulations, dossiers, tauxOuiSimulation, tauxSimulationDossier, aRelancerAujourdhui });
});

// Suivi de l'activite courtage pour le manager/admin : ce que Marine a fait,
// jour par jour, et le detail des appels d'une journee. Lecture seule (lireSeule).
// Equivalent de /admin/relances-jour cote agents classiques.
router.get('/activite', lireSeule, (req, res) => {
  // Journees d'activite (30 derniers jours), en heure de Paris.
  const jours = db.prepare(`
    SELECT DATE(created_at, 'localtime') AS jour,
           COUNT(*) AS actions,
           SUM(CASE WHEN type = 'relance' THEN 1 ELSE 0 END) AS relances,
           SUM(CASE WHEN type = 'pas_de_reponse' THEN 1 ELSE 0 END) AS sans_reponse,
           SUM(CASE WHEN type = 'mail_propose' THEN 1 ELSE 0 END) AS mails,
           MIN(created_at) AS debut, MAX(created_at) AS fin
    FROM courtage_actions
    WHERE type <> 'creation' AND created_at >= datetime('now','-30 days')
    GROUP BY jour ORDER BY jour DESC
  `).all();

  // Detail d'une journee si demandee (?date=AAAA-MM-JJ), sinon la plus recente.
  const date = req.query.date || (jours[0] && jours[0].jour) || null;
  const detail = date ? db.prepare(`
    SELECT a.id, a.type, a.commentaire, a.created_at,
           f.id AS fiche_id, f.nom, f.prenom, f.telephone_norm, f.statut, f.categorie
    FROM courtage_actions a JOIN courtage_fiches f ON f.id = a.fiche_id
    WHERE a.type <> 'creation' AND DATE(a.created_at, 'localtime') = ?
    ORDER BY a.created_at ASC
  `).all(date) : [];

  res.json({ jours, date, detail });
});

// ---------------------------------------------------------------------------
// Import du cahier des messages (V2). Le client parse le .xlsx et envoie les
// lignes brutes ; le serveur applique les regles (voir utils/courtageImport.js).
// ---------------------------------------------------------------------------

const COL = CI.COL;
const val = (valeurs, i) => {
  const v = valeurs[i];
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s || null;
};

// Etat des simulations en cours, par session (le client envoie ~13 lots successifs).
// Sans cela, chaque lot repartirait a zero et un contact present dans deux mois
// differents serait compte "cree" deux fois -> rapport de simulation fausse.
// Purge des sessions inactives depuis plus d'une heure a chaque nouvel appel.
const simulationsEnCours = new Map(); // id -> { hashVus, noireSimulee, ficheSimulee, vue }
function etatSimulation(id) {
  const maintenant = Date.now();
  for (const [cle, etat] of simulationsEnCours) {
    if (maintenant - etat.vue > 3600000) simulationsEnCours.delete(cle);
  }
  if (!id) return { hashVus: new Set(), noireSimulee: new Set(), ficheSimulee: new Map(), vue: maintenant };
  if (!simulationsEnCours.has(id)) {
    simulationsEnCours.set(id, { hashVus: new Set(), noireSimulee: new Set(), ficheSimulee: new Map(), vue: maintenant });
  }
  const etat = simulationsEnCours.get(id);
  etat.vue = maintenant;
  return etat;
}

// Traite un lot de lignes. ecrire = false -> aucune ecriture (mode simulation).
// etat : porte le dedoublonnage entre les lots d'une meme session de simulation.
function traiterLignes(lignes, ecrire, etat, options = {}) {
  // ouisSeulement : n'importe que les OUI (agent/Gabby). Les "NON QUALIFIE" sont comptes
  // comme ignores. Utile pour demarrer sur les seuls leads chauds.
  const ouisSeulement = !!options.ouisSeulement;
  const opts = {
    exclusionAgents: param('courtage_exclusion_agents', ''),
    heuristiqueGabby: param('courtage_heuristique_gabby', 'PS_OUI'),
  };
  const latences = {
    courtage_latence_oui_agent: param('courtage_latence_oui_agent', '0'),
    courtage_latence_oui_gabby: param('courtage_latence_oui_gabby', '3'),
    courtage_latence_a_qualifier: param('courtage_latence_a_qualifier', '7'),
  };
  const bilan = {
    lignes_lues: 0, creees: 0, doublons: 0, exclues: 0,
    blacklistees: 0, ignorees: 0, deja_importees: 0, faux_numeros: 0, sans_telephone: 0,
    parCategorie: { oui_agent: 0, oui_gabby: 0, a_qualifier: 0 },
  };

  // Etat partage entre les lots d'une meme simulation (sinon reinitialise a chaque appel).
  const ctx = etat || { hashVus: new Set(), noireSimulee: new Set(), ficheSimulee: new Map() };
  const hashVus = ctx.hashVus;              // dedoublonnage intra-lot (et simulation)
  const noireSimulee = ctx.noireSimulee;    // liste noire ajoutee pendant une simulation
  const ficheSimulee = ctx.ficheSimulee;    // cle contact -> categorie, en simulation
  const dejaVu = db.prepare('SELECT 1 FROM courtage_import_lignes WHERE hash = ?');
  const journal = db.prepare('INSERT OR IGNORE INTO courtage_import_lignes (hash, onglet, ligne, fiche_id, resultat) VALUES (?,?,?,?,?)');

  for (const brut of lignes) {
    const valeurs = Array.isArray(brut && brut.valeurs) ? brut.valeurs : [];
    const onglet = brut && brut.onglet != null ? String(brut.onglet) : null;
    const numLigne = brut && brut.ligne != null ? parseInt(brut.ligne, 10) : null;
    bilan.lignes_lues++;

    const hash = CI.hashLigne(onglet, numLigne, valeurs);
    if (hashVus.has(hash) || dejaVu.get(hash)) { bilan.deja_importees++; continue; }
    hashVus.add(hash);

    const nom = val(valeurs, COL.nom);
    const dateBrute = valeurs[COL.date];
    if (!nom && !CI.normaliserDate(dateBrute)) {
      // Ligne sans DATE ni NOM : ignoree silencieusement (mais journalisee).
      bilan.ignorees++;
      if (ecrire) journal.run(hash, onglet, numLigne, null, 'ignore');
      continue;
    }

    const verdict = CI.categoriser(valeurs, opts);
    const tel = CI.normaliserTelephone(valeurs[COL.telephone]);
    const mail = CI.normaliserMail(valeurs[COL.mail]);
    const cleContact = tel ? 'T:' + tel : (mail ? 'M:' + mail : null);

    if (verdict.action === 'exclu') {
      bilan.exclues++;
      if (ecrire) journal.run(hash, onglet, numLigne, null, 'exclu');
      continue;
    }

    if (verdict.action === 'ignore') {
      bilan.ignorees++;
      if (ecrire) journal.run(hash, onglet, numLigne, null, 'ignore');
      continue;
    }

    if (verdict.action === 'blackliste') {
      bilan.blacklistees++;
      if (ecrire) {
        if (tel || mail) {
          db.prepare('INSERT INTO courtage_blacklist (telephone_norm, mail_norm, motif) VALUES (?,?,?)').run(tel, mail, 'import_non');
          // Une fiche existe deja pour ce contact -> on la sort du circuit.
          const f = trouverFiche(tel, mail);
          if (f && f.statut !== 'ne_plus_contacter') {
            action(f.id, 'statut', { statut_avant: f.statut, statut_apres: 'ne_plus_contacter' });
            db.prepare("UPDATE courtage_fiches SET statut='ne_plus_contacter', prochaine_relance=NULL, updated_at=datetime('now') WHERE id=?").run(f.id);
          }
        }
        journal.run(hash, onglet, numLigne, null, 'blackliste');
      } else if (cleContact) {
        noireSimulee.add(cleContact);
      }
      continue;
    }

    // action = 'cree'
    const enNoire = ecrire
      ? enListeNoire(tel, mail)
      : (cleContact ? noireSimulee.has(cleContact) : false);
    if (enNoire) {
      // Liste noire absolue : jamais recree.
      bilan.blacklistees++;
      if (ecrire) journal.run(hash, onglet, numLigne, null, 'blackliste');
      continue;
    }

    const dateContact = CI.normaliserDate(dateBrute);
    const reference_bien = val(valeurs, COL.reference_bien);
    const existante = ecrire
      ? trouverFiche(tel, mail)
      : (cleContact && ficheSimulee.has(cleContact) ? { id: 0 } : null);

    if (existante) {
      bilan.doublons++;
      if (ecrire) {
        if (reference_bien) {
          db.prepare('INSERT INTO courtage_demandes (fiche_id, reference_bien, date_demande) VALUES (?,?,?)')
            .run(existante.id, reference_bien, dateContact);
        }
        completerFiche(existante, valeurs, dateContact);
        journal.run(hash, onglet, numLigne, existante.id, 'doublon');
      }
      continue;
    }

    // Creation.
    const categorie = verdict.categorie;
    if (ouisSeulement && categorie !== 'oui_agent' && categorie !== 'oui_gabby') {
      bilan.ignorees++;
      if (ecrire) journal.run(hash, onglet, numLigne, null, 'ignore');
      continue;
    }
    const latence = CI.latencePour(categorie, latences);
    // Si la date obtenue est passee, la fiche est disponible immediatement :
    // on ne repousse pas (decision du spec, l'historique entre dans la file).
    const prochaine_relance = dateContact
      ? CI.ajouterJours(dateContact, latence)
      : CI.ajouterJours(new Date().toISOString().slice(0, 10), latence);

    // Numero manifestement faux (0600000001, 0000000000, suite...) : la fiche est creee
    // mais marquee 'faux_numero' et sortie de la file (Marine ne perd pas d'appel dessus).
    const fauxNumero = tel ? CI.causeFauxNumero(tel) : null;
    // Sans telephone : inutile de la mettre dans la file d'appel. Avec un mail elle part
    // dans l'onglet "a contacter par mail" (statut injoignable) ; sans mail ni telephone,
    // le contact n'est joignable par aucun canal -> perdu.
    const sansTel = !tel;
    const sansAucunCanal = sansTel && !mail;
    const statutInitial = sansAucunCanal ? 'perdu'
      : fauxNumero ? 'faux_numero'
      : sansTel ? 'injoignable'
      : 'en_relance';
    const horsFile = statutInitial !== 'en_relance';

    bilan.creees++;
    if (fauxNumero) bilan.faux_numeros = (bilan.faux_numeros || 0) + 1;
    if (sansTel) bilan.sans_telephone = (bilan.sans_telephone || 0) + 1;
    if (bilan.parCategorie[categorie] !== undefined) bilan.parCategorie[categorie]++;

    if (ecrire) {
      const r = db.prepare(`INSERT INTO courtage_fiches
        (nom, prenom, telephone, telephone_norm, mail, mail_norm, date_contact, reference_bien,
         source, attribution_cr, capacite_emprunt, categorie, priorite, statut, prochaine_relance,
         commentaire, suivi_lead, source_onglet, source_ligne)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        nom || 'INCONNU', val(valeurs, COL.prenom),
        val(valeurs, COL.telephone), tel, val(valeurs, COL.mail), mail,
        dateContact, reference_bien,
        CI.normaliserSource(valeurs[COL.source]), val(valeurs, COL.attribution_cr),
        val(valeurs, COL.capacite_emprunt), categorie, verdict.priorite,
        statutInitial, horsFile ? null : prochaine_relance,
        val(valeurs, COL.commentaire), val(valeurs, COL.suivi_lead),
        onglet, numLigne
      );
      const id = r.lastInsertRowid;
      action(id, 'creation', { commentaire: val(valeurs, COL.commentaire), prochaine_relance });
      if (horsFile) {
        const motif = fauxNumero ? 'Detecte a l import : ' + fauxNumero
          : sansAucunCanal ? 'Ni telephone ni mail a l import'
          : 'Pas de telephone a l import — a contacter par mail';
        action(id, 'statut', { statut_avant: 'en_relance', statut_apres: statutInitial, commentaire: motif });
      }
      if (reference_bien) {
        db.prepare('INSERT INTO courtage_demandes (fiche_id, reference_bien, date_demande) VALUES (?,?,?)')
          .run(id, reference_bien, dateContact);
      }
      journal.run(hash, onglet, numLigne, id, 'cree');
    } else if (cleContact) {
      ficheSimulee.set(cleContact, categorie);
    }
  }
  return bilan;
}

function trouverFiche(tel, mail) {
  if (tel) {
    const f = db.prepare('SELECT * FROM courtage_fiches WHERE telephone_norm = ?').get(tel);
    if (f) return f;
  }
  if (mail) return db.prepare('SELECT * FROM courtage_fiches WHERE mail_norm = ?').get(mail) || null;
  return null;
}

// Complete uniquement les champs vides de la fiche existante.
function completerFiche(fiche, valeurs, dateContact) {
  const maj = {};
  const poser = (champ, valeur) => { if (valeur && !fiche[champ]) maj[champ] = valeur; };
  poser('prenom', val(valeurs, COL.prenom));
  poser('telephone', val(valeurs, COL.telephone));
  poser('telephone_norm', CI.normaliserTelephone(valeurs[COL.telephone]));
  poser('mail', val(valeurs, COL.mail));
  poser('mail_norm', CI.normaliserMail(valeurs[COL.mail]));
  poser('date_contact', dateContact);
  poser('capacite_emprunt', val(valeurs, COL.capacite_emprunt));
  poser('attribution_cr', val(valeurs, COL.attribution_cr));
  poser('reference_bien', val(valeurs, COL.reference_bien));
  poser('suivi_lead', val(valeurs, COL.suivi_lead));
  const champs = Object.keys(maj);
  if (!champs.length) return;
  const sql = 'UPDATE courtage_fiches SET ' + champs.map((c) => c + ' = ?').join(', ') + ", updated_at = datetime('now') WHERE id = ?";
  db.prepare(sql).run(...champs.map((c) => maj[c]), fiche.id);
}

// POST /import — Marine et admin. Mode simulation : aucun ecriture metier.
router.post('/import', importation, (req, res) => {
  const b = req.body || {};
  if (!Array.isArray(b.lignes)) return res.status(400).json({ error: 'Le tableau lignes est requis' });
  const simulation = !!b.simulation;
  const fichier = b.fichier ? String(b.fichier).slice(0, 255) : null;

  // En simulation, le client envoie plusieurs lots avec le meme session_id : on conserve
  // l'etat (contacts deja "crees", liste noire) pour ne pas compter deux fois un contact
  // present dans deux onglets/lots differents.
  const sessionId = simulation && b.session_id ? String(b.session_id).slice(0, 100) : null;

  const options = { ouisSeulement: !!b.ouis_seulement };

  let bilan;
  try {
    bilan = simulation
      ? traiterLignes(b.lignes, false, etatSimulation(sessionId), options)
      : db.transaction(() => traiterLignes(b.lignes, true, null, options))();
  } catch (e) {
    return res.status(500).json({ error: "Echec de l'import : " + e.message });
  }

  // Bilan trace meme en simulation (tracabilite, simulation=1).
  db.prepare(`INSERT INTO courtage_imports
    (user_id, fichier, simulation, lignes_lues, creees, doublons, exclues, blacklistees, ignorees, deja_importees, detail)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    req.user.id, fichier, simulation ? 1 : 0,
    bilan.lignes_lues, bilan.creees, bilan.doublons, bilan.exclues,
    bilan.blacklistees, bilan.ignorees, bilan.deja_importees,
    JSON.stringify(bilan.parCategorie)
  );

  res.json({ simulation, ...bilan });
});

// GET /imports — journal des 20 derniers imports (admin + courtage).
router.get('/imports', importation, (req, res) => {
  const rows = db.prepare(`SELECT i.*, u.nom AS user_nom, u.prenom AS user_prenom
    FROM courtage_imports i LEFT JOIN users u ON u.id = i.user_id
    ORDER BY i.created_at DESC, i.id DESC LIMIT 20`).all();
  res.json(rows);
});

module.exports = router;
