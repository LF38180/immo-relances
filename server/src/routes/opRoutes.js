// Opération anciens clients — espace cloisonné, comme le courtage.
//
// Lecture et écriture : rôle conseiller sur son seul portefeuille. Le manager
// et l'admin voient tout ; un manager porteur d'une agence ne voit que la
// sienne (cas de Saint-Égrève).
//
// Les règles d'appel (plages légales, plafond mensuel, opposition au
// démarchage) AVERTISSENT sans bloquer : les conseillers sont des
// professionnels qui en répondent. La route enregistre en revanche tout appel
// passé hors de ce cadre, pour que la trace existe.
const express = require('express');
const { db } = require('../database');
const { requireAuth, requireRole } = require('../auth');
const R = require('../utils/opRegles');
const S = require('../utils/opScripts');
const I = require('../utils/opImport');
const D = require('../utils/opDemo');
const { journaliser } = require('../utils/journal');
const M = require('../utils/opModelo');
const L = require('../utils/modeloLignes');

const router = express.Router();
router.use(requireAuth);

// 'agent' : le rôle historique des relances (Chrystelle). Un compte de ce rôle
// qui a des fiches à son nom participe à l'opération comme un conseiller —
// sans lui, elle arrivait sur l'accueil de l'opération et l'écran d'appel
// répondait 403.
const conseillerOuPlus = requireRole('conseiller', 'agent', 'manager', 'admin', 'courtage');
const pilotage = requireRole('manager', 'admin');

// --- Qui est l'utilisateur, et que voit-il ? -------------------------------
//
// Le jeton ne porte que l'email : l'attribution des fiches, elle, se fait sur
// « Prénom NOM ». On relit donc le compte pour reconstituer ce nom. Passer par
// l'email évite les pièges d'homonymie et de casse.
function identite(req) {
  const u = db.prepare('SELECT id, prenom, nom, role, agence FROM users WHERE id = ?').get(req.user.id);
  if (!u) return null;
  return {
    id: u.id,
    // Le compte dit « Marine Rosain », le fichier Modelo « Marine ROSAIN ».
    // Toute comparaison de nom se fait donc sans tenir compte de la casse ni
    // des espaces : sinon Marine ne voyait aucune de ses 31 fiches, et le
    // cloisonnement rendait le défaut invisible jusqu'au premier matin.
    nom_complet: `${u.prenom} ${u.nom}`.trim(),
    role: u.role,
    agence: u.agence || null,
    // Voit tout le monde : manager et admin. Un manager rattaché à une agence
    // est restreint à celle-ci.
    global: ['manager', 'admin'].includes(u.role),
  };
}

// Clause SQL restreignant ce qu'une personne a le droit de voir.
function perimetre(moi, prefixe = '') {
  const p = prefixe ? prefixe + '.' : '';
  // `sans_casse` (database.js) : casse, espaces de bord et accents ignorés.
  if (!moi.global) return { where: `sans_casse(${p}conseiller) = sans_casse(?)`, params: [moi.nom_complet] };
  // Un admin voit tout, même si son compte porte une agence : l'agence d'un
  // admin dit où il travaille, pas ce qu'il a le droit de voir.
  if (moi.role === 'admin') return { where: '1=1', params: [] };
  // Une majuscule ou un espace final saisi dans le formulaire admin rendait un
  // manager aveugle sur toutes ses fiches, sans erreur.
  if (moi.agence) return { where: `sans_casse(${p}agence) = sans_casse(?)`, params: [moi.agence] };
  return { where: '1=1', params: [] };
}

// Ce que la personne appelle elle-même, quel que soit son rôle.
function maFile(moi, prefixe = '') {
  const p = prefixe ? prefixe + '.' : '';
  return { where: `sans_casse(${p}conseiller) = sans_casse(?)`, params: [moi.nom_complet] };
}

// Cette fiche est-elle dans le périmètre de cette personne ?
//
// Les listes sont cloisonnées par `perimetre()`, mais les routes qui agissent
// sur une fiche par son identifiant ne l'étaient pas : un manager d'agence
// qui connaissait un id_modelo de l'autre agence pouvait l'exclure, la
// réattribuer, y enregistrer un appel. L'identifiant Modelo figure dans
// l'export du listing — il n'a rien de secret.
const memeAgence = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
function dansPerimetre(req, res, next) {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  if (moi.role === 'admin') return next();
  if (moi.global) {
    if (moi.agence && !memeAgence(c.agence, moi.agence))
      return res.status(403).json({ error: 'Ce contact est hors de votre agence' });
    return next();
  }
  if (!estSien(c, moi)) return res.status(403).json({ error: 'Ce contact ne vous est pas attribué' });
  next();
}

// Nombre d'appels passés ce mois civil à cette personne, toutes issues et tous
// conseillers confondus : c'est ce que plafonne la loi.
const appelsCeMois = db.prepare(
  "SELECT COUNT(*) n FROM op_appels WHERE id_modelo = ? AND strftime('%Y-%m', horodatage) = ?");
const compteurMois = (id, maintenant = new Date()) =>
  appelsCeMois.get(id, R.moisCourant(maintenant)).n;

const getContact = (id) => db.prepare('SELECT * FROM op_contacts WHERE id_modelo = ?').get(id);

// Cette fiche appartient-elle à cette personne ? Comparaison insensible à la
// casse : les noms viennent de deux sources qui ne les écrivent pas pareil.
const normNom = (x) => (x || '').trim().toLowerCase();
const estSien = (contact, moi) => normNom(contact.conseiller) === normNom(moi.nom_complet);

// --- Journal des attributions ----------------------------------------------
//
// Une ligne par mouvement de fiche entre conseillers. On n'écrit que si le
// conseiller change réellement : rejouer un lot ou resélectionner la même
// personne ne doit pas fabriquer de faux mouvements.
const insererAttribution = db.prepare(`INSERT INTO op_attributions
  (id_modelo, de, vers, par, user_id, source) VALUES (?,?,?,?,?,?)`);
function journalAttribution(idModelo, de, vers, moi, source) {
  if (normNom(de) === normNom(vers)) return;
  insererAttribution.run(idModelo, de || null, vers || null, moi?.nom_complet || null, moi?.id || null, source);
}
// Date de la dernière attribution effective (vers quelqu'un), pour la fiche
// et le listing. Le conseiller voit la date ; l'auteur reste au pilotage.
const SQL_ATTRIBUEE_LE = `(SELECT j.le FROM op_attributions j WHERE j.id_modelo = c.id_modelo
        AND j.vers IS NOT NULL ORDER BY j.le DESC, j.id DESC LIMIT 1)`;

// Enrichit une fiche de ce qui se calcule : état d'appelabilité, compteur,
// en-tête de script. Évite au client de refaire la règle — et de se tromper.
function enrichir(c, maintenant = new Date()) {
  if (!c) return null;
  const n = compteurMois(c.id_modelo, maintenant);
  const dernier = db.prepare(
    'SELECT issue, horodatage, conseiller, canal FROM op_appels WHERE id_modelo = ? ORDER BY horodatage DESC LIMIT 1').get(c.id_modelo);

  // L'historique, sous les mêmes noms que dans /file.
  //
  // L'écran d'appel affiche « N appels déjà passés · dernier le … par … », et
  // la dernière note. Il lit ces champs à plat ; `enrichir` ne renvoyait que
  // l'objet `dernier_appel`, sous d'autres noms. Résultat : une fiche ouverte
  // depuis la recherche, le listing ou le suivi n'affichait aucun historique —
  // l'agent décrochait en croyant que personne n'avait jamais appelé, alors
  // qu'un collègue avait peut-être laissé une note la veille. Le bloc entier
  // disparaissait sans erreur, `undefined > 0` étant faux.
  const total = db.prepare('SELECT COUNT(*) n FROM op_appels WHERE id_modelo = ?').get(c.id_modelo).n;
  const note = db.prepare(`SELECT notes FROM op_appels WHERE id_modelo = ?
    AND notes IS NOT NULL ORDER BY horodatage DESC LIMIT 1`).get(c.id_modelo);

  return {
    ...c,
    appels_ce_mois: n,
    avertissements: R.avertissementsAppel(c, n, maintenant),
    avertissements_mail: R.avertissementsMail(c),
    dernier_appel: dernier || null,
    appels_total: total,
    // L'heure du rappel convenu, pour que l'écran puisse l'afficher : sans
    // elle, une fiche « à rappeler jeudi 15h » resservie mardi se rappelait
    // à contretemps.
    rappel_le: dernier?.issue === 'A_RAPPELER'
      ? db.prepare('SELECT rappel_le FROM op_appels WHERE id_modelo = ? AND issue = ? ORDER BY horodatage DESC LIMIT 1')
          .get(c.id_modelo, 'A_RAPPELER')?.rappel_le || null
      : null,
    dernier_appel_le: dernier?.horodatage || null,
    dernier_par: dernier?.conseiller || null,
    attribuee_le: db.prepare(`SELECT le FROM op_attributions WHERE id_modelo = ?
      AND vers IS NOT NULL ORDER BY le DESC, id DESC LIMIT 1`).get(c.id_modelo)?.le || null,
    derniere_issue: dernier?.issue || null,
    dernier_canal: dernier?.canal || null,
    derniere_note: note?.notes || null,
    entete: S.enTete(c),
    resultat: db.prepare('SELECT * FROM op_resultats WHERE id_modelo = ?').get(c.id_modelo) || null,
  };
}

// --- Ai-je quelque chose à faire dans cette opération ? ---------------------
//
// Appelée au démarrage par toute personne connectée. Sert à décider si on lui
// montre l'écran de choix : quelqu'un qui n'a aucune fiche ne doit voir aucun
// changement.
router.get('/mon-acces', (req, res) => {
  const moi = identite(req);
  if (!moi) return res.json({ participe: false });
  const n = db.prepare('SELECT COUNT(*) n FROM op_contacts WHERE LOWER(TRIM(conseiller)) = LOWER(?)').get(moi.nom_complet).n;
  // Chiffres de la page d'accueil : ceux du conseiller connecté, recalculés à
  // chaque affichage.
  const { where, params } = perimetre(moi, 'c');
  const bilan = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM op_appels a WHERE a.id_modelo = c.id_modelo)
               THEN 1 ELSE 0 END) AS restants
    FROM op_contacts c WHERE ${where} AND c.a_dispatcher = 0`).get(...params);

  // Les quatre objectifs, au même rang. Calculés côté serveur pour qu'ils
  // survivent à un rechargement de page : un compteur qui repart à zéro à midi
  // ne mesure rien et décourage.
  const acquis = db.prepare(`
    SELECT
      SUM(CASE WHEN r.actualisation = 'ACCEPTEE' THEN 1 ELSE 0 END) AS estimations,
      SUM(CASE WHEN r.soiree = 1 THEN 1 ELSE 0 END)                 AS soiree,
      SUM(CASE WHEN r.panneau = 1 THEN 1 ELSE 0 END)                AS panneaux,
      SUM(CASE WHEN r.adresse_maj IS NOT NULL OR r.statut_actuel IS NOT NULL
                 OR r.projet IS NOT NULL OR r.toujours_proprietaire IS NOT NULL
                 OR r.situations IS NOT NULL OR r.projet_type IS NOT NULL OR r.investissement_locatif IS NOT NULL
                 OR r.fiche_confirmee = 1
               THEN 1 ELSE 0 END)                                   AS fiches_a_jour
    FROM op_resultats r JOIN op_contacts c ON c.id_modelo = r.id_modelo
    WHERE ${where}`).get(...params);

  const joints = db.prepare(`
    SELECT COUNT(DISTINCT a.id_modelo) n FROM op_appels a
    JOIN op_contacts c ON c.id_modelo = a.id_modelo
    WHERE ${where} AND a.issue = 'JOINT'`).get(...params).n;

  // Tout le portefeuille n'a pas reçu le courrier : celui de Céline a été
  // sorti de l'envoi, par choix. Un agent dans ce cas ne doit pas ouvrir sur
  // « vous avez reçu notre lettre » — on le lui dit dès l'accueil, calculé
  // plutôt qu'écrit en dur pour que la règle vaille pour qui que ce soit.
  const courrier = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN courrier_etat = 'NON_IMPRIME' THEN 1 ELSE 0 END) AS sans
    FROM op_contacts WHERE LOWER(TRIM(conseiller)) = LOWER(?)`).get(moi.nom_complet);
  const sansCourrier = courrier.total > 0 && courrier.sans === courrier.total;

  // Deux chiffres distincts, qu'on confondait : `fiches` est ce que la
  // personne a elle-même à appeler, `perimetre` est ce qu'elle supervise.
  // Un manager voyait « 748 fiches à appeler » au lieu de ses 51.
  res.json({
    participe: n > 0 || moi.global,
    fiches: n,
    perimetre: bilan.total || 0,
    pilote: moi.global,
    agence: moi.agence,
    sans_courrier: sansCourrier,
    // Le pont Modelo, sur l'accueil de l'admin : ce qui attend un report.
    // (Vu par l'administrateur seul.) Ce que le prochain fichier contiendra ;
    // à part, les fiches arrêtées qui attendent sa décision.
    modelo_a_reporter: moi.role === 'admin' ? M.apercu().fiches.length : null,
    // (Ce champ n'existe que dans la réponse de l'administrateur.)
    ...(moi.role === 'admin' ? { modelo_a_decider: M.apercu().arretees.length } : {}),
    bilan: {
      total: bilan.total || 0,
      restants: bilan.restants || 0,
      joints,
      estimations: acquis.estimations || 0,
      soiree: acquis.soiree || 0,
      panneaux: acquis.panneaux || 0,
      fiches_a_jour: acquis.fiches_a_jour || 0,
    },
  });
});

