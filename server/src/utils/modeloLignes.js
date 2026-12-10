// Reports vers Modelo : le suivi ligne par ligne (08/12/2026).
//
// Avant, le suivi était tenu par contact : une seule ligne en échec et tout le
// contact repartait au report suivant, lignes déjà saisies dans Modelo
// comprises (doublons). Ici chaque ligne sortie dans un fichier reçoit un
// `id_ligne`, gardé dans la table `modelo_lignes` avec son contenu et ce que le
// retour en a dit. Sert à la Mission Acquéreurs (ACQ) et à l'opération anciens
// clients (OPE).
//
// CE QUI FAIT QU'UNE LIGNE EST « LA MÊME » D'UN FICHIER AU SUIVANT
//
// Les lignes ne sont pas rangées quelque part en attendant : elles sont
// refabriquées à chaque report à partir des appels passés depuis la date de
// report du contact (`depuis`). Deux sortes de lignes :
//
// 1. La ligne ordinaire (note du contact sur sa première recherche, mise à
//    jour ou archivage d'une recherche ; la note d'une fiche pour l'opération).
//    Elle est la même si c'est le même contact, le même `depuis`, la même
//    recherche et le même contenu métier (toutes les colonnes sauf `jusqu_a`,
//    `statut`, `motif_echec` et `id_ligne`, qui changent sans que la saisie à
//    faire change). Un appel de plus avant le retour change la note : c'est une
//    autre ligne, avec un autre identifiant. Le `depuis` fait partie de la clé
//    pour qu'une ligne déjà close ne soit jamais confondue avec une suivante.
// 2. La ligne de création d'une recherche. Elle est la même tant que c'est la
//    même référence provisoire (`ref_creation`), quel que soit son contenu :
//    c'est déjà par cette référence qu'Exploration Modelo évite de créer deux
//    fois, et son contenu bouge à chaque appel (bloc « précisions »).
//
// L'ÉMISSION
//
// Les lignes ordinaires d'un contact sorties dans un même fichier forment une
// émission, désignée par la date « jusqu_a » de ce fichier (chaque ligne garde
// la liste de ses sorties). C'est l'émission qui fait avancer la date de report
// du contact : quand toutes ses lignes sont traitées (reportées, ou classées sans report
// par l'administrateur), le contact est à jour jusqu'à la date de ce fichier —
// exactement ce que faisait l'ancien suivi quand « toutes les lignes du
// contact » revenaient reportées. Deux fichiers sortis à la suite sont deux
// émissions : le retour de l'un comme de l'autre est compris, dans n'importe
// quel ordre.
//
// QUAND ON NE REFABRIQUE PLUS RIEN POUR UN CONTACT
//
// 1. Une de ses lignes est arrêtée (deux échecs) et l'administrateur n'a pas
//    encore tranché : rien de nouveau ne sort pour ce contact (ou cette fiche
//    de l'opération), qu'une autre ligne du même fichier ait été reportée ou
//    non. Seules les lignes déjà sorties dans le même fichier et encore à
//    passer continuent de partir, telles quelles. C'est ce que l'écran annonce.
//    (Une création de recherche arrêtée, suivie à part, ne retient pas les
//    notes d'appel du contact.)
// 2. Acquéreurs : une ligne d'un fichier est traitée alors qu'une autre ne
//    l'est pas. On renvoie telles quelles (contenu gardé) les seules lignes qui
//    restent à passer. Sans cela, un appel passé entre-temps changerait la
//    note, et la note déjà saisie repartirait sous un autre identifiant.
// Dans les deux cas, les appels passés depuis partent au report qui suit.
const crypto = require('crypto');
const { db } = require('../database');

// Au deuxième échec, la ligne s'arrête et attend une décision.
const MAX_ECHECS = 2;
const LETTRE = { ACQ: 'A', OPE: 'O' };