// --- Ce que je dois faire aujourd'hui --------------------------------------
//
// L'ordre est celui du contrat : les rappels dus d'abord (un rendez-vous
// téléphonique manqué annule le bénéfice de l'appel précédent), puis les
// objectifs « adresse » jamais appelés, puis le reste, puis les sans-réponse
// de plus de 48 h.
router.get('/file', conseillerOuPlus, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  // La file, c'est ce que la personne appelle elle-même : ses fiches, jamais
  // son périmètre. Un manager d'agence voyait les 300 fiches de Saint-Égrève
  // à la place de ses 67 ; un manager sans agence, les 779. Le périmètre
  // reste celui du suivi, du listing et de la répartition.
  const { where, params } = maFile(moi, 'c');

  const lignes = db.prepare(`
    SELECT c.*,
      ${SQL_ATTRIBUEE_LE} AS attribuee_le,
      (SELECT COUNT(*) FROM op_appels a
        WHERE a.id_modelo = c.id_modelo
          AND strftime('%Y-%m', a.horodatage) = ?)                         AS appels_ce_mois,
      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo)   AS appels_total,
      (SELECT MAX(a.horodatage) FROM op_appels a WHERE a.id_modelo = c.id_modelo) AS dernier_appel_le,
      (SELECT a.issue FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC LIMIT 1)                                AS derniere_issue,
      (SELECT a.canal FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC LIMIT 1)                                AS dernier_canal,
      (SELECT a.rappel_le FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.issue = 'A_RAPPELER' ORDER BY a.horodatage DESC LIMIT 1)     AS rappel_le,
      (SELECT a.conseiller FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC LIMIT 1)                                AS dernier_par,
      (SELECT a.notes FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.notes IS NOT NULL ORDER BY a.horodatage DESC LIMIT 1)        AS derniere_note,
      -- Sans-réponse d'affilée depuis la dernière autre issue : décide du
      -- délai de relance (48 h, puis 7 jours).
      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.issue IN ('PAS_DE_REPONSE','REPONDEUR')
        AND a.horodatage > COALESCE((SELECT MAX(b.horodatage) FROM op_appels b
          WHERE b.id_modelo = c.id_modelo
            AND b.issue NOT IN ('PAS_DE_REPONSE','REPONDEUR')), ''))      AS sans_reponse_de_suite
    FROM op_contacts c
    WHERE ${where}
      AND c.a_dispatcher = 0
      -- Les fiches à identité incertaine sortent de la file tant qu'un manager
      -- ne les a pas vérifiées : les appeler est le pire démarrage possible.
      -- Identité incertaine : hors de la file tant qu'un manager n'a pas
      -- tranché, et définitivement si elle a été écartée. L'opposition posée
      -- à l'écart ne faisait que la reléguer en fin de liste, numéro
      -- cliquable — l'inverse de ce que « écarter » promet.
      AND NOT (c.a_verifier = 1 AND (c.verifie IS NULL OR c.verifie = 'ECARTE'))
      -- Une file d'appels ne propose que des fiches appelables. Trente-neuf
      -- fiches n'ont aucun numéro : l'agent arrivait sur « Aucun numéro »,
      -- passait, et la retrouvait à la même place à chaque session. Elles
      -- restent au listing, comptées à part, pour qu'un manager cherche le
      -- numéro dans Modelo.
      AND (NULLIF(TRIM(COALESCE(c.tel_portable, '')), '') IS NOT NULL
        OR NULLIF(TRIM(COALESCE(c.tel_fixe, '')), '') IS NOT NULL)
    ORDER BY c.nom, c.prenom
  `).all(R.moisCourant(), ...params);

  // Même périmètre que la file : les fiches à vérifier sont comptées ailleurs.
  const sansTelephone = db.prepare(`
    SELECT COUNT(*) n FROM op_contacts c
    WHERE ${where} AND c.a_dispatcher = 0
      AND NOT (c.a_verifier = 1 AND (c.verifie IS NULL OR c.verifie = 'ECARTE'))
      AND NULLIF(TRIM(COALESCE(c.tel_portable, '')), '') IS NULL
      AND NULLIF(TRIM(COALESCE(c.tel_fixe, '')), '') IS NULL`).get(...params).n;

  const maintenant = new Date();

  // Les fiches signalées restent dans la file, en fin de liste : l'agent les
  // voit, avec leur avertissement, et décide. Un refus ferme ou un décès, en
  // revanche, clôt le dossier — ce n'est plus un avertissement, c'est une
  // conversation terminée.
  const ouverts = lignes.filter(l => !R.ISSUES_TERMINALES.has(l.derniere_issue));
  const plafonnes = ouverts.filter(l => l.appels_ce_mois >= R.PLAFOND_MENSUEL).length;
  const opposes = ouverts.filter(l => l.stop_telephone).length;

  // Par heure convenue, pas par ordre alphabétique : le rappel de 10h avant
  // celui de 11h30.
  const rappelsDus = ouverts.filter(l => l.derniere_issue === 'A_RAPPELER'
    && R.rappelDu(l.rappel_le, maintenant))
    .sort((x, y) => String(x.rappel_le).localeCompare(String(y.rappel_le)));
  const reste = ouverts.filter(l => !rappelsDus.includes(l));

  // Ordre alphabétique simple pour les fiches jamais appelées (arbitrage du
  // 20 octobre). Les fiches sans adresse valide n'ont aucune contrainte de
  // temps : les servir en premier faisait démarrer la journée par les appels
  // les plus difficiles, et donnait à croire que l'adresse était l'objectif.
  // Les fiches reçues aujourd'hui passent après celles qu'il avait déjà : il
  // finit son lot, puis enchaîne sur les nouvelles — qu'il repère à la ligne
  // « Fiche reçue dans votre file le… ». Avant, une fiche répartie à 14h se
  // glissait à sa place alphabétique, derrière lui, invisible jusqu'au soir.
  const jourLocal = (d) => d.toLocaleDateString('fr-CA');
  const aujourdhui = jourLocal(maintenant);
  const recueAujourdhui = (l) => !!l.attribuee_le
    && jourLocal(new Date(l.attribuee_le.replace(' ', 'T') + 'Z')) === aujourdhui;
  const neuves = reste.filter(l => !l.appels_total);
  const jamaisAppeles = [...neuves.filter(l => !recueAujourdhui(l)), ...neuves.filter(recueAujourdhui)];

  // Relance : 48 h après la dernière tentative. L'autre tranche horaire est
  // une priorité, plus un filtre : un agent qui n'appelle que le matin
  // n'aurait jamais revu ses sans-réponse du matin (Lilas, 13/11 : « vous
  // avez tout fini » alors que ses sans-réponse attendaient l'après-midi).
  // Puis 7 jours dès le deuxième sans-réponse d'affilée (règle du 18/11).
  const retourLe = (l) => {
    const dernier = R.depuisSqlite(l.dernier_appel_le);
    return dernier ? dernier.getTime() + R.delaiRelanceMs(l.sans_reponse_de_suite) : null;
  };
  const sansReponse = reste.filter(l => l.appels_total
    && R.SANS_REPONSE.includes(l.derniere_issue));
  const relancables = sansReponse.filter(l => {
    const retour = retourLe(l);
    return retour && retour <= maintenant.getTime();
  });
  const autreTranche = (l) => !R.memeTranche(R.depuisSqlite(l.dernier_appel_le), maintenant);
  const aRelancer = [...relancables.filter(autreTranche), ...relancables.filter(l => !autreTranche(l))];
  // Ceux qui attendent encore leurs 48 h : l'écran de fin dit quand ils
  // reviennent, pour qu'on ne croie pas qu'ils sont perdus.
  const enAttente = sansReponse.filter(l => !relancables.includes(l));
  const retours = enAttente.map(retourLe).filter(Boolean).sort((a, b) => a - b);
  const prochainRetour = retours.length ? new Date(retours[0]).toISOString() : null;

  // Les fiches à signalement grave passent en queue : on ne les cache pas,
  // mais on ne les met pas non plus sous la main en premier.
  const ordonnee = [...rappelsDus, ...jamaisAppeles, ...aRelancer];
  const signalee = (l) => l.stop_telephone || l.appels_ce_mois >= R.PLAFOND_MENSUEL;
  // Ce qui ne revient pas de lui-même : un joint (la conversation a eu lieu),
  // un faux numéro ou une erreur d'identité (fiche à corriger, pas à
  // rappeler). Un répondeur ou un sans-réponse d'hier n'est pas encore à
  // relancer : il reviendra à 48 h. Un rappel convenu attend son heure.
  // Le premier matin, un « filet » remettait tout cela en fin de file : les
  // agents retrouvaient leurs appels de la veille dans « À faire ».
  const deja = new Set(ordonnee.map(l => l.id_modelo));
  const autres = ouverts.filter(l => !deja.has(l.id_modelo));
  const complete = ordonnee;

  const file = [...complete.filter(l => !signalee(l)), ...complete.filter(signalee)]
    .map(l => ({
      ...l,
      entete: S.enTete(l),
      avertissements: R.avertissementsAppel(l, l.appels_ce_mois, maintenant),
      // L'alerte « adresse d'un conseiller » doit suivre la fiche partout :
      // elle se découvre au moment d'envoyer le courrier, pas avant.
      avertissements_mail: R.avertissementsMail(l),
    }));

  res.json({
    plage: R.plageAppelOk(maintenant),
    file,
    groupes: {
      rappels_dus: rappelsDus.length,
      jamais_appeles: jamaisAppeles.length,
      a_relancer: aRelancer.length,
      a_revoir: autres.length,
      sans_reponse_en_attente: enAttente.length,
    },
    prochain_retour: prochainRetour,
    compteurs: {
      sans_telephone: sansTelephone,
      portefeuille: lignes.length,
      plafonnes,
      opposes,
      clos: lignes.length - ouverts.length,
      restants: file.length,
    },
  });
});

// --- Rechercher quelqu'un pendant la session -------------------------------
//
// Un client rappelle : l'agent doit le retrouver sans quitter sa session. La
// recherche porte sur son propre portefeuille — et sur tout le fichier pour un
// manager, puisqu'un client peut tomber sur n'importe qui.
router.get('/recherche', conseillerOuPlus, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);

  const { where, params } = perimetre(moi, 'c');
  // Les numéros sont saisis avec des espaces, des points ou un indicatif : on
  // compare chiffre à chiffre plutôt que caractère à caractère.
  const chiffres = q.replace(/\D/g, '');
  const motif = `%${q.toLowerCase()}%`;

  const lignes = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND strftime('%Y-%m', a.horodatage) = ?) AS appels_ce_mois
    FROM op_contacts c
    WHERE ${where} AND (
      LOWER(c.nom) LIKE ? OR LOWER(c.prenom) LIKE ?
      OR LOWER(COALESCE(c.nom,'') || ' ' || COALESCE(c.prenom,'')) LIKE ?
      OR LOWER(COALESCE(c.email,'')) LIKE ?
      ${chiffres.length >= 4
        ? `OR REPLACE(REPLACE(REPLACE(COALESCE(c.tel_portable,''),' ',''),'.',''),'-','') LIKE '%${chiffres}%'
           OR REPLACE(REPLACE(REPLACE(COALESCE(c.tel_fixe,''),' ',''),'.',''),'-','') LIKE '%${chiffres}%'`
        : ''}
    )
    ORDER BY c.nom, c.prenom LIMIT 8
  `).all(R.moisCourant(), ...params, motif, motif, motif, motif);

  const maintenant = new Date();
  res.json(lignes.map(l => ({
    ...l,
    entete: S.enTete(l),
    avertissements: R.avertissementsAppel(l, l.appels_ce_mois, maintenant),
    avertissements_mail: R.avertissementsMail(l),
  })));
});

// --- Mes contacts : tout le portefeuille, appelé ou non ----------------------
//
// La file ne propose que ce qui reste à appeler. Une fois ses appels finis, un
// conseiller n'avait plus aucun chemin vers ses fiches : un client qui répond
// à son SMS trois jours plus tard, et il ne pouvait plus rien noter. Ici, toutes
// ses fiches, avec où elles en sont. Ses fiches à lui, jamais son périmètre.
router.get('/mes-contacts', conseillerOuPlus, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const { where, params } = maFile(moi, 'c');
  res.json(db.prepare(`
    SELECT c.id_modelo, c.civilite, c.nom, c.prenom, c.commune, c.tel_portable, c.tel_fixe,
      c.stop_telephone, c.npai,
      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo)          AS appels,
      (SELECT MAX(a.horodatage) FROM op_appels a WHERE a.id_modelo = c.id_modelo) AS dernier_le,
      (SELECT a.issue FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC, a.id DESC LIMIT 1)                            AS derniere_issue,
      (SELECT a.canal FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC, a.id DESC LIMIT 1)                            AS dernier_canal,
      r.actualisation, r.soiree, r.panneau
    FROM op_contacts c LEFT JOIN op_resultats r ON r.id_modelo = c.id_modelo
    WHERE ${where} AND c.a_dispatcher = 0
    ORDER BY c.nom, c.prenom`).all(...params));
});

// --- Une fiche --------------------------------------------------------------
// L'invitation à la soirée, pour l'écran d'appel : l'agent sait si le mail est
// parti (ou revenu en erreur) avant d'en parler. Lecture seule.
router.get('/contacts/:id/invitation-soiree', conseillerOuPlus, dansPerimetre, (req, res) => {
  res.json({ invitation: SO.pourFiche(req.params.id) });
});

// Le suivi complet d'une fiche, pour l'écran d'appel (26/11/2026) : tous les
// appels et SMS avec leur date, leur auteur, leur note, et l'invitation à la
// soirée. Avant, l'écran ne montrait que la dernière note. Lecture seule.
router.get('/contacts/:id/suivi', conseillerOuPlus, dansPerimetre, (req, res) => {
  const appels = db.prepare(`SELECT id, horodatage, conseiller, issue, canal, notes, sms_texte, rappel_le
    FROM op_appels WHERE id_modelo = ? ORDER BY horodatage DESC, id DESC`).all(String(req.params.id));
  res.json({ invitation: SO.pourFiche(req.params.id), reponses: SO.reponsesPourFiche(req.params.id), appels });
});

router.get('/contacts/:id', conseillerOuPlus, dansPerimetre, (req, res) => {
  const moi = identite(req);
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  if (!moi.global && !estSien(c, moi))
    return res.status(403).json({ error: 'Ce contact ne vous est pas attribué' });
  if (moi.global && moi.agence && c.agence !== moi.agence)
    return res.status(403).json({ error: 'Ce contact est hors de votre agence' });

  res.json({
    contact: enrichir(c),
    appels: db.prepare('SELECT * FROM op_appels WHERE id_modelo = ? ORDER BY horodatage DESC').all(c.id_modelo),
  });
});

// --- Enregistrer un appel ---------------------------------------------------
//
// L'appel n'est jamais refusé : c'est le conseiller qui décide. Mais s'il sort
// du cadre légal — hors plage, au-delà du plafond, ou vers une personne
// opposée — la raison est écrite sur la ligne d'appel.
// Écrire la saisie d'un appel sur une fiche.
//
// Extrait de la route PUT /resultat pour que l'enregistrement d'un appel
// puisse écrire les deux dans la MÊME transaction. Avant, l'écran envoyait
// deux requêtes : si la seconde échouait — une seconde de réseau perdue en
// mobilité suffit — l'appel était enregistré, la saisie de l'agent était
// perdue, et le message affiché disait « Enregistrement impossible ». L'agent
// recommençait, et créait un deuxième appel sur la même fiche.
//
// Ne fait rien et renvoie null si aucun champ connu n'est fourni.
// À appeler DANS une transaction : n'en ouvre pas elle-même.
function ecrireResultat(contact, corps, moi, appelId = null) {
  const fournis = CHAMPS_RESULTAT.filter(k => k in (corps || {}));
  if (!fournis.length) return null;

  // Quatre colonnes sont NOT NULL DEFAULT 0 : les vider veut dire « non »,
  // pas « inconnu ».
  //
  // À l'écran, re-cliquer un bouton déjà choisi le désélectionne et envoie
  // null — c'est le seul geste offert pour annuler un oui. La contrainte
  // SQLite refusait alors toute l'écriture, et l'agent perdait l'adresse, le
  // projet, la recommandation qu'il venait de recueillir au téléphone, avec
  // pour seul message « Enregistrement impossible ». Le cas se produit dès
  // qu'un client se ravise sur la soirée ou le panneau.
  const BOOLEENS_NON_NULS = ['soiree', 'panneau', 'courrier_renvoye', 'fiche_confirmee'];

  const valeurs = {};
  for (const k of fournis) {
    const v = corps[k] === '' ? null : corps[k];
    valeurs[k] = (v == null && BOOLEENS_NON_NULS.includes(k)) ? 0 : v;
  }
  // Situations à plusieurs, projet élargi : les colonnes historiques sont
  // recopiées quand la valeur y est admise, laissées telles quelles sinon —
  // un export qui lit encore statut_actuel et projet reste juste.
  const SITUATIONS = ['PROPRIETAIRE', 'LOCATAIRE', 'HEBERGE', 'BAILLEUR', 'AUTRE'];
  const PROJETS = ['VENTE', 'ACHAT', 'INVESTISSEMENT', 'MISE_EN_LOCATION', 'AUTRE', 'AUCUN'];
  if ('situations' in valeurs && valeurs.situations != null) {
    const liste = String(valeurs.situations).split(',').map(s => s.trim()).filter(s => SITUATIONS.includes(s));
    valeurs.situations = liste.length ? liste.join(',') : null;
    const ancienne = liste.find(s => ['PROPRIETAIRE', 'LOCATAIRE', 'HEBERGE'].includes(s));
    if (ancienne) valeurs.statut_actuel = ancienne;
  }
  if ('projet_type' in valeurs && valeurs.projet_type != null) {
    if (!PROJETS.includes(valeurs.projet_type)) valeurs.projet_type = null;
    else if (!['MISE_EN_LOCATION', 'AUTRE'].includes(valeurs.projet_type)) valeurs.projet = valeurs.projet_type;
  }
  if ('investissement_locatif' in valeurs && valeurs.investissement_locatif != null)
    valeurs.investissement_locatif = valeurs.investissement_locatif ? 1 : 0;
  // Le consentement est daté automatiquement : c'est la date qui lui donne sa
  // valeur, et un agent ne doit pas avoir à y penser.
  if (valeurs.consentement_tel != null && !valeurs.date_consentement)
    valeurs.date_consentement = new Date().toISOString();
  if (valeurs.courrier_renvoye && !valeurs.date_renvoi)
    valeurs.date_renvoi = new Date().toISOString().slice(0, 10);
  // « Rien n'a changé » se date aussi : c'est ce qui permet de dire qu'une
  // fiche a été vérifiée, et quand.
  if (valeurs.fiche_confirmee) valeurs.confirmee_le = new Date().toISOString().slice(0, 10);

  // L'appel qui produit cette saisie. Fourni directement quand les deux
  // s'écrivent ensemble ; sinon le dernier appel sur cette fiche.
  const id = appelId ?? db.prepare(`SELECT id FROM op_appels WHERE id_modelo = ?
    ORDER BY horodatage DESC, id DESC LIMIT 1`).get(contact.id_modelo)?.id ?? null;

  const avant = db.prepare('SELECT * FROM op_resultats WHERE id_modelo = ?').get(contact.id_modelo);
  const cles = Object.keys(valeurs);

  db.prepare(`
    INSERT INTO op_resultats (id_modelo, appel_id, saisi_par, ${cles.join(', ')})
    VALUES (@id_modelo, @appel_id, @saisi_par, ${cles.map(k => '@' + k).join(', ')})
    ON CONFLICT(id_modelo) DO UPDATE SET
      ${cles.map(k => `${k} = excluded.${k}`).join(', ')},
      appel_id = excluded.appel_id,
      saisi_par = excluded.saisi_par,
      updated_at = datetime('now')
  `).run({ id_modelo: contact.id_modelo, appel_id: id, saisi_par: moi.nom_complet, ...valeurs });

  // Journal : ce qui change, et par rapport à quoi. Une correction ne doit
  // pas effacer sans laisser de trace.
  const modifs = {};
  for (const k of cles) {
    const ancien = avant ? avant[k] : null;
    if (String(ancien ?? '') !== String(valeurs[k] ?? '')) modifs[k] = { avant: ancien, apres: valeurs[k] };
  }
  if (Object.keys(modifs).length) {
    db.prepare(`INSERT INTO op_resultats_journal (id_modelo, appel_id, auteur, champs)
      VALUES (?,?,?,?)`).run(contact.id_modelo, id, moi.nom_complet, JSON.stringify(modifs));
  }
  return cles;
}

router.post('/contacts/:id/appel', conseillerOuPlus, dansPerimetre, (req, res) => {
  const moi = identite(req);
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  if (!moi.global && !estSien(c, moi))
    return res.status(403).json({ error: 'Ce contact ne vous est pas attribué' });

  const b = req.body || {};
  // « SMS envoyé » : le conseiller a écrit au lieu de rappeler. Enregistré comme
  // une tentative sans réponse, canal SMS : la fiche revient d'elle-même à 48 h,
  // comme après un appel dans le vide, et la tentative compte dans le plafond
  // mensuel. Le texte est celui que le conseiller dit avoir envoyé, facultatif.
  const sms = String(b.issue || '').toUpperCase() === 'SMS';
  const smsTexte = sms ? (String(b.sms_texte || '').trim().slice(0, 1000) || null) : null;
  const issue = sms ? 'PAS_DE_REPONSE' : String(b.issue || '').toUpperCase();
  const ISSUES = ['JOINT', 'REPONDEUR', 'PAS_DE_REPONSE', 'FAUX_NUMERO', 'A_RAPPELER',
    'REFUS_FERME', 'ERREUR_IDENTITE', 'DECEDE'];
  if (!ISSUES.includes(issue)) return res.status(400).json({ error: 'Issue d\'appel inconnue' });

  // Un rappel sans créneau est un rappel qui n'aura pas lieu.
  if (issue === 'A_RAPPELER' && !b.rappel_le)
    return res.status(400).json({ error: 'Un rappel demande une date et une heure' });

  const maintenant = new Date();
  const av = R.avertissementsAppel(c, compteurMois(c.id_modelo, maintenant), maintenant);
  // Les plages horaires sont celles des appels : un SMS envoyé à midi n'est pas
  // hors cadre. L'opposition et le plafond, eux, valent pour les deux.
  const horsCadreDe = av.filter(a => a.niveau === 'grave' || (a.code === 'HORS_PLAGE' && !sms));
  const trace = horsCadreDe.length ? horsCadreDe.map(a => a.code).join(',') : null;

  // La saisie de l'agent voyage avec l'appel et s'écrit dans la même
  // transaction : soit les deux sont enregistrés, soit aucun des deux. Rien ne
  // peut plus se perdre entre les deux écritures.
  // Même clé déjà vue : la requête précédente avait abouti, seule sa réponse
  // s'était perdue. On renvoie l'existant sans rien réécrire.
  const cle = String(b.cle || '').trim().slice(0, 64) || null;
  if (cle) {
    const deja = db.prepare('SELECT hors_cadre FROM op_appels WHERE cle = ?').get(cle);
    if (deja) {
      return res.status(200).json({
        ok: true, deja: true, hors_cadre: deja.hors_cadre, champs_enregistres: null,
        contact: enrichir(getContact(c.id_modelo), maintenant),
      });
    }
  }

  let champsEcrits = null;

  const ecrire = db.transaction(() => {
    const r = db.prepare(`INSERT INTO op_appels (id_modelo, conseiller, user_id, issue, rappel_le, duree_sec, notes, hors_cadre, cle, canal, sms_texte)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      c.id_modelo, moi.nom_complet, moi.id, issue,
      issue === 'A_RAPPELER' ? b.rappel_le : null,
      // Pas de durée pour un SMS : la durée moyenne des appels sert de signal au manager.
      sms ? null : (b.duree_sec || null), (b.notes || '').trim() || null, trace, cle,
      sms ? 'SMS' : null, smsTexte);

    if (b.resultat) champsEcrits = ecrireResultat(c, b.resultat, moi, r.lastInsertRowid);

    // Un refus ferme vaut opposition : journal inaltérable, et retrait de
    // toutes les files, celle-ci comme les suivantes.
    if (issue === R.ISSUE_OPPOSITION) {
      db.prepare(`INSERT INTO op_journal_opposition (id_modelo, canal, origine, agent, nom, prenom, telephone)
        VALUES (?, 'TELEPHONE', 'APPEL', ?, ?, ?, ?)`).run(
        c.id_modelo, moi.nom_complet, c.nom, c.prenom, c.tel_portable || c.tel_fixe);
      db.prepare("UPDATE op_contacts SET stop_telephone = 1, updated_at = datetime('now') WHERE id_modelo = ?")
        .run(c.id_modelo);
    }
  });
  ecrire();

  res.status(201).json({
    ok: true,
    hors_cadre: trace,
    // Ce qui a réellement été écrit : l'écran l'annonce à l'agent plutôt que
    // de le lui faire croire.
    champs_enregistres: champsEcrits,
    contact: enrichir(getContact(c.id_modelo), maintenant),
  });
});

// --- Ce qu'on a recueilli ---------------------------------------------------
const CHAMPS_RESULTAT = [
  'adresse_maj', 'complement_maj', 'code_postal_maj', 'commune_maj', 'email_maj',
  'courrier_renvoye', 'date_renvoi', 'npai', 'fiche_confirmee', 'toujours_proprietaire', 'revendu_quand',
  'revendu_par_qui', 'statut_actuel', 'projet', 'projet_echeance',
  'situations', 'projet_type', 'investissement_locatif', 'situation_autre', 'projet_autre',
  'tel_portable_maj', 'tel_fixe_maj',
  'actualisation', 'date_rdv', 'soiree', 'panneau',
  'recommandation_nom', 'recommandation_tel', 'recommandation_email',
  'recommandation_motif', 'recommandation_mode', 'consentement_tel', 'date_consentement',
];

router.put('/contacts/:id/resultat', conseillerOuPlus, dansPerimetre, (req, res) => {
  const moi = identite(req);
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  if (!moi.global && !estSien(c, moi))
    return res.status(403).json({ error: 'Ce contact ne vous est pas attribué' });

  const b = req.body || {};
  if (!CHAMPS_RESULTAT.some(k => k in b)) return res.status(400).json({ error: 'Rien à enregistrer' });

  db.transaction(() => ecrireResultat(c, b, moi))();

  res.json({ ok: true, resultat: db.prepare('SELECT * FROM op_resultats WHERE id_modelo = ?').get(c.id_modelo) });
});

// Rattacher une fiche à l'agence de son conseiller.
//
// Sert aux cas où l'agence venue de Modelo ne correspond plus à qui travaille
// la fiche — le manager d'agence ne verrait alors jamais ce que son conseiller
// y fait.
router.post('/contacts/:id/agence', pilotage, dansPerimetre, (req, res) => {
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });

  // Sans agence fournie, on prend celle du conseiller qui suit la fiche.
  let agence = typeof req.body?.agence === 'string' ? req.body.agence.trim() : null;
  if (!agence && c.conseiller) {
    const u = db.prepare(
      "SELECT agence FROM users WHERE LOWER(TRIM(prenom || ' ' || nom)) = LOWER(?)").get(c.conseiller);
    agence = u?.agence || null;
  }
  if (!agence) return res.status(400).json({ error: 'Aucune agence à appliquer' });

  db.prepare("UPDATE op_contacts SET agence = ?, updated_at = datetime('now') WHERE id_modelo = ?")
    .run(agence, c.id_modelo);
  journaliser(identite(req), 'AGENCE', { id_modelo: c.id_modelo, details: { avant: c.agence, apres: agence } });
  res.json({ ok: true, avant: c.agence, apres: agence });
});

// --- Les fiches à vérifier avant d'appeler ---------------------------------
//
// 46 contacts dont on n'est pas certain qu'ils aient vendu chez nous : appariés
// sur un seul mot du nom, ou sans correspondance au registre des 663 ventes.
// Le champ `partie_au_registre` porte le nom exact tel qu'il y figure — c'est
// lui qui permet de trancher, à l'œil, sans appeler.
router.get('/a-verifier', pilotage, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const { where, params } = perimetre(moi, 'c');
  const lignes = db.prepare(`
    SELECT c.id_modelo, c.civilite, c.nom, c.prenom, c.commune, c.conseiller,
           c.partie_au_registre, c.bien_concerne, c.courrier_motif, c.script, c.a_verifier,
           c.tel_portable, c.tel_fixe, c.verifie, c.verifie_par, c.verifie_motif, c.courrier_etat
    FROM op_contacts c
    WHERE ${where} AND c.a_verifier = 1
    ORDER BY c.verifie IS NOT NULL, c.nom`).all(...params);
  res.json({
    lignes,
    restantes: lignes.filter(l => !l.verifie).length,
  });
});