const empreinte = (ligne, colonnes) => crypto.createHash('sha1')
  .update(JSON.stringify(colonnes.map(k => String(ligne[k] ?? '')))).digest('hex');
const arretee = (r) => r.statut === 'ECHEC' && r.nb_echecs >= MAX_ECHECS;
const aPasser = (r) => r.statut === 'EN_ATTENTE' || (r.statut === 'ECHEC' && r.nb_echecs < MAX_ECHECS);
const traitee = (r) => r.statut === 'REPORTE' || r.statut === 'CLASSEE';
const sortiesDe = (r) => { try { const s = JSON.parse(r.sorties || '[]'); return Array.isArray(s) ? s : []; } catch { return []; } };

const parId = (idLigne) => db.prepare('SELECT * FROM modelo_lignes WHERE id_ligne = ?').get(String(idLigne || '').trim()) || null;
// Les lignes ordinaires d'un contact fabriquées depuis une même date de report
// (les créations sont suivies à part).
const lignesDe = (mission, idRef, depuis) => db.prepare(`SELECT * FROM modelo_lignes
  WHERE mission = ? AND id_ref = ? AND depuis = ? AND nature <> 'CREATION' ORDER BY id`).all(mission, String(idRef), depuis || '');
const emission = (mission, idRef, depuis, jusquA) => lignesDe(mission, idRef, depuis).filter(r => sortiesDe(r).includes(jusquA || ''));
const creation = (mission, idRef, ref) => db.prepare('SELECT * FROM modelo_lignes WHERE mission = ? AND id_ref = ? AND cle = ?').get(mission, String(idRef), `CREATION|${ref}`) || null;