// Trancher : « c'est bien la bonne personne », « ce n'est pas elle », ou
// « ce n'est pas celle du registre, mais c'est un vrai client, on la garde »
// (deux appartements vendus dans le même immeuble, un homonyme qui a bien
// vendu chez nous). GARDEE entre dans la file comme CONFIRME ; la seule
// différence est que le nom du registre ne s'affiche plus sur sa fiche, il
// désigne quelqu'un d'autre.
router.post('/contacts/:id/verifier', pilotage, dansPerimetre, (req, res) => {
  const moi = identite(req);
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });

  const verdict = req.body?.verdict;
  if (!['CONFIRME', 'ECARTE', 'GARDEE'].includes(verdict))
    return res.status(400).json({ error: 'Verdict attendu : CONFIRME, GARDEE ou ECARTE' });

  db.transaction(() => {
    db.prepare(`UPDATE op_contacts SET verifie = ?, verifie_par = ?, updated_at = datetime('now')
      WHERE id_modelo = ?`).run(verdict, moi.nom_complet, c.id_modelo);

    // Écartée : on ne l'appellera pas. On la sort de toute file en posant
    // l'opposition, et on trace pourquoi.
    if (verdict === 'ECARTE') {
      db.prepare(`INSERT INTO op_journal_opposition (id_modelo, canal, origine, agent, nom, prenom, telephone)
        VALUES (?, 'TELEPHONE', 'IDENTITE_NON_ETABLIE', ?, ?, ?, ?)`)
        .run(c.id_modelo, moi.nom_complet, c.nom, c.prenom, c.tel_portable || c.tel_fixe);
      db.prepare("UPDATE op_contacts SET stop_telephone = 1 WHERE id_modelo = ?").run(c.id_modelo);
    }
  })();

  journaliser(moi, 'VERIFICATION', { id_modelo: c.id_modelo, details: { verdict, registre: c.partie_au_registre } });
  res.json({ ok: true, verdict });
});

// --- Trancher un lot d'identités d'un coup -------------------------------------
//
// Après une vérification faite dans Modelo, le pilote arrive avec une liste de
// décisions. Deux gestes seulement :
//   CONFIRMER : c'est bien la personne ; elle entre dans la file. En option, un
//               autre conseiller, un autre bien à afficher, un point d'attention,
//               et le passage au script « courrier non envoyé » (1 -> 2, 3 -> 4).
//   SORTIR    : le rattachement à une vente n'est pas établi. La fiche quitte les
//               files avec son motif. AUCUNE opposition n'est posée : la personne
//               n'a rien refusé, elle reste appelable par les autres missions.
// `simulation` (par défaut) : dit ce qui serait fait, n'écrit rien.
router.post('/a-verifier/lot', pilotage, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes.slice(0, 500) : [];
  if (!lignes.length) return res.status(400).json({ error: 'Aucune ligne' });
  const simulation = req.body?.simulation !== false;
  const sansCourrier = req.body?.sans_courrier === true;
  const motifSortie = String(req.body?.motif || '').trim();
  const compteActif = db.prepare("SELECT prenom || ' ' || nom AS nom, agence FROM users WHERE LOWER(TRIM(prenom || ' ' || nom)) = LOWER(?) AND actif = 1");
  const vus = new Set();
  const resultats = [];
  const ecritures = [];

  for (const l of lignes) {
    const id = String(l.id_modelo || '').trim();
    const decision = String(l.decision || '').trim().toUpperCase();
    const r = { id_modelo: id, decision, changements: [], erreur: null };
    resultats.push(r);
    if (!id) { r.erreur = 'identifiant vide'; continue; }
    if (vus.has(id)) { r.erreur = 'identifiant en double dans la liste'; continue; }
    vus.add(id);
    const c = getContact(id);
    if (!c) { r.erreur = 'fiche inconnue dans l’opération'; continue; }
    r.nom = [c.prenom, c.nom].filter(Boolean).join(' ');
    if (moi.role !== 'admin' && moi.agence && !memeAgence(c.agence, moi.agence)) { r.erreur = 'hors de votre agence'; continue; }
    if (!c.a_verifier) { r.erreur = 'cette fiche n’était pas « à vérifier »'; continue; }
    if (!['CONFIRMER', 'SORTIR'].includes(decision)) { r.erreur = 'décision attendue : confirmer ou sortir'; continue; }
    const champs = {};
    if (decision === 'SORTIR') {
      if (!motifSortie) { r.erreur = 'motif de sortie manquant'; continue; }
      if (c.verifie === 'ECARTE') { r.changements.push('déjà hors des files'); if (!c.verifie_motif) champs.verifie_motif = motifSortie; }
      else { champs.verifie = 'ECARTE'; champs.verifie_motif = motifSortie; r.changements.push(`sortie de l’opération${c.verifie ? ` (était ${c.verifie.toLowerCase()})` : ''}, sans opposition`); }
    } else {
      if (c.verifie !== 'CONFIRME') { champs.verifie = 'CONFIRME'; champs.verifie_motif = null; r.changements.push(c.verifie ? `confirmée (était ${c.verifie.toLowerCase()})` : 'confirmée'); }
      else r.changements.push('déjà confirmée');
      const vers = String(l.conseiller || '').trim();
      if (vers && normNom(vers) !== normNom(c.conseiller)) {
        const compte = compteActif.get(vers);
        if (!compte) { r.erreur = `${vers} n’a pas de compte actif`; continue; }
        champs.conseiller = compte.nom; champs.a_dispatcher = 0;
        if (compte.agence) champs.agence = compte.agence;
        r.changements.push(`conseiller : ${c.conseiller || 'personne'} → ${compte.nom}`);
      }
      const bien = String(l.bien || '').trim();
      if (bien && bien !== (c.bien_concerne || '')) { champs.bien_concerne = bien.slice(0, 300); r.changements.push('bien à afficher modifié'); }
      const attention = String(l.attention || '').trim();
      if (attention && attention !== (c.point_attention || '')) { champs.point_attention = attention.slice(0, 300); r.changements.push('point d’attention ajouté'); }
      // Ils n'ont pas reçu le courrier : le script et la ligne de contexte doivent le dire.
      if (sansCourrier) {
        const script = { 1: 2, 3: 4 }[c.script];
        if (script) { champs.script = script; r.changements.push(`script ${c.script} → ${script} (courrier non envoyé)`); }
        if (c.courrier_etat === 'ENVOYE' || c.courrier_etat === 'A_TRANCHER') { champs.courrier_etat = 'NON_IMPRIME'; r.changements.push('courrier noté « non envoyé »'); }
      }
      if (!String(c.tel_portable || '').trim() && !String(c.tel_fixe || '').trim()) r.changements.push('attention : aucun numéro, elle restera hors de la file');
    }
    if (Object.keys(champs).length) ecritures.push({ c, champs, r });
  }

  const erreurs = resultats.filter(r => r.erreur).length;
  if (!simulation && !erreurs) {
    db.transaction(() => {
      for (const { c, champs } of ecritures) {
        const cles = Object.keys(champs);
        db.prepare(`UPDATE op_contacts SET ${cles.map(k => `${k} = @${k}`).join(', ')}, verifie_par = @par,
          updated_at = datetime('now') WHERE id_modelo = @id`).run({ ...champs, par: moi.nom_complet, id: c.id_modelo });
        if (champs.conseiller !== undefined) journalAttribution(c.id_modelo, c.conseiller, champs.conseiller, moi, 'CORRECTION');
      }
    })();
    for (const { c, champs, r } of ecritures) {
      journaliser(moi, 'VERIFICATION', { id_modelo: c.id_modelo, details: { verdict: champs.verifie || c.verifie, lot: true, motif: champs.verifie_motif || null, changements: r.changements } });
    }
  }
  res.json({ ok: true, simulation, applique: !simulation && !erreurs, lignes: resultats.length, erreurs,
    confirmees: resultats.filter(r => !r.erreur && r.decision === 'CONFIRMER').length,
    sorties: resultats.filter(r => !r.erreur && r.decision === 'SORTIR').length, resultats });
});

// --- Démonstration -----------------------------------------------------
//
// Montrer les quatre scripts devant quinze personnes sans toucher aux vraies
// fiches. Réservé au compte qui anime la présentation : un onglet de plus sur
// les écrans de tout le monde serait un onglet de trop.
const ANIMATEUR = 'performance@lequai-immobilier.com';
const estAnimateur = (req) => (req.user?.email || '').toLowerCase() === ANIMATEUR;

router.get('/demo', requireRole('admin'), (req, res) => {
  if (!estAnimateur(req)) return res.status(403).json({ error: 'Réservé à l\'animateur' });
  const moi = identite(req);
  const fiches = D.fichesDemo(moi?.nom_complet || 'Démonstration', moi?.agence || null)
    .map(c => ({ ...c, entete: S.enTete(c), avertissements: [] }));
  res.json({ demo: true, total: fiches.length, fiches });
});

// Effacer un appel enregistré par erreur.
//
// Un agent qui clique deux fois, un test de charge laissé en base : la trace
// est fausse et elle fausse les compteurs. On la retire, mais on garde qui l'a
// retirée et quand — effacer sans trace serait pire que la trace elle-même.
router.delete('/appels/:id', requireRole('admin'), (req, res) => {
  const moi = identite(req);
  const appel = db.prepare('SELECT * FROM op_appels WHERE id = ?').get(req.params.id);
  if (!appel) return res.status(404).json({ error: 'Appel introuvable' });

  db.transaction(() => {
    db.prepare(`INSERT INTO op_resultats_journal (id_modelo, appel_id, auteur, champs)
      VALUES (?, ?, ?, ?)`)
      .run(appel.id_modelo, appel.id, moi?.nom_complet || req.user.email,
           JSON.stringify({ efface: appel }));
    db.prepare('DELETE FROM op_appels WHERE id = ?').run(req.params.id);
  })();

  journaliser(moi, 'APPEL_EFFACE', { id_modelo: appel.id_modelo, details: { appel_id: appel.id, issue: appel.issue, conseiller: appel.conseiller, le: appel.horodatage } });
  res.json({ ok: true, efface: appel.id, contact: appel.id_modelo });
});

// --- Corriger l'attribution d'une fiche ------------------------------------
//
// Sert aux écarts constatés avec Modelo : un conseiller qui n'est pas le bon,
// un conseiller précédent inconnu de l'application, une fiche à renvoyer au
// pot commun. Le script n'est jamais recalculé — il dépend de données Modelo
// que l'application n'a pas — mais il peut être corrigé explicitement.
router.put('/contacts/:id/attribution', pilotage, dansPerimetre, (req, res) => {
  const moi = identite(req);
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });

  const b = req.body || {};
  const champs = {};

  // Attribuer, ou renvoyer au pot commun avec la chaîne vide.
  if (b.conseiller !== undefined) {
    const vers = String(b.conseiller).trim();
    if (vers) {
      const compte = db.prepare(
        "SELECT agence FROM users WHERE LOWER(TRIM(prenom || ' ' || nom)) = LOWER(?) AND actif = 1").get(vers);
      if (!compte) return res.status(400).json({ error: `${vers} n'a pas de compte actif` });
      champs.conseiller = vers;
      champs.a_dispatcher = 0;
      if (compte.agence) champs.agence = compte.agence;
    } else {
      champs.conseiller = null;
      champs.a_dispatcher = 1;
    }
  }

  // Le conseiller précédent décide de ce que l'agent prononce à l'ouverture.
  if (b.conseiller_precedent !== undefined) {
    const prec = String(b.conseiller_precedent).trim();
    champs.conseiller_precedent = prec || null;
    // Le prénom à dire en découle, sauf s'il est fourni explicitement.
    if (b.prenom_a_dire === undefined) {
      champs.prenom_a_dire = prec ? prec.split(/\s+/)[0] : null;
    }
  }
  if (b.prenom_a_dire !== undefined) champs.prenom_a_dire = String(b.prenom_a_dire).trim() || null;

  if (b.dossier_repris !== undefined) champs.dossier_repris = b.dossier_repris ? 1 : 0;
  if (b.script !== undefined) {
    const sc = parseInt(b.script, 10);
    if (!(sc >= 1 && sc <= 4)) return res.status(400).json({ error: 'Script attendu entre 1 et 4' });
    champs.script = sc;
  }
  if (b.point_attention !== undefined) champs.point_attention = String(b.point_attention).trim() || null;
  if (b.suggestion_base !== undefined) champs.suggestion_base = String(b.suggestion_base).trim() || null;
  if (b.situation !== undefined) champs.situation = String(b.situation).trim() || null;
  if (b.stop_telephone !== undefined) champs.stop_telephone = b.stop_telephone ? 1 : 0;
  if (b.email !== undefined) champs.email = String(b.email).trim() || null;
  if (b.email_valide !== undefined) champs.email_valide = b.email_valide ? 1 : 0;
  if (b.fiche_a_corriger !== undefined) champs.fiche_a_corriger = b.fiche_a_corriger ? 1 : 0;

  const cles = Object.keys(champs);
  if (!cles.length) return res.status(400).json({ error: 'Rien à corriger' });

  db.transaction(() => {
    db.prepare(`UPDATE op_contacts SET ${cles.map(k => `${k} = @${k}`).join(', ')},
      updated_at = datetime('now') WHERE id_modelo = @id`).run({ ...champs, id: c.id_modelo });
    if (b.conseiller !== undefined) journalAttribution(c.id_modelo, c.conseiller, champs.conseiller, moi, 'CORRECTION');
  })();

  res.json({ ok: true, avant: c, apres: getContact(c.id_modelo), champs: cles });
});