function creer(mission, idRef, d) {
  const r = db.prepare(`INSERT INTO modelo_lignes (mission, id_ref, nature, id_fiche, depuis, cle, empreinte, contenu, jusqu_a, sorties)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(mission, String(idRef), d.nature, d.id_fiche || null, d.depuis || '', d.cle, d.empreinte,
    JSON.stringify(d.ligne), d.jusqu_a || '', JSON.stringify([d.jusqu_a || '']));
  const idLigne = `${LETTRE[mission]}-${String(r.lastInsertRowid).padStart(6, '0')}`;
  db.prepare('UPDATE modelo_lignes SET id_ligne = ? WHERE id = ?').run(idLigne, r.lastInsertRowid);
  return idLigne;
}
// La même ligne sort dans un fichier de plus : son identifiant ne change pas.
function reemettre(r, d) {
  const s = sortiesDe(r); if (!s.includes(d.jusqu_a || '')) s.push(d.jusqu_a || '');
  db.prepare(`UPDATE modelo_lignes SET derniere_emission = datetime('now'), emissions = emissions + 1,
    contenu = ?, empreinte = ?, jusqu_a = ?, sorties = ? WHERE id = ?`).run(JSON.stringify(d.ligne), d.empreinte, d.jusqu_a || '', JSON.stringify(s), r.id);
  // L'accord de l'administrateur vaut pour le contenu qu'il a lu. Une création
  // garde son identifiant quand son contenu change (un appel de plus) : son
  // accord, lui, tombe, et la ligne attend de nouveau.
  if (d.empreinte !== r.empreinte && r.accord) db.prepare('UPDATE modelo_lignes SET accord = NULL, accord_par = NULL, accord_le = NULL WHERE id = ?').run(r.id);
}

// Les lignes ordinaires d'un contact à mettre dans le fichier.
// `fraiches` : ce que le report vient de fabriquer pour ce contact, sous la
// forme { ligne, nature, id_fiche, empreinte, jusqu_a }.
// `enregistrer` : vrai quand le fichier sort vraiment (téléchargement). Un
// simple aperçu ne crée rien : une ligne pas encore sortie n'a pas d'identifiant.
// `figeable` : voir « l'émission entamée » en tête de fichier.
// Rend { fige, emises, enEchec, arretees } : les lignes à émettre (avec
// `id_ligne`), celles d'entre elles qui ont déjà échoué une fois, et celles
// qui se sont arrêtées au deuxième échec (elles ne sortent pas).
function preparerLot(mission, idRef, depuis, fraiches, { enregistrer = false, figeable = false } = {}) {
  depuis = depuis || '';
  const connues = lignesDe(mission, idRef, depuis);
  const arret = connues.some(arretee);
  if (figeable || arret) {
    // Le plus récent des fichiers qui portent une ligne arrêtée ; à défaut
    // (Acquéreurs), le plus récent des fichiers entamés.
    const dates = [...new Set(connues.flatMap(sortiesDe))].sort().reverse();
    for (const j of dates) {
      const e = connues.filter(r => sortiesDe(r).includes(j));
      if (arret ? !e.some(arretee) : (!e.some(traitee) || e.every(traitee))) continue;
      const reste = e.filter(aPasser);
      if (enregistrer) for (const r of reste) db.prepare("UPDATE modelo_lignes SET derniere_emission = datetime('now'), emissions = emissions + 1 WHERE id = ?").run(r.id);
      // Telles qu'elles étaient sorties, à la date de leur fichier.
      return { fige: true, emises: reste.map(r => ({ ...JSON.parse(r.contenu), jusqu_a: j, id_ligne: r.id_ligne })),
        enEchec: reste.filter(r => r.statut === 'ECHEC'), arretees: connues.filter(arretee) };
    }
  }
  const emises = [], enEchec = [], arretees = [], cles = new Set();
  for (const f of fraiches) {
    // Deux lignes strictement identiques dans un même fichier : chacune la sienne.
    let cle = `${depuis}|${f.id_fiche || ''}|${f.empreinte}`;
    for (let n = 2; cles.has(cle); n++) cle = `${depuis}|${f.id_fiche || ''}|${f.empreinte}#${n}`;
    cles.add(cle);
    const r = connues.find(x => x.cle === cle);
    if (r) {
      // Reportée ou abandonnée : ne repart plus jamais. Arrêtée : attend une décision.
      if (traitee(r)) continue;
      if (arretee(r)) { arretees.push(r); continue; }
      if (enregistrer) reemettre(r, f);
      if (r.statut === 'ECHEC') enEchec.push(r);
      emises.push({ ...f.ligne, id_ligne: r.id_ligne });
    } else {
      emises.push({ ...f.ligne, id_ligne: enregistrer ? creer(mission, idRef, { ...f, depuis, cle }) : '' });
    }
  }
  return { fige: false, emises, enEchec, arretees };
}

// La ligne de création d'une recherche, suivie par sa référence provisoire.
function preparerCreation(mission, idRef, ref, f, { enregistrer = false } = {}) {
  const r = creation(mission, idRef, ref);
  if (!r) return { emise: { ...f.ligne, id_ligne: enregistrer ? creer(mission, idRef, { ...f, nature: 'CREATION', id_fiche: ref, depuis: '', cle: `CREATION|${ref}` }) : '' } };
  if (traitee(r)) return { emise: null };
  if (arretee(r)) return { emise: null, arretee: r };
  if (enregistrer) reemettre(r, f);
  return { emise: { ...f.ligne, id_ligne: r.id_ligne }, enEchec: r.statut === 'ECHEC' ? r : null };
}