// Sortir une fiche de l'opération : elle rejoint la liste noire avec son motif.
router.post('/contacts/:id/exclure', pilotage, dansPerimetre, (req, res) => {
  const moi = identite(req);
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ error: 'Un motif est requis' });

  db.transaction(() => {
    db.prepare(`INSERT INTO op_exclus (id_modelo, nom, prenom, motif, conseiller)
      VALUES (?,?,?,?,?)
      ON CONFLICT(id_modelo) DO UPDATE SET motif = excluded.motif`)
      .run(c.id_modelo, c.nom, c.prenom, motif, c.conseiller);
    db.prepare('DELETE FROM op_contacts WHERE id_modelo = ?').run(c.id_modelo);
  })();

  journaliser(moi, 'EXCLUSION', { id_modelo: c.id_modelo, details: { motif, nom: c.nom, prenom: c.prenom, conseiller: c.conseiller } });
  res.json({ ok: true, exclu: c.id_modelo, motif });
});

// --- NPAI : le courrier est revenu ----------------------------------------
//
// Saisi par le manager au fil des retours. Bascule la fiche en objectif
// adresse : on sait désormais que l'adresse est fausse, et c'est elle qu'il
// faut récupérer au téléphone.
//
// La fiche ne change pas de place dans la file : les fiches sans adresse
// valide sont servies dans l'ordre alphabétique comme les autres (arbitrage du
// 20 octobre, voir le tri de /file). Les remonter ferait démarrer la journée
// par les appels les plus difficiles.
router.post('/contacts/:id/npai', pilotage, dansPerimetre, (req, res) => {
  const c = getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Contact introuvable' });
  const npai = req.body?.npai !== false;

  db.transaction(() => {
    db.prepare(`
      INSERT INTO op_resultats (id_modelo, npai, npai_le)
      VALUES (?, ?, ?)
      ON CONFLICT(id_modelo) DO UPDATE SET npai = excluded.npai, npai_le = excluded.npai_le,
        updated_at = datetime('now')`)
      .run(c.id_modelo, npai ? 1 : 0, npai ? new Date().toISOString().slice(0, 10) : null);

    // L'objectif de l'appel change : ce n'est plus l'actualisation, c'est
    // l'adresse. Le drapeau est recopié sur la fiche pour que l'écran d'appel
    // l'annonce — sans quoi le script continuerait de promettre un courrier
    // bien reçu. Un décochage rend la fiche à son état normal, mais ne
    // rétablit pas adresse_fiable : le pli est revenu, l'adresse reste
    // douteuse jusqu'à vérification au téléphone.
    if (npai) {
      db.prepare(`UPDATE op_contacts
        SET npai = 1, adresse_fiable = 0, updated_at = datetime('now')
        WHERE id_modelo = ?`).run(c.id_modelo);
    } else {
      db.prepare(`UPDATE op_contacts
        SET npai = 0, updated_at = datetime('now')
        WHERE id_modelo = ?`).run(c.id_modelo);
    }
  })();

  journaliser(identite(req), 'NPAI', { id_modelo: c.id_modelo, details: { npai } });
  res.json({ ok: true, contact: enrichir(getContact(c.id_modelo)) });
});

// --- La liste des courriers revenus ----------------------------------------
//
// Compter ne suffit pas : il faut pouvoir ouvrir les fiches. Un NPAI chez un
// conseiller qui a fini sa liste est une fiche à rappeler pour l'adresse ;
// quarante NPAI non répartis sont un problème de dispatch.
router.get('/npai', pilotage, (req, res) => {
  const moi = identite(req);
  const { where, params } = perimetre(moi, 'c');

  const lignes = db.prepare(`
    SELECT c.id_modelo, c.civilite, c.nom, c.prenom, c.commune, c.conseiller,
      c.script, c.courrier_etat, c.a_dispatcher, c.adresse, c.code_postal,
      c.tel_portable, c.tel_fixe, c.bien_type, c.bien_commune,
      r.npai_le,
      r.adresse_maj, r.commune_maj,
      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo) AS appels,
      (SELECT a.issue FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC LIMIT 1)                              AS derniere_issue
    FROM op_contacts c
    LEFT JOIN op_resultats r ON r.id_modelo = c.id_modelo
    WHERE ${where} AND c.npai = 1
    ORDER BY r.npai_le DESC, c.conseiller, c.nom, c.prenom`).all(...params);

  res.json({
    total: lignes.length,
    // L'adresse récupérée au téléphone est l'issue de ces fiches : la compter
    // dit où en est le rattrapage.
    adresse_recuperee: lignes.filter(l => l.adresse_maj).length,
    a_dispatcher: lignes.filter(l => l.a_dispatcher === 1).length,
    lignes,
  });
});

// Récapitulatif des appels passés, pour la réunion ou le suivi personnel.
// Un conseiller voit les siens, un manager ceux de son périmètre.
router.get('/recap', conseillerOuPlus, (req, res) => {
  const moi = identite(req);
  const { where, params } = perimetre(moi, 'c');
  const depuis = String(req.query.depuis || '').trim() || null;

  const lignes = db.prepare(`
    SELECT a.id, a.horodatage, a.issue, a.notes, a.rappel_le, a.hors_cadre, a.conseiller, a.canal, a.sms_texte,
      c.id_modelo, c.civilite, c.nom, c.prenom, c.commune, c.script,
      c.tel_portable, c.tel_fixe, c.email,
      r.adresse_maj, r.code_postal_maj, r.commune_maj, r.actualisation, r.date_rdv,
      r.soiree, r.panneau, r.projet, r.projet_echeance,
      r.recommandation_nom, r.recommandation_tel, r.recommandation_motif,
      r.courrier_renvoye, r.toujours_proprietaire,
      r.situations, r.projet_type, r.investissement_locatif, r.situation_autre, r.projet_autre
    FROM op_appels a
    JOIN op_contacts c ON c.id_modelo = a.id_modelo
    LEFT JOIN op_resultats r ON r.id_modelo = a.id_modelo
    WHERE ${where} ${depuis ? "AND date(a.horodatage) >= date(?)" : ''}
    ORDER BY a.horodatage DESC
  `).all(...params, ...(depuis ? [depuis] : []));

  res.json({ appels: lignes, total: lignes.length });
});

// --- Dispatch des orphelins (pilotage) --------------------------------------
router.get('/dispatch', pilotage, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });

  // Un manager d'agence ne répartit que les fiches de son agence : il voyait
  // les 340 des deux agences, alors que son pilotage était bien restreint.
  const { where, params } = perimetre(moi, 'c');
  const lignes = db.prepare(`
    SELECT c.id_modelo, c.nom, c.prenom, c.commune, c.code_postal, c.courrier_etat, c.script,
           c.bien_concerne, c.situation, c.suggestion_conseiller, c.suggestion_base,
           c.conseiller_precedent, c.point_attention, c.agence,
           -- De quoi filtrer : qui suivait, où est le bien, et de quel type.
           c.bien_type, c.bien_commune
    FROM op_contacts c WHERE ${where} AND c.a_dispatcher = 1
    ORDER BY c.suggestion_base, c.conseiller_precedent, c.nom`).all(...params);

  // Le compteur du contrat : ce que chacun a, ce qu'il recevrait si on suivait
  // toutes les suggestions. La règle géographique indique, elle n'arbitre pas
  // la charge — Tara couvre Grenoble et récupérerait 109 fiches de plus.
  const charge = db.prepare(`
    SELECT c.conseiller AS nom, COUNT(*) n FROM op_contacts c
    WHERE ${where} AND c.a_dispatcher = 0 AND c.conseiller IS NOT NULL
    GROUP BY c.conseiller`).all(...params);
  const suggere = db.prepare(`
    SELECT c.suggestion_conseiller AS nom, COUNT(*) n FROM op_contacts c
    WHERE ${where} AND c.a_dispatcher = 1 AND c.suggestion_conseiller IS NOT NULL
    GROUP BY c.suggestion_conseiller`).all(...params);

  // Tous les comptes qui peuvent recevoir des fiches, même sans fiche encore :
  // un conseiller ajouté le premier jour n'apparaissait nulle part dans la
  // liste des destinataires, et on ne pouvait rien lui répartir.
  const comptes = db.prepare(`
    SELECT TRIM(prenom || ' ' || nom) AS nom FROM users
    WHERE actif = 1 AND role IN ('conseiller', 'agent', 'manager', 'admin')
    ${moi.role === 'manager' && moi.agence ? 'AND (agence = ? OR agence IS NULL)' : ''}
    ORDER BY prenom`).all(...(moi.role === 'manager' && moi.agence ? [moi.agence] : []));
  const parNom = {};
  comptes.forEach(u => { parNom[u.nom] = { nom: u.nom, actuel: 0, suggere: 0 }; });
  charge.forEach(c => { parNom[c.nom] = { nom: c.nom, actuel: c.n, suggere: 0 }; });
  suggere.forEach(s => { (parNom[s.nom] = parNom[s.nom] || { nom: s.nom, actuel: 0, suggere: 0 }).suggere = s.n; });
  const compteur = Object.values(parNom)
    .map(x => ({ ...x, total_si_suivi: x.actuel + x.suggere }))
    .sort((a, b) => b.total_si_suivi - a.total_si_suivi);

  res.json({ a_dispatcher: lignes.length, lignes, compteur });
});

// --- Journal des attributions : synthèse et détail --------------------------
//
// Sans `jour` : un bloc par jour (total, par conseiller, par auteur). Avec
// `jour=AAAA-MM-JJ` : les mouvements nominatifs de ce jour. Le périmètre est
// celui des fiches (agence actuelle) : un manager d'agence lit les mouvements
// des fiches qui sont chez lui aujourd'hui.
router.get('/attributions', pilotage, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const { where, params } = perimetre(moi, 'c');
  const base = `FROM op_attributions j JOIN op_contacts c ON c.id_modelo = j.id_modelo WHERE ${where}`;

  const jour = String(req.query.jour || '').trim();
  if (jour) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(jour)) return res.status(400).json({ error: 'Jour attendu AAAA-MM-JJ' });
    const lignes = db.prepare(`
      SELECT j.id, j.id_modelo, c.nom, c.prenom, c.commune, j.de, j.vers, j.par, j.source, j.reprise, j.le
      ${base} AND date(j.le, 'localtime') = ?
      ORDER BY j.vers, c.nom, c.prenom`).all(...params, jour);
    return res.json({ jour, lignes });
  }

  // Un mouvement compte pour celui qui reçoit (attribuée, ou réattribuée si
  // elle venait de quelqu'un par correction) et pour celui qui perd (retirée,
  // corrections seulement : une répartition d'orpheline ne « retire » rien).
  const lignes = db.prepare(`
    SELECT date(j.le, 'localtime') AS le, j.de, j.vers, j.par, j.source, j.reprise
    ${base} ORDER BY j.le DESC`).all(...params);
  const jours = new Map();
  for (const l of lignes) {
    const j = jours.get(l.le) || { le: l.le, total: 0, reprise: 0, par_conseiller: new Map(), par_auteur: new Map() };
    j.total++;
    if (l.reprise) j.reprise++;
    const cons = (nom) => {
      const x = j.par_conseiller.get(nom) || { conseiller: nom, attribuees: 0, reattribuees: 0, retirees: 0 };
      j.par_conseiller.set(nom, x); return x;
    };
    if (l.vers) {
      if (l.source === 'CORRECTION' && l.de) cons(l.vers).reattribuees++;
      else cons(l.vers).attribuees++;
    }
    if (l.de && l.source === 'CORRECTION') cons(l.de).retirees++;
    const a = l.par || '—';
    j.par_auteur.set(a, (j.par_auteur.get(a) || 0) + 1);
    jours.set(l.le, j);
  }
  res.json({
    jours: [...jours.values()].map(j => ({
      ...j,
      par_conseiller: [...j.par_conseiller.values()]
        .sort((a, b) => (b.attribuees + b.reattribuees) - (a.attribuees + a.reattribuees)),
      par_auteur: [...j.par_auteur].map(([par, n]) => ({ par, n })).sort((a, b) => b.n - a.n),
    })),
  });
});

// Reprise d'un lot passé (admin) : les mouvements faits avant le journal,
// reconstitués par comparaison d'exports. Idempotent : une fiche qui a déjà
// une ligne de reprise vers la même personne n'en reçoit pas une seconde.
router.post('/attributions/reprise', requireRole('admin'), (req, res) => {
  const moi = identite(req);
  const b = req.body || {};
  const le = String(b.le || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(le)) return res.status(400).json({ error: 'Date attendue AAAA-MM-JJ [HH:MM]' });
  const lignes = Array.isArray(b.lignes) ? b.lignes : [];
  if (!lignes.length) return res.status(400).json({ error: 'Aucune ligne' });
  const par = String(b.par || moi.nom_complet).trim();

  const existe = db.prepare(`SELECT 1 FROM op_attributions WHERE id_modelo = ? AND reprise = 1
    AND LOWER(TRIM(COALESCE(vers,''))) = LOWER(TRIM(?))`);
  const fiche = db.prepare('SELECT conseiller FROM op_contacts WHERE id_modelo = ?');
  const ins = db.prepare(`INSERT INTO op_attributions (id_modelo, de, vers, par, user_id, source, reprise, le)
    VALUES (?,?,?,?,?,'REPRISE',1,?)`);
  // La colonne `le` est en UTC (datetime('now')) : l'heure locale fournie est
  // convertie, sinon une reprise saisie « 23:30 » tombait le lendemain.
  const leUtc = new Date((le.length === 10 ? `${le} 12:00:00` : le).replace(' ', 'T'))
    .toISOString().slice(0, 19).replace('T', ' ');
  let inserees = 0, deja = 0, inconnues = 0;
  db.transaction(() => {
    for (const l of lignes) {
      const id = String(l.id_modelo || '').trim(), vers = String(l.vers || '').trim();
      if (!id || !vers || !fiche.get(id)) { inconnues++; continue; }
      if (existe.get(id, vers)) { deja++; continue; }
      ins.run(id, l.de ? String(l.de).trim() : null, vers, par, moi.id, leUtc);
      inserees++;
    }
  })();
  res.json({ ok: true, inserees, deja, inconnues });
});

// Attribution en lot : c'est elle qui fait gagner l'heure sur 340 fiches.
router.post('/dispatch', pilotage, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const b = req.body || {};
  const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
  const vers = String(b.conseiller || '').trim();
  if (!ids.length) return res.status(400).json({ error: 'Aucune fiche sélectionnée' });
  if (!vers) return res.status(400).json({ error: 'Choisissez un conseiller' });

  // On n'attribue qu'à quelqu'un qui a un compte : sans compte, la fiche
  // disparaîtrait dans la file de personne.
  const existe = db.prepare(
    "SELECT 1 FROM users WHERE LOWER(TRIM(prenom || ' ' || nom)) = LOWER(?) AND actif = 1").get(vers);
  if (!existe) return res.status(400).json({ error: `${vers} n'a pas de compte actif` });

  // L'agence de la fiche suit son conseiller : une orpheline attribuée à
  // Saint-Égrève bascule en Saint-Égrève. Sans cela, les 363 orphelines
  // resteraient comptées à Meylan quel qu'en soit l'attributaire, et le
  // manager de Saint-Égrève ne verrait jamais le travail de ses conseillers
  // sur ces fiches.
  const compte = db.prepare(
    "SELECT agence FROM users WHERE LOWER(TRIM(prenom || ' ' || nom)) = LOWER(?) AND actif = 1").get(vers);
  const agenceCible = compte?.agence || null;

  // Les identifiants viennent de l'écran, mais rien n'empêche d'en envoyer
  // d'autres : seules les fiches du périmètre sont touchées.
  const { where: wp, params: pp } = perimetre(moi, '');
  const maj = db.prepare(`UPDATE op_contacts
     SET conseiller = ?, a_dispatcher = 0,
         agence = COALESCE(?, agence),
         updated_at = datetime('now')
     WHERE id_modelo = ? AND a_dispatcher = 1 AND ${wp}`);
  const avant = db.prepare('SELECT conseiller FROM op_contacts WHERE id_modelo = ?');
  let n = 0;
  db.transaction(() => {
    for (const id of ids) {
      const de = avant.get(id)?.conseiller || null;
      const changes = maj.run(vers, agenceCible, id, ...pp).changes;
      n += changes;
      if (changes) journalAttribution(id, de, vers, moi, 'REPARTITION');
    }
  })();

  const { where: w2, params: p2 } = perimetre(moi, 'c');
  const restantes = db.prepare(
    `SELECT COUNT(*) n FROM op_contacts c WHERE ${w2} AND c.a_dispatcher = 1`).get(...p2).n;
  res.json({ ok: true, attribuees: n, restantes });
});

// --- Listing : toutes les fiches, avec leur état ---------------------------
//
// La vue d'ensemble du manager : qui a été appelé, par qui, avec quel résultat.
// Le pilotage donne des totaux ; ici on descend à la fiche, pour répondre à
// « où en est Untel sur son portefeuille » et « qu'est-ce qu'il a obtenu ».
router.get('/listing', pilotage, (req, res) => {
  const moi = identite(req);
  if (!moi) return res.status(401).json({ error: 'Compte introuvable' });
  const { where, params } = perimetre(moi, 'c');

  const lignes = db.prepare(`
    SELECT
      c.id_modelo, c.civilite, c.nom, c.prenom, c.commune, c.conseiller, c.agence,
      c.script, c.courrier_etat, c.a_dispatcher, c.a_verifier, c.verifie,
      c.stop_telephone, c.stop_mail, c.email, c.tel_portable, c.tel_fixe,
      c.bien_type, c.bien_commune, c.adresse_fiable, c.point_attention,
      c.conseiller_precedent, c.prenom_a_dire, c.dossier_repris, c.npai,

      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo)        AS appels,
      -- Refus de démarchage pendant l'opération : stop téléphone ici, et stop
      -- mail aussi au report Modelo (même règle que l'export).
      EXISTS (SELECT 1 FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.issue = 'REFUS_FERME')                                            AS refus_ferme,
      -- Tentatives du mois civil : c'est ce compteur qui atteint le plafond.
      (SELECT COUNT(*) FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND strftime('%Y-%m', a.horodatage) = ?)                                AS appels_ce_mois,
      (SELECT MAX(a.horodatage) FROM op_appels a WHERE a.id_modelo = c.id_modelo) AS dernier_le,
      (SELECT a.issue FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC LIMIT 1)                                     AS derniere_issue,
      (SELECT a.conseiller FROM op_appels a WHERE a.id_modelo = c.id_modelo
        ORDER BY a.horodatage DESC LIMIT 1)                                     AS dernier_par,
      (SELECT a.notes FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.notes IS NOT NULL ORDER BY a.horodatage DESC LIMIT 1)             AS derniere_note,
      (SELECT a.rappel_le FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.issue = 'A_RAPPELER' ORDER BY a.horodatage DESC LIMIT 1)          AS rappel_le,

      r.actualisation, r.date_rdv, r.soiree, r.panneau, r.fiche_confirmee,
      r.adresse_maj, r.projet, r.projet_echeance, r.courrier_renvoye,
      r.recommandation_nom, r.toujours_proprietaire,
      -- Ce que l'agent a recueilli pendant l'appel. Le pilotage en donne le
      -- nombre ; ici il faut savoir quoi, sur quelle fiche, pour pouvoir
      -- reporter dans Modelo.
      r.code_postal_maj, r.commune_maj, r.statut_actuel, r.revendu_quand,
      r.situations, r.projet_type, r.investissement_locatif, r.situation_autre, r.projet_autre,
      r.tel_portable_maj, r.tel_fixe_maj,
      -- Report Modelo : date du dernier report, et dernier appel avec contact.
      c.modelo_reporte_le,
      (SELECT m.statut || COALESCE(' : ' || m.motif, '') FROM op_modelo_reports m
        WHERE m.id_modelo = c.id_modelo ORDER BY m.le DESC, m.id DESC LIMIT 1)       AS modelo_dernier_statut,
      (SELECT MAX(a.horodatage) FROM op_appels a WHERE a.id_modelo = c.id_modelo
        AND a.issue NOT IN ('REPONDEUR', 'PAS_DE_REPONSE'))                        AS dernier_contact_le,
      r.recommandation_tel, r.recommandation_motif, r.updated_at AS fiche_maj_le,
      -- La dernière attribution : pour lire sur la fiche « attribuée à X le …
      -- par Y (avant : Z) » et filtrer « attribuées aujourd'hui ».
      ${SQL_ATTRIBUEE_LE} AS attribuee_le,
      (SELECT j.par FROM op_attributions j WHERE j.id_modelo = c.id_modelo
        AND j.vers IS NOT NULL ORDER BY j.le DESC, j.id DESC LIMIT 1)                     AS attribuee_par,
      (SELECT j.de FROM op_attributions j WHERE j.id_modelo = c.id_modelo
        AND j.vers IS NOT NULL ORDER BY j.le DESC, j.id DESC LIMIT 1)                     AS attribuee_de
    FROM op_contacts c
    LEFT JOIN op_resultats r ON r.id_modelo = c.id_modelo
    WHERE ${where}
    ORDER BY c.conseiller, c.nom, c.prenom`).all(R.moisCourant(), ...params);

  // L'état d'une fiche en un mot : c'est ce qu'on lit en premier dans un
  // tableau de 1 088 lignes.
  const etat = (l) => {
    if (l.a_dispatcher) return 'A_DISPATCHER';
    if (l.a_verifier && !l.verifie) return 'A_VERIFIER';
    if (l.a_verifier && l.verifie === 'ECARTE') return 'CLOS';
    if (!String(l.tel_portable || '').trim() && !String(l.tel_fixe || '').trim()) return 'SANS_TELEPHONE';
    if (!l.appels) return 'JAMAIS_APPELE';
    if (['REFUS_FERME', 'DECEDE'].includes(l.derniere_issue)) return 'CLOS';
    if (l.derniere_issue === 'A_RAPPELER') return 'A_RAPPELER';
    if (l.derniere_issue === 'JOINT') return 'JOINT';
    return 'A_RELANCER';
  };

  // « À reporter » : la même règle que l'export Modelo, calculée par lui.
  // Le listing avait sa propre règle, qui ignorait les sans-réponse et les
  // SMS : 5 fiches à côté du bouton, 13 sur l'accueil (13/11).
  // Pour l'administrateur (seul à voir la pastille « À reporter dans Modelo »
  // et le panneau du report) : les fiches du prochain fichier, pour que les
  // deux donnent le même nombre. Pour les autres : inchangé.
  const aReporter = new Set((moi.role === 'admin' ? M.apercu().fiches : M.fichesAReporter().fiches).map(f => f.id_modelo));
  const avecEtat = lignes.map(l => ({ ...l, etat: etat(l), a_reporter: aReporter.has(l.id_modelo) }));
  const compte = {};
  avecEtat.forEach(l => { compte[l.etat] = (compte[l.etat] || 0) + 1; });

  // De quoi réattribuer sans quitter l'écran. Le périmètre d'un manager borne
  // la liste comme il borne les fiches : on ne donne pas à l'autre agence.
  const conseillers = db.prepare(`
    SELECT TRIM(prenom || ' ' || nom) AS nom, agence FROM users
    WHERE actif = 1 AND role IN ('conseiller', 'agent', 'manager', 'admin')
    ${moi.role === 'manager' && moi.agence ? 'AND (agence = ? OR agence IS NULL)' : ''}
    ORDER BY prenom`).all(...(moi.role === 'manager' && moi.agence ? [moi.agence] : []));

  res.json({ lignes: avecEtat, total: avecEtat.length, par_etat: compte, conseillers });
});

// --- Contrôle des adresses mail -------------------------------------------
//
// Une fiche client ne doit jamais porter l'adresse d'un conseiller, de
// l'agence ou d'un confrère : le « renvoyer le courrier » enverrait le pli à
// l'agent plutôt qu'au client, et le mail serait compté comme envoyé.
router.get('/controle-mails', pilotage, (req, res) => {
  const moi = identite(req);
  const { where, params } = perimetre(moi, '');
  const SUSPECTS = ['lequai-immobilier', 'kwfrance', 'keller', 'orpi', 'century21',
    'laforet', 'guyhoquet', 'guy-hoquet', 'iadfrance', 'safti', 'optimhome',
    'nestenn', 'stephaneplaza', 'capifrance', 'era-immobilier', 'foncia', 'citya'];

  const clauses = SUSPECTS.map(() => "LOWER(COALESCE(email,'')) LIKE ?").join(' OR ');
  const motifs = SUSPECTS.map(d => `%@%${d}%`);

  const suspectes = db.prepare(`
    SELECT id_modelo, nom, prenom, email, conseiller, a_dispatcher, fiche_a_corriger
    FROM op_contacts WHERE ${where} AND email IS NOT NULL AND (${clauses})
    ORDER BY email`).all(...params, ...motifs);

  // Une même adresse sur plusieurs fiches : souvent celle d'un agent, ou un
  // couple dont les deux fiches portent le même mail.
  const partagees = db.prepare(`
    SELECT LOWER(email) AS email, COUNT(*) n,
           GROUP_CONCAT(id_modelo || ' ' || nom, ' | ') AS fiches
    FROM op_contacts WHERE ${where} AND email IS NOT NULL AND TRIM(email) <> ''
    GROUP BY LOWER(email) HAVING n > 1 ORDER BY n DESC, email`).all(...params);

  res.json({ suspectes, partagees,
    total: db.prepare(`SELECT COUNT(*) n FROM op_contacts WHERE ${where}`).get(...params).n });
});

// --- Import du fichier Modelo ----------------------------------------------
//
// Réservé à l'admin. La simulation est le comportement par défaut : on ne
// touche pas à 1 088 fiches sans avoir vu le compte rendu d'abord.
// Liste noire : à charger avant ou après les contacts, l'ordre est indifférent.
router.post('/import-exclus', requireRole('admin'), (req, res) => {
  const csv = req.body?.csv;
  if (typeof csv !== 'string' || !csv.trim())
    return res.status(400).json({ error: 'Aucun contenu à importer' });
  const r = I.importerExclus(csv);
  if (!r.ok) return res.status(400).json(r);
  journaliser(identite(req), 'IMPORT_EXCLUS', { details: { resultat: r } });
  res.json(r);
});

router.post('/import', requireRole('admin'), (req, res) => {
  const b = req.body || {};
  if (typeof b.csv !== 'string' || !b.csv.trim())
    return res.status(400).json({ error: 'Aucun contenu à importer' });

  const simulation = b.ecrire !== true;
  const r = I.importer(b.csv, {
    simulation,
    motDePasseProvisoire: simulation ? null : (b.mot_de_passe || null),
    userId: req.user.id,
    fichier: b.fichier || null,
  });
  if (!r.ok) return res.status(400).json(r);
  if (!simulation) journaliser(identite(req), 'IMPORT', { details: { fichier: b.fichier || null, ...Object.fromEntries(Object.entries(r).filter(([k, v]) => typeof v === 'number')) } });
  res.json(r);
});

// --- Report vers Modelo -----------------------------------------------------
//
// Ce qui a du nouveau depuis le dernier report, au format convenu avec la
// conversation qui saisit dans Modelo ; puis le retour de cette saisie, qui
// marque les fiches reportées. Admin seulement : le report se fait avec le
// compte Modelo de Loïck.
// Depuis le 08/12/2026 chaque fiche du report porte un `id_ligne` (dernière
// colonne du fichier), à recopier dans le retour. Lire ne change rien : les
// lignes ne sont enregistrées comme sorties qu'avec `?enregistrer=1`, que seul
// l'export du fichier des fiches envoie (pas celui des recommandations, ni le
// simple affichage). Sans lui, une fiche jamais sortie a un `id_ligne` vide.
// `arretees` : les fiches en échec deux fois, qui ne sortent plus et attendent
// une décision.
// (`sortirReport` sert aussi à la porte à clé, pontModeloRoutes.js.)
function sortirReport(enregistrer) {
  const suivi = M.fichesSuivies({ enregistrer });
  // Le fichier sort : aucun appel ne doit pouvoir s'écrire, après lui, dans la
  // seconde du dernier élément qu'il contient (il ne serait jamais reporté).
  if (enregistrer) L.attendreApres(suivi.fiches.map(f => f.jusqu_a || '').sort().pop());
  return suivi;
}
router.get('/modelo/a-reporter', requireRole('admin'), (req, res) => {
  const suivi = sortirReport(req.query.enregistrer === '1');
  // Le compte rendu du dernier retour chargé, pour l'écran.
  const dernier = db.prepare("SELECT le, par, compte_rendu FROM modelo_retours WHERE mission = 'OPE' ORDER BY id DESC LIMIT 1").get();
  let compte_rendu = null; try { compte_rendu = dernier?.compte_rendu ? { le: dernier.le, par: dernier.par, ...JSON.parse(dernier.compte_rendu) } : null; } catch { /* illisible : rien */ }
  res.json({ ...suivi, compte_rendu });
});