// Ce que le retour dit d'une ligne. Rend la ligne telle qu'elle est après, et
// `effet` : REPORTE, ECHEC, ARRETEE (deuxième échec), ou DEJA_TRAITEE (un
// échec annoncé sur une ligne déjà reportée ou abandonnée : on ne revient pas
// en arrière, elle ne doit plus jamais repartir).
// Un échec ne compte qu'une fois par sortie de la ligne : le même retour
// rechargé, ou deux retours en échec pour le même fichier, ne font pas avancer
// le compteur.
function noterRetour(r, statut, motif) {
  if (statut === 'REPORTE') {
    db.prepare(`UPDATE modelo_lignes SET statut = 'REPORTE', motif = NULL, retour_le = datetime('now') WHERE id = ?`).run(r.id);
    return { ligne: parId(r.id_ligne), effet: 'REPORTE' };
  }
  if (traitee(r)) return { ligne: r, effet: 'DEJA_TRAITEE' };
  const compte = r.emissions > r.echec_a_emission;
  db.prepare(`UPDATE modelo_lignes SET statut = 'ECHEC', nb_echecs = nb_echecs + ?, echec_a_emission = ?, motif = ?, retour_le = datetime('now') WHERE id = ?`)
    .run(compte ? 1 : 0, compte ? r.emissions : r.echec_a_emission, String(motif || '').trim() || r.motif || null, r.id);
  const apres = parId(r.id_ligne);
  return { ligne: apres, effet: arretee(apres) ? 'ARRETEE' : 'ECHEC' };
}

// L'émission à laquelle une ligne revenue appartient : la date lue dans le
// retour si la ligne est bien sortie dans ce fichier-là, sinon sa dernière sortie.
const emissionDe = (r, dateLue) => (dateLue && sortiesDe(r).includes(dateLue) ? dateLue : (r.jusqu_a || ''));

// Parmi ces émissions d'un contact, la plus récente dont toutes les lignes sont
// traitées : le contact est à jour jusqu'à cette date. Sinon null.
function emissionClose(mission, idRef, depuis, dates) {
  let j = null;
  for (const d of new Set(dates)) {
    const e = emission(mission, idRef, depuis, d);
    if (e.length && e.every(traitee) && (j == null || d > j)) j = d;
  }
  return j;
}

// Une ligne de retour sans `id_ligne` dans un fichier qui en porte ailleurs :
// on la rattache à sa ligne suivie quand il n'y a pas de doute — même contenu,
// ou, si le contenu a été retouché, seule ligne à passer pour cette recherche
// PARMI CELLES SORTIES DANS LE FICHIER QUI REVIENT (`lue` : la date « jusqu_a »
// lue sur la ligne du retour). Sans cette date, pas de rattachement : la ligne
// du dernier fichier sorti n'est pas forcément celle qui a été saisie, et la
// marquer à sa place ferait disparaître un appel.
function rattacher(mission, idRef, depuis, { id_fiche, empreinte: e, lue }) {
  const connues = lignesDe(mission, idRef, depuis).filter(r => !traitee(r));
  if (e) { const memes = connues.filter(r => r.empreinte === e); if (memes.length === 1) return memes[0]; }
  if (!lue) return null;
  const memes = connues.filter(r => sortiesDe(r).includes(lue) && String(r.id_fiche || '') === String(id_fiche || ''));
  return memes.length === 1 ? memes[0] : null;
}

// Retour à l'ancien format (sans `id_ligne`) : le contact a été marqué reporté
// comme avant. Ses lignes en cours le sont donc aussi ; sans cela elles
// resteraient « en attente » pour toujours. Ne change rien d'autre.
function solder(mission, idRef, depuis) {
  return db.prepare(`UPDATE modelo_lignes SET statut = 'REPORTE', motif = NULL, retour_le = datetime('now')
    WHERE mission = ? AND id_ref = ? AND depuis = ? AND nature <> 'CREATION' AND statut IN ('EN_ATTENTE', 'ECHEC')`).run(mission, String(idRef), depuis || '').changes;
}
function solderCreation(mission, idRef, ref) {
  return db.prepare(`UPDATE modelo_lignes SET statut = 'REPORTE', motif = NULL, retour_le = datetime('now')
    WHERE mission = ? AND id_ref = ? AND cle = ? AND statut <> 'REPORTE'`).run(mission, String(idRef), `CREATION|${ref}`).changes;
}