// La décision de l'administrateur sur une fiche arrêtée (deux échecs).
// « Renvoyer » : elle repart au prochain report, compteur à zéro. « Classer sans
// reporter » : la note ne partira pas dans Modelo ; la fiche est tenue pour à
// jour jusqu'à la date de cette note, et ce qui arrive ensuite repart
// normalement. Comme cette date est celle que le conseiller lit sur la fiche
// (« Mise à jour Modelo faite le… »), un motif est exigé et gardé.
const deciderLigne = (choix) => (req, res) => {
  const moi = identite(req);
  const ligne = L.parId(req.params.id_ligne);
  if (!ligne || ligne.mission !== 'OPE') return res.status(404).json({ error: 'Ligne de report introuvable' });
  if (!L.arretee(ligne)) return res.status(409).json({ error: 'Cette ligne n’attend pas de décision.' });
  const motif = String(req.body?.motif || '').trim().slice(0, 500) || null;
  if (choix === 'CLASSER' && !motif) return res.status(400).json({ error: 'Indiquez pourquoi cette note est classée sans être reportée.' });
  db.transaction(() => {
    L.decider(ligne, choix, moi?.nom_complet || null, motif);
    // La date de report ne recule jamais, et n'avance que si la fiche en est
    // toujours au même point qu'à la sortie de la note.
    if (choix === 'CLASSER' && ligne.jusqu_a) db.prepare(`UPDATE op_contacts SET modelo_reporte_le = ? WHERE id_modelo = ? AND COALESCE(modelo_reporte_le, '') = ? AND ? > COALESCE(modelo_reporte_le, '')`)
      .run(ligne.jusqu_a, ligne.id_ref, ligne.depuis, ligne.jusqu_a);
  })();
  journaliser(moi, choix === 'RENVOYER' ? 'MODELO_LIGNE_RENVOYEE' : 'MODELO_LIGNE_CLASSEE', { id_modelo: ligne.id_ref, details: { id_ligne: ligne.id_ligne, motif } });
  res.json({ ok: true, id_ligne: ligne.id_ligne, statut: L.parId(ligne.id_ligne).statut });
};
// Lot 3 (09/12/2026) : l'accord de l'administrateur sur les notes qui portent
// un « à proposer à Loïck », et le tableau de suivi. Ne sert qu'à l'échange
// automatique : un fichier exporté et remis à la main vaut accord, comme avant.
router.get('/modelo/accords', requireRole('admin'), (req, res) => {
  const nomDe = db.prepare('SELECT nom, prenom FROM op_contacts WHERE id_modelo = ?');
  const lignes = L.lignesSensibles('OPE').map(r => ({ id_ligne: r.id_ligne, id_modelo: r.id_ref, ...(nomDe.get(r.id_ref) || {}), raisons: r.raisons.map(x => x.texte),
    accord: r.accord || null, accord_par: r.accord_par || null, accord_le: r.accord_le || null, sortie_le: r.premiere_emission }));
  res.json({ a_valider: lignes.filter(l => !l.accord), accordees: lignes.filter(l => l.accord), suivi: L.compteurs('OPE'),
    retours: db.prepare("SELECT le, par, lignes FROM modelo_retours WHERE mission = 'OPE' ORDER BY id DESC LIMIT 5").all() });
});
router.post('/modelo/lignes/:id_ligne/accord', requireRole('admin'), (req, res) => {
  const moi = identite(req);
  const ligne = L.parId(req.params.id_ligne);
  if (!ligne || ligne.mission !== 'OPE') return res.status(404).json({ error: 'Ligne de report introuvable' });
  const valeur = String(req.body?.accord || '').trim().toUpperCase();
  const r = L.accorder(ligne, valeur, moi?.nom_complet || null);
  if (r.erreur) return res.status(400).json({ error: r.erreur });
  journaliser(moi, 'MODELO_LIGNE_ACCORD', { id_modelo: ligne.id_ref, details: { id_ligne: ligne.id_ligne, accord: valeur } });
  res.json({ ok: true, id_ligne: ligne.id_ligne, accord: r.ligne.accord });
});
router.post('/modelo/lignes/:id_ligne/renvoyer', requireRole('admin'), deciderLigne('RENVOYER'));
router.post('/modelo/lignes/:id_ligne/classer', requireRole('admin'), deciderLigne('CLASSER'));

// Mail récap aux agents : les chiffres de l'appli, mis en page. Admin.
router.get('/mail-recap', requireRole('admin'), (req, res) => {
  const B = require('../utils/opBilan');
  const chiffres = B.chiffresMail();
  res.json({ chiffres, html: B.mailRecapHtml(chiffres) });
});

const retourReport = (req, res) => {
  // Par la porte à clé, il n'y a pas de compte : l'auteur est « Échange automatique ».
  const moi = req.pont || identite(req);
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : null;
  if (!lignes) return res.status(400).json({ error: 'lignes attendues' });
  const existe = db.prepare('SELECT id_modelo FROM op_contacts WHERE id_modelo = ?');
  const inserer = db.prepare(`INSERT INTO op_modelo_reports (id_modelo, le, statut, motif, champs, par) VALUES (?, ?, ?, ?, ?, ?)`);
  const marquer = db.prepare(`UPDATE op_contacts SET modelo_reporte_le = ? WHERE id_modelo = ?`);
  const depuis = db.prepare('SELECT modelo_reporte_le d FROM op_contacts WHERE id_modelo = ?');
  // Un retour qui porte des `id_ligne` n'est pris qu'une fois (comme pour la
  // Mission Acquéreurs). Un retour à l'ancien format reste rechargeable, comme avant.
  const parLigne = lignes.some(l => String(l?.id_ligne || '').trim());
  const empreinte = require('crypto').createHash('sha1').update(JSON.stringify(lignes)).digest('hex');
  if (parLigne) {
    const deja = db.prepare("SELECT le, par FROM modelo_retours WHERE mission = 'OPE' AND empreinte = ? AND par_ligne = 1").get(empreinte);
    if (deja) return res.status(409).json({ error: `Ce fichier de retour a déjà été chargé le ${deja.le.slice(8, 10)}/${deja.le.slice(5, 7)}/${deja.le.slice(0, 4)}${deja.par ? ` par ${deja.par}` : ''}. Rien n’a été modifié.` });
  }
  let reportees = 0, echecs = 0, dejaReportees = 0, datesReprises = 0, reponse = null; const inconnues = [], lignesInconnues = [], arretees = [];
  const maintenant = db.prepare("SELECT datetime('now') d").get().d;
  db.transaction(() => {
    for (const l of lignes) {
      const id = String(l.id_modelo || '').trim();
      if (!id || !existe.get(id)) { inconnues.push(id); continue; }
      const statut = /^report/i.test(String(l.statut || '')) ? 'REPORTE' : 'ECHEC';
      // Marquage par ligne (08/12/2026) : la ligne du retour porte l'`id_ligne`
      // du fichier de report. Sans lui (ancien format), tout se passe comme
      // avant, fiche par fiche.
      const idLigne = String(l.id_ligne || '').trim();
      let suivie = null;
      if (idLigne) {
        suivie = L.parId(idLigne);
        // Un identifiant inconnu, ou qui n'est pas celui de cette fiche : on n'y touche pas.
        if (!suivie || suivie.mission !== 'OPE' || suivie.id_ref !== id) { lignesInconnues.push(idLigne); continue; }
        // Déjà reportée ou classée (un retour arrivé après coup) : elle le
        // reste, et la date de report ne bouge pas.
        if (L.traitee(suivie)) { dejaReportees++; continue; }
      }
      // L'horodatage du retour est celui de la saisie Modelo (local) ; à
      // défaut, maintenant. Le marquage utilise la date « jusqu_a » de l'export
      // si elle est fournie : tout ce qui est arrivé après reste à reporter.
      const le = String(l.horodatage || '').trim() || new Date().toISOString().slice(0, 19).replace('T', ' ');
      inserer.run(id, le, statut, String(l.motif_echec || '').trim() || null, String(l.champs_modifies || '').trim() || null, moi?.nom_complet || null);
      if (suivie) {
        const n = L.noterRetour(suivie, statut, l.motif_echec);
        if (statut === 'REPORTE') {
          // Sans « jusqu_a » dans le retour, celui de la ligne telle qu'elle est sortie.
          // La date de report ne recule jamais : le retour d'un fichier plus ancien
          // que le dernier pris en compte marque sa ligne, sans faire repartir la
          // note saisie depuis. (Ancien format, plus bas : inchangé.)
          // La date du retour n'est prise que si elle est lisible (formats d'un
          // tableur compris), pas dans le futur, et bien celle d'une sortie de
          // cette ligne ; sinon, la date gardée à la sortie de la ligne.
          const lue = L.dateRetour(l.jusqu_a);
          const jusqua = L.emissionDe(suivie, lue && lue <= maintenant ? lue : null) || maintenant;
          if (String(l.jusqu_a || '').trim() !== jusqua) datesReprises++;
          if (jusqua > (depuis.get(id).d || '')) marquer.run(jusqua, id);
          reportees++;
        } else {
          echecs++;
          // Deuxième échec : la ligne ne sortira plus, elle attend une décision.
          if (n.effet === 'ARRETEE') arretees.push({ id_ligne: idLigne, id_modelo: id, motif: n.ligne.motif });
        }
        continue;
      }
      if (statut === 'REPORTE') {
        const avant = depuis.get(id).d || '';
        const jusqua = String(l.jusqu_a || '').trim() || new Date().toISOString().slice(0, 19).replace('T', ' ');
        marquer.run(jusqua, id); reportees++;
        // La ligne suivie de cette fiche, s'il y en a une, est reportée elle
        // aussi (table modelo_lignes seulement ; rien d'autre ne change ici).
        if (jusqua !== avant) L.solder('OPE', id, avant);
      }
      else echecs++;
    }
    reponse = { ok: true, reportees, echecs, inconnues, arretees, lignes_inconnues: lignesInconnues, deja_reportees: dejaReportees, dates_reprises: datesReprises };
    // Gardé avec son compte rendu ; seul un retour qui porte des `id_ligne` est refusé la deuxième fois.
    db.prepare("INSERT INTO modelo_retours (mission, empreinte, par, lignes, par_ligne, compte_rendu) VALUES ('OPE', ?, ?, ?, ?, ?)").run(empreinte, moi?.nom_complet || null, lignes.length, parLigne ? 1 : 0, JSON.stringify(reponse));
  })();
  journaliser(moi, 'MODELO_RETOUR', { details: { reportees, echecs, inconnues: inconnues.length, ...(parLigne ? { par_ligne: true, arretees: arretees.length } : {}) } });
  res.json(reponse);
};
router.post('/modelo/retour', requireRole('admin'), retourReport);