// La décision de l'administrateur sur une ligne arrêtée.
// - RENVOYER : elle repart au prochain report, compteur d'échecs à zéro.
// - CLASSER (« classer sans reporter ») : elle ne partira pas dans Modelo, ne
//   repartira plus et ne retient plus le contact. Pas pour une création.
// - NUMERO : pour une création, l'administrateur a créé la recherche lui-même
//   et saisi son numéro ; la ligne est reportée.
// Rend la ligne après, ou null si elle n'est pas arrêtée.
function decider(r, choix, par, motif) {
  if (!r || !arretee(r)) return null;
  const m = String(motif || '').trim().slice(0, 500) || null;
  if (choix === 'RENVOYER') db.prepare(`UPDATE modelo_lignes SET statut = 'EN_ATTENTE', nb_echecs = 0,
    decision = 'RENVOYEE', decision_le = datetime('now'), decision_par = ?, decision_motif = ? WHERE id = ?`).run(par || null, m, r.id);
  else if (choix === 'CLASSER' && r.nature !== 'CREATION') db.prepare(`UPDATE modelo_lignes SET statut = 'CLASSEE',
    decision = 'CLASSEE', decision_le = datetime('now'), decision_par = ?, decision_motif = ? WHERE id = ?`).run(par || null, m, r.id);
  else if (choix === 'NUMERO' && r.nature === 'CREATION') db.prepare(`UPDATE modelo_lignes SET statut = 'REPORTE', motif = NULL,
    decision = 'NUMERO_SAISI', decision_le = datetime('now'), decision_par = ?, decision_motif = ? WHERE id = ?`).run(par || null, m, r.id);
  else return null;
  return parId(r.id_ligne);
}
// Une ligne arrêtée dont une voisine du même fichier est déjà traitée : si on
// la renvoie, elle repart telle qu'elle était sortie (la refabriquer avec les
// appels passés depuis ferait repartir ce que la voisine a déjà porté). Sinon,
// renvoyée, elle est refabriquée à jour. L'écran le dit avant de confirmer.
function voisineTraitee(r) {
  if (r.nature === 'CREATION') return false;
  const s = sortiesDe(r);
  return lignesDe(r.mission, r.id_ref, r.depuis).some(x => x.id !== r.id && traitee(x) && sortiesDe(x).some(j => s.includes(j)));
}

// La date « jusqu_a » lue dans un retour : « 2026-11-18 10:00:00 »,
// « 2026-11-18T10:00 » ou « 18/11/2026 10:00 » (tableur). Illisible : null.
const dateRetour = (v) => {
  const t = String(v || '').trim(); let m;
  if ((m = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/))) return `${m[1]} ${m[2]}${m[3] || ':00'}`;
  if ((m = t.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})(:\d{2})?$/))) return `${m[3]}-${m[2]}-${m[1]} ${m[4]}${m[5] || ':00'}`;
  return null;
};

// Un fichier vient de sortir avec tout ce qui est daté jusqu'à `borne` (à la
// seconde). La date de report prendra cette valeur au retour, et la suite ne
// reprendra que ce qui est daté APRÈS : un appel enregistré dans la même
// seconde, juste après la sortie du fichier, ne serait ni dans ce fichier ni
// dans les suivants. On ne rend donc la main qu'une fois cette seconde passée :
// le serveur ne traite qu'une demande à la fois, aucun appel ne peut s'écrire
// entre-temps. Une seconde d'attente au plus, au téléchargement seulement.
// `maintenant` et `dormir` se remplacent dans les essais.
function attendreApres(borne, { maintenant = () => db.prepare("SELECT datetime('now') d").get().d,
  dormir = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  let tours = 0;
  while (borne && maintenant() <= borne && tours < 200) { dormir(20); tours++; }
  return tours;
}

// --- L'accord de Loïck sur les lignes sensibles (lot 3, 09/12/2026) -----------
//
// Certaines lignes demandent son oui avant d'être saisies dans Modelo quand le
// fichier ne passe plus par ses mains (échange automatique) : changement de
// consultant, création d'une recherche, « à proposer à Loïck ». Ne le demandent
// PAS : la note, la mise à jour d'une recherche, l'archivage simple (décision du
// 09/12/2026), ni la fusion (elle ne sort qu'une fois validée à l'écran
// « Fusions à valider » : elle a déjà son oui).
// L'accord est porté par la ligne suivie : il vaut pour ce contenu-là. Un appel
// de plus qui change la ligne en fait une autre, sans accord.
// - OUI : la ligne s'applique telle quelle.
// - SANS : elle s'applique sans sa partie sensible (colonnes ci-dessous). Pas
//   pour une création : la refuser reviendrait à ne rien appliquer ; on la laisse
//   en attente, ou on saisit son numéro si elle a été créée à la main.
// Le téléchargement à la main n'en tient pas compte : le fichier que Loïck
// remet lui-même vaut accord, comme avant.
//
// DÉCISION DE LOÏCK DU 10/12/2026 : « je ne veux plus qu'il y en ait. Le plus
// simple et autonome possible. » Plus aucune ligne n'attend son accord : la
// liste des cas soumis (`reglages.soumis`) est vide, tout part et se saisit au
// premier passage. Le mécanisme reste en place, éteint ; pour remettre un cas
// sous accord, ajouter son code ici (CREATION, CONSULTANT, PROPOSITION). La
// fusion garde son écran « Fusions à valider » : elle ne se défait pas.
const reglages = { soumis: new Set() };
const plein = (v) => String(v ?? '').trim() !== '';
const COLONNES_SENSIBLES = { ACQ: ['nego_contact_cible', 'nego_fiche_cible', 'a_proposer_a_loick'], OPE: ['a_proposer_a_loick'] };
function raisonsSensibles(mission, contenu) {
  const l = contenu || {}, r = [];
  if (mission === 'ACQ') {
    if (plein(l.creer_fiche)) r.push({ code: 'CREATION', texte: 'création d’une recherche dans Modelo' });
    if (plein(l.nego_contact_cible)) r.push({ code: 'CONSULTANT', texte: `le contact passe à ${String(l.nego_contact_cible).trim()}` });
    if (plein(l.nego_fiche_cible) && !plein(l.creer_fiche)) r.push({ code: 'CONSULTANT', texte: `la recherche passe à ${String(l.nego_fiche_cible).trim()}` });
  }
  if (plein(l.a_proposer_a_loick)) r.push({ code: 'PROPOSITION', texte: `à vous proposer : ${String(l.a_proposer_a_loick).trim()}` });
  return r.filter(x => reglages.soumis.has(x.code));
}
const contenuDe = (r) => { try { return JSON.parse(r.contenu || '{}') || {}; } catch { return {}; } };
// Ce qu'il faut savoir d'une ligne telle qu'elle sort : attend-elle son oui ?
// `idLigne` vide (ligne jamais sortie) : elle attend, si elle est sensible.
function etatAccord(mission, ligne) {
  const raisons = raisonsSensibles(mission, ligne);
  if (!raisons.length) return { sensible: false, attend: false, sans: false, raisons };
  const r = plein(ligne.id_ligne) ? parId(ligne.id_ligne) : null;
  const accord = r && r.mission === mission ? r.accord : null;
  return { sensible: true, attend: !accord, sans: accord === 'SANS', raisons };
}
// Les lignes sensibles déjà sorties et encore à passer : celles qui attendent
// (`accord` vide) et celles déjà tranchées (pour pouvoir changer d'avis).
// Une ligne ordinaire dont le contenu a changé depuis (un appel de plus) a été
// remplacée par une autre, sous un autre identifiant : l'ancienne reste « en
// attente » en base mais ne sortira plus. On ne garde que les lignes du dernier
// fichier sorti pour leur personne (les créations, suivies à part, restent).
function courantes(lignes) {
  const dernier = new Map(), groupe = (r) => `${r.id_ref}|${r.depuis}`, fin = (r) => sortiesDe(r).slice().sort().pop() || '';
  for (const r of lignes) if (r.nature !== 'CREATION' && fin(r) > (dernier.get(groupe(r)) || '')) dernier.set(groupe(r), fin(r));
  return lignes.filter(r => r.nature === 'CREATION' || fin(r) === (dernier.get(groupe(r)) || ''));
}
const enRoute = (mission) => courantes(db.prepare(`SELECT * FROM modelo_lignes WHERE mission = ? AND (statut = 'EN_ATTENTE' OR (statut = 'ECHEC' AND nb_echecs < ?)) ORDER BY id`).all(mission, MAX_ECHECS));
function lignesSensibles(mission) {
  return enRoute(mission).map(r => ({ ...r, raisons: raisonsSensibles(mission, contenuDe(r)) })).filter(r => r.raisons.length);
}
// Rend la ligne après, ou une erreur lisible.
function accorder(r, valeur, par) {
  if (!r || !aPasser(r)) return { erreur: 'Cette ligne n’attend plus d’accord.' };
  if (!['OUI', 'SANS'].includes(valeur)) return { erreur: 'Accord attendu : OUI ou SANS.' };
  if (!raisonsSensibles(r.mission, contenuDe(r)).length) return { erreur: 'Cette ligne ne demande pas d’accord.' };
  if (valeur === 'SANS' && r.nature === 'CREATION') return { erreur: 'Une création de recherche ne s’applique pas « sans » : laissez-la en attente, ou saisissez son numéro si vous l’avez créée vous-même.' };
  db.prepare("UPDATE modelo_lignes SET accord = ?, accord_par = ?, accord_le = datetime('now') WHERE id = ?").run(valeur, par || null, r.id);
  return { ligne: parId(r.id_ligne) };
}
// Le tableau de suivi d'une mission : où en sont les lignes sorties.
function compteurs(mission) {
  const n = { envoyees: 0, reportees: 0, en_echec: 0, arretees: 0, classees: 0, attendent_accord: 0 };
  for (const r of db.prepare(`SELECT statut, COUNT(*) n FROM modelo_lignes WHERE mission = ? AND statut IN ('REPORTE', 'CLASSEE') GROUP BY statut`).all(mission))
    n[r.statut === 'REPORTE' ? 'reportees' : 'classees'] = r.n;
  n.arretees = db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE mission = ? AND statut = 'ECHEC' AND nb_echecs >= ?").get(mission, MAX_ECHECS).n;
  for (const r of enRoute(mission)) {
    if (r.statut === 'ECHEC') n.en_echec++; else n.envoyees++;
    if (!r.accord && raisonsSensibles(mission, contenuDe(r)).length) n.attendent_accord++;
  }
  return n;
}

// Les lignes classées sans report, les plus récentes d'abord : pour le suivi.
const classees = (mission, limite = 50) => db.prepare(`SELECT id_ligne, id_ref, nature, id_fiche, decision_le, decision_par, decision_motif, motif
  FROM modelo_lignes WHERE mission = ? AND statut = 'CLASSEE' ORDER BY decision_le DESC, id DESC LIMIT ?`).all(mission, limite);

module.exports = { MAX_ECHECS, empreinte, arretee, aPasser, traitee, sortiesDe, parId, lignesDe, emission, creation, preparerLot, preparerCreation,
  noterRetour, emissionDe, emissionClose, rattacher, solder, solderCreation, decider, classees, voisineTraitee, dateRetour, attendreApres,
  reglages, COLONNES_SENSIBLES, raisonsSensibles, etatAccord, lignesSensibles, accorder, compteurs };