// --- Pilotage ---------------------------------------------------------------
//
// Ce qu'on regarde le matin. L'indicateur principal est le nombre
// d'actualisations calées : c'est le seul qui se transforme en mandat. On ne
// compte pas les mandats — le délai se mesure en mois, et un compteur à zéro
// pendant six semaines démobilise.
router.get('/pilotage', pilotage, (req, res) => {
  const moi = identite(req);
  const { where, params } = perimetre(moi, 'c');
  const joint = (sql, ...a) => db.prepare(sql).all(...a);

  const hier = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const aujourdhui = new Date().toISOString().slice(0, 10);

  res.json({
    // Qui a appelé, quel jour. Le rythme d'une opération de phoning se lit
    // là : une journée creuse chez quelqu'un qui tenait la cadence se voit
    // avant que le retard ne soit irrattrapable.
    appels_par_jour: joint(`
      SELECT date(a.horodatage) AS jour, a.conseiller, COUNT(*) n
      FROM op_appels a JOIN op_contacts c ON c.id_modelo = a.id_modelo
      WHERE ${where} AND date(a.horodatage) >= date('now','-7 day')
      GROUP BY jour, a.conseiller ORDER BY jour DESC, n DESC`, ...params),

    // « Appelés » comptait les tentatives, répondeurs compris : trois rendez-vous
    // sur dix personnes jointes et trois sur quatre-vingts ne disent pas la même
    // chose. On distingue donc tentés et joints.
    //
    // La durée moyenne et la part d'appels annotés sont les deux signaux qui
    // montrent un conseiller en train de décrocher : un appel qui passe de six
    // minutes à quatre-vingt-dix secondes, c'est quelqu'un qui expédie.
    avancement: joint(`
      SELECT c.conseiller,
        COUNT(*) AS portefeuille,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM op_appels a WHERE a.id_modelo = c.id_modelo)
                 THEN 1 ELSE 0 END) AS appeles,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM op_appels a WHERE a.id_modelo = c.id_modelo
                              AND a.issue = 'JOINT') THEN 1 ELSE 0 END) AS joints
      FROM op_contacts c WHERE ${where} AND c.a_dispatcher = 0
      GROUP BY c.conseiller ORDER BY portefeuille DESC`, ...params),

    // Signaux de décrochage, par conseiller, sur les sept derniers jours.
    signaux: joint(`
      SELECT a.conseiller,
        COUNT(*) AS appels,
        ROUND(AVG(NULLIF(a.duree_sec, 0))) AS duree_moyenne_sec,
        SUM(CASE WHEN a.notes IS NOT NULL AND TRIM(a.notes) <> '' THEN 1 ELSE 0 END) AS avec_note,
        SUM(CASE WHEN a.hors_cadre IS NOT NULL THEN 1 ELSE 0 END) AS hors_cadre,
        SUM(CASE WHEN a.issue = 'REFUS_FERME' THEN 1 ELSE 0 END) AS refus
      FROM op_appels a JOIN op_contacts c ON c.id_modelo = a.id_modelo
      WHERE ${where} AND date(a.horodatage) >= date('now','-7 day')
      GROUP BY a.conseiller ORDER BY appels DESC`, ...params),

    // Les fiches dont l'identité n'est pas établie : elles ne devraient pas
    // être appelées avant vérification.
    a_verifier: db.prepare(`SELECT COUNT(*) n FROM op_contacts c
      WHERE ${where} AND c.a_verifier = 1 AND c.verifie IS NULL`).get(...params).n,

    // Les quatre objectifs, au même rang (arbitrage du 20 octobre).
    // « Fiches à jour » est le quatrième : il ne se propose pas au client, il
    // se recueille — mais il se compte comme les autres, et il concerne les
    // 1 088, pas seulement les fiches sans adresse.
    resultats: db.prepare(`
      SELECT
        SUM(CASE WHEN r.actualisation = 'ACCEPTEE' THEN 1 ELSE 0 END) AS estimations,
        SUM(CASE WHEN r.soiree = 1 THEN 1 ELSE 0 END)                 AS soiree,
        SUM(CASE WHEN r.panneau = 1 THEN 1 ELSE 0 END)                AS panneau,
        SUM(CASE WHEN r.adresse_maj IS NOT NULL OR r.statut_actuel IS NOT NULL
                   OR r.projet IS NOT NULL OR r.toujours_proprietaire IS NOT NULL
                 OR r.situations IS NOT NULL OR r.projet_type IS NOT NULL OR r.investissement_locatif IS NOT NULL
                   OR r.fiche_confirmee = 1
                 THEN 1 ELSE 0 END)                                   AS fiches_a_jour,
        SUM(CASE WHEN r.adresse_maj IS NOT NULL THEN 1 ELSE 0 END)    AS adresses_maj,
        SUM(CASE WHEN r.courrier_renvoye = 1 THEN 1 ELSE 0 END)       AS courriers_renvoyes
      FROM op_resultats r JOIN op_contacts c ON c.id_modelo = r.id_modelo
      WHERE ${where}`).get(...params),

    // Le pont Modelo : combien de fiches ont été reportées, combien attendent.
    // Admin seulement (le report se fait avec son compte) ; pour un manager,
    // les deux compteurs restent à zéro.
    modelo: moi.role === 'admin' ? {
      reportees: db.prepare('SELECT COUNT(*) n FROM op_contacts WHERE modelo_reporte_le IS NOT NULL').get().n,
      // Ce que le prochain fichier contiendra (une fiche arrêtée n'y est pas),
      // et à part les fiches qui attendent une décision de l'administrateur.
      ...(() => { const s = M.apercu(); return { a_reporter: s.fiches.length, a_decider: s.arretees.length }; })(),
      dernier_passage: db.prepare("SELECT MAX(le) le FROM op_modelo_reports WHERE statut = 'REPORTE'").get().le,
    } : null,

    rappels_du_jour: joint(`
      SELECT c.id_modelo, c.nom, c.prenom, c.conseiller, a.rappel_le
      FROM op_appels a JOIN op_contacts c ON c.id_modelo = a.id_modelo
      WHERE ${where} AND a.issue = 'A_RAPPELER' AND date(a.rappel_le) <= date(?)
      ORDER BY a.rappel_le`, ...params, aujourdhui),

    refus_recents: joint(`
      SELECT c.nom, c.prenom, c.conseiller, a.horodatage
      FROM op_appels a JOIN op_contacts c ON c.id_modelo = a.id_modelo
      WHERE ${where} AND a.issue = 'REFUS_FERME' AND date(a.horodatage) >= date(?)
      ORDER BY a.horodatage DESC`, ...params, hier),

    // Dans le périmètre, comme le reste : un manager d'agence lisait le total
    // des deux agences, et un onglet Répartir vide juste en dessous.
    a_dispatcher: db.prepare(`SELECT COUNT(*) n FROM op_contacts c WHERE ${where} AND c.a_dispatcher = 1`).get(...params).n,

    // Les courriers revenus. Trois angles parce qu'ils répondent à trois
    // questions différentes : combien au total (pour recouper avec la pile de
    // plis sur le bureau), qui en a (un conseiller avec dix NPAI sur douze
    // fiches a une liste d'adresses, pas une liste d'appels), et combien par
    // jour de saisie (pour retrouver un lot saisi deux fois).
    npai: {
      total: db.prepare(`SELECT COUNT(*) n FROM op_contacts c
        WHERE ${where} AND c.npai = 1`).get(...params).n,

      par_conseiller: joint(`
        SELECT c.conseiller, COUNT(*) AS npai,
          (SELECT COUNT(*) FROM op_contacts x
            WHERE LOWER(TRIM(COALESCE(x.conseiller,''))) = LOWER(TRIM(COALESCE(c.conseiller,'')))
              AND x.a_dispatcher = 0) AS portefeuille
        FROM op_contacts c
        WHERE ${where} AND c.npai = 1
        GROUP BY c.conseiller ORDER BY npai DESC`, ...params),

      par_jour: joint(`
        SELECT r.npai_le AS le, COUNT(*) AS n
        FROM op_resultats r JOIN op_contacts c ON c.id_modelo = r.id_modelo
        WHERE ${where} AND r.npai = 1 AND r.npai_le IS NOT NULL
        GROUP BY r.npai_le ORDER BY r.npai_le DESC`, ...params),

      // Celles qui restent à répartir : elles n'ont pas de conseiller, donc
      // personne ne récupérera l'adresse.
      a_dispatcher: db.prepare(`SELECT COUNT(*) n FROM op_contacts c
        WHERE ${where} AND c.npai = 1 AND c.a_dispatcher = 1`).get(...params).n,
    },
  });
});

// --- Soirée du 3 décembre : invitations ------------------------------------
//
// Réservé à l'admin et aux comptes qu'il désigne (users.acces_soiree). Le tri
// et les règles sont dans utils/opSoiree.js. Aucune de ces routes ne touche
// aux fiches ni aux appels : elles lisent, et notent ce qui a été envoyé.
const SO = require('../utils/opSoiree');
const aAccesSoiree = (req) => {
  const u = db.prepare('SELECT role, acces_soiree, actif FROM users WHERE id = ?').get(req.user.id);
  return !!u && u.actif !== 0 && (u.role === 'admin' || u.acces_soiree === 1);
};
const accesSoiree = (req, res, next) =>
  aAccesSoiree(req) ? next() : res.status(403).json({ error: 'Accès réservé au suivi de la soirée' });

router.get('/soiree/mon-acces', (req, res) => res.json({ acces: aAccesSoiree(req) }));

router.get('/soiree', accesSoiree, (req, res) => {
  const lignes = SO.trier();
  res.json({ compteurs: SO.compter(lignes), motifs: SO.MOTIFS, lignes });
});

router.post('/soiree/envoye', accesSoiree, (req, res) => {
  const moi = identite(req);
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : null;
  if (!lignes || !lignes.length) return res.status(400).json({ error: 'Le fichier est vide' });
  if (!('id_modelo' in lignes[0])) return res.status(400).json({ error: 'Colonne id_modelo introuvable : réimportez le fichier exporté par l’appli' });
  const r = SO.importerEnvoi({ lignes, envoye_le: req.body.envoye_le, fichier: String(req.body.fichier || '').slice(0, 200),
    par: moi?.nom_complet, simulation: !!req.body.simulation });
  if (!r.simulation && r.acceptees)
    journaliser(moi, 'SOIREE_ENVOI', { details: { vague: r.vague, envoyees: r.acceptees, rejetees: r.rejetees.length } });
  res.json(r);
});

// Relance par mail : qui a été relancé, et quand. L'invitation d'origine ne bouge pas.
router.post('/soiree/relance', accesSoiree, (req, res) => {
  const moi = identite(req);
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : null;
  if (!lignes || !lignes.length) return res.status(400).json({ error: 'Le fichier est vide' });
  if (lignes.length > 5000) return res.status(400).json({ error: 'Trop de lignes' });
  if (!lignes.some(l => l && 'id_modelo' in l)) return res.status(400).json({ error: 'Colonne id_modelo introuvable : il faut les fichiers exportés par l’appli' });
  const r = SO.importerRelance({ lignes, relance_le: req.body.relance_le, fichier: String(req.body.fichier || '').slice(0, 200),
    par: moi?.nom_complet, simulation: !!req.body.simulation });
  if (!r.simulation && r.acceptees) journaliser(moi, 'SOIREE_RELANCE', { details: { relance_le: r.relance_le, relancees: r.acceptees, rejetees: r.rejetees.length } });
  res.json(r);
});

// Réponses reçues par mail : oui, non, désinscription. Un désinscrit passe en
// stop mail et stop téléphone, et entre au journal des oppositions.
router.post('/soiree/reponses', accesSoiree, (req, res) => {
  const moi = identite(req);
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : null;
  if (!lignes || !lignes.length) return res.status(400).json({ error: 'Le fichier est vide' });
  if (lignes.length > 5000) return res.status(400).json({ error: 'Trop de lignes' });
  if (!lignes.some(l => l && 'id_modelo' in l)) return res.status(400).json({ error: 'Colonne id_modelo introuvable' });
  const r = SO.importerReponses({ lignes, recue_le: req.body.recue_le, fichier: String(req.body.fichier || '').slice(0, 200), par: moi?.nom_complet, simulation: !!req.body.simulation });
  if (!r.simulation && r.acceptees) journaliser(moi, 'SOIREE_REPONSES', { details: { oui: r.oui, non: r.non, desinscrits: r.desinscrits.length, rejetees: r.rejetees.length } });
  res.json(r);
});

// Mails revenus en erreur : les fiches concernées repassent « à inviter par
// téléphone ou SMS ». L'envoi d'origine reste en base.
router.post('/soiree/erreurs', accesSoiree, (req, res) => {
  const moi = identite(req);
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : null;
  if (!lignes || !lignes.length) return res.status(400).json({ error: 'Le fichier est vide' });
  if (!('email' in lignes[0])) return res.status(400).json({ error: 'Colonne email introuvable' });
  const r = SO.importerErreurs({ lignes, fichier: String(req.body.fichier || '').slice(0, 200), par: moi?.nom_complet, simulation: !!req.body.simulation });
  if (!r.simulation && (r.reconnues.length || r.inconnues.length))
    journaliser(moi, 'SOIREE_MAILS_EN_ERREUR', { details: { adresses: r.reconnues.length + r.inconnues.length, reconnues: r.reconnues.length } });
  res.json(r);
});
router.post('/soiree/erreurs/annuler', requireRole('admin'), (req, res) => {
  const moi = identite(req);
  const n = SO.annulerErreur({ email: req.body?.email, par: moi?.nom_complet });
  if (!n) return res.status(404).json({ error: 'Adresse introuvable parmi les erreurs' });
  journaliser(moi, 'SOIREE_MAIL_EN_ERREUR_ANNULE', { details: {} });
  res.json({ ok: true });
});

// Invitation faite par SMS ou par téléphone : notée à la main, fiche par fiche.
router.post('/soiree/contacts/:id/invitation', accesSoiree, (req, res) => {
  const moi = identite(req);
  const r = SO.noterInvitation({ id_modelo: req.params.id, canal: String(req.body?.canal || '').toUpperCase(),
    envoye_le: req.body?.envoye_le, par: moi?.nom_complet });
  if (r.erreur) return res.status(r.statut || 400).json({ error: r.erreur });
  journaliser(moi, 'SOIREE_INVITATION', { id_modelo: req.params.id, details: { canal: r.canal, type: r.type } });
  res.json(r);
});
router.post('/soiree/contacts/:id/invitation/annuler', accesSoiree, (req, res) => {
  const moi = identite(req);
  const n = SO.annulerInvitationManuelle({ id_modelo: req.params.id, par: moi?.nom_complet });
  if (!n) return res.status(404).json({ error: 'Aucune invitation notée à la main sur cette fiche' });
  journaliser(moi, 'SOIREE_INVITATION_ANNULEE', { id_modelo: req.params.id });
  res.json({ ok: true });
});

// Une vague importée par erreur : on l'annule, ses lignes restent en base.
router.post('/soiree/vagues/:n/annuler', requireRole('admin'), (req, res) => {
  const moi = identite(req);
  const n = Number(req.params.n);
  const r = db.prepare(`UPDATE op_invitations SET annulee_le = datetime('now'), annulee_par = ?
    WHERE vague = ? AND annulee_le IS NULL`).run(moi?.nom_complet || null, n);
  if (!r.changes) return res.status(404).json({ error: 'Vague introuvable ou déjà annulée' });
  journaliser(moi, 'SOIREE_VAGUE_ANNULEE', { details: { vague: n, lignes: r.changes } });
  res.json({ ok: true, lignes: r.changes });
});

// Qui voit l'onglet, en plus des admins.
router.get('/soiree/acces', requireRole('admin'), (req, res) => {
  res.json({ comptes: db.prepare(`SELECT id, prenom, nom, role, acces_soiree FROM users
    WHERE actif = 1 AND role <> 'admin' ORDER BY nom, prenom`).all() });
});
router.put('/soiree/acces/:id', requireRole('admin'), (req, res) => {
  const moi = identite(req);
  const v = req.body?.acces ? 1 : 0;
  const r = db.prepare('UPDATE users SET acces_soiree = ? WHERE id = ?').run(v, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Compte introuvable' });
  journaliser(moi, 'SOIREE_ACCES', { details: { user_id: Number(req.params.id), acces: v } });
  res.json({ ok: true });
});

// Pour la porte à clé (pontModeloRoutes.js) : les mêmes fonctions que l'administrateur, rien d'autre.
router.pont = { sortirReport, retourReport, apercu: () => M.apercu() };
module.exports = router;
