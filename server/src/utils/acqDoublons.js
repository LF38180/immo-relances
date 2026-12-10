// Mission Acquéreurs : l'issue « Doublon » de la fiche d'appel (09/12/2026).
//
// L'appelante ouvre une fiche et reconnaît une personne qui a déjà un autre
// contact dans Modelo. Elle cherche ce contact, le choisit, valide : la fiche
// ouverte sort de la file pour de bon, sans validation de l'administration.
// Rien n'est effacé. Un doublon n'est pas un appel : aucune ligne dans
// acq_appels, donc aucun compteur d'appels ni de « joints » ne bouge.
//
// L'état est porté par deux choses, écrites dans la même transaction :
// - acq_contacts.statut = 'DOUBLON' (un statut de sortie comme les autres :
//   la file l'écarte, un réimport ne touche jamais au statut) ;
// - une ligne dans acq_doublons, qui dit de qui c'est le doublon et garde le
//   statut d'avant. L'annulation (« Remettre dans la file », côté
//   administration) pose `annule_le` et rend le statut d'avant.
const { db } = require('../database');
const { cleTel } = require('../blocs');
const { sansAccent, LIBELLES_EXCLUSION } = require('./acqImport');
const A = require('./acqRegles');

const MAX_RESULTATS = 20;
const LIB_STATUT = { REQUALIFIE: 'requalifié', EN_PAUSE: 'projet en pause', ABANDONNE: 'projet abandonné', DEJA_ACHETE: 'a déjà acheté',
  SANS_REPONSE: 'sans réponse après 4 tentatives', NE_PLUS_CONTACTER: 'ne souhaite plus être contacté', ERREUR_IDENTITE: 'pas la bonne personne',
  DECEDE: 'décédé', FAUX_NUMERO: 'faux numéro', DOUBLON: 'doublon' };

// Le signalement en cours d'une fiche (non annulé), ou null.
const actif = (idContact) => db.prepare('SELECT * FROM acq_doublons WHERE id_contact = ? AND annule_le IS NULL ORDER BY id DESC LIMIT 1').get(String(idContact)) || null;
// Un contact d'essai : son nom commence par ZZTEST (les seuls que l'administration peut effacer).
const estEssai = (c) => /^ZZTEST/i.test(String(c?.nom || '').trim());
const nomDe = (c) => [c?.nom, c?.prenom].map(x => String(x || '').trim()).filter(Boolean).join(' ');

// « Doublon de Nom Prénom (n° X) », « Doublon du contact n° X », ou « Doublon,
// contact non retrouvé » : le motif affiché à l'administration.
function motif(d) {
  if (!d) return null;
  if (d.non_retrouve) return 'Doublon, contact non retrouvé';
  const num = d.id_contact_garde || d.numero_saisi;
  const g = d.id_contact_garde ? db.prepare('SELECT nom, prenom FROM acq_contacts WHERE id_contact = ?').get(d.id_contact_garde) : null;
  return nomDe(g) ? `Doublon de ${nomDe(g)} (n° ${num})` : `Doublon du contact n° ${num}`;
}

// Tous les contacts de la mission, tels que la recherche les montre. Tout est
// lu d'un coup (quelques milliers de lignes) : la comparaison sans casse ni
// accents se fait ici, SQLite ne sait pas la faire.
function tous() {
  const contacts = db.prepare(`SELECT c.id_contact, c.civilite, c.nom, c.prenom, c.societe, c.tel_portable, c.tel_fixe, c.email, c.commune,
      c.suivi_par, c.madame_fichier, c.exclu, c.statut, c.stop_tel,
      (SELECT COUNT(*) FROM acq_appels a WHERE a.id_contact = c.id_contact) AS appels,
      (SELECT h.motif FROM acq_hors_mission h WHERE h.id_contact = c.id_contact AND h.leve_le IS NULL) AS sorti_motif
    FROM acq_contacts c ORDER BY c.nom, c.prenom, c.id_contact`).all();
  const fiches = new Map();
  for (const f of db.prepare(`SELECT id_fiche, id_contact, id_modelo_cree, creee_appli, type_recherche, type_bien, budget_min, budget_max,
      communes, codes_postaux, localisation_mode, decision FROM acq_fiches ORDER BY id_fiche`).all()) {
    if (!fiches.has(f.id_contact)) fiches.set(f.id_contact, []);
    fiches.get(f.id_contact).push(f);
  }
  const doublons = new Set(db.prepare('SELECT id_contact FROM acq_doublons WHERE annule_le IS NULL').all().map(x => x.id_contact));
  return { contacts, fiches, doublons };
}

// Où en est ce contact dans la mission, en une phrase.
function etat(c, estDoublon) {
  if (estDoublon || c.statut === 'DOUBLON') return { code: 'DOUBLON', libelle: 'Déjà marqué doublon' };
  if (c.exclu) return { code: 'SORTI', libelle: `Sorti de la file : ${LIBELLES_EXCLUSION[c.exclu] || c.exclu}${c.sorti_motif ? ` (${c.sorti_motif})` : ''}` };
  if (c.stop_tel) return { code: 'SORTI', libelle: 'Sorti de la file : stop téléphone' };
  if (A.STATUTS_FINAUX.includes(c.statut)) return { code: 'TRAITE', libelle: `Déjà traité : ${LIB_STATUT[c.statut] || c.statut}` };
  if (c.statut === 'A_RAPPELER') return { code: 'FILE', libelle: 'Dans la file, à rappeler' };
  return { code: 'FILE', libelle: c.appels ? `Dans la file, déjà appelé (${c.appels} fois)` : 'Dans la file, jamais appelé' };
}

function vue(c, base) {
  return {
    id_contact: c.id_contact, civilite: c.civilite, nom: c.nom, prenom: c.prenom, tel_portable: c.tel_portable, tel_fixe: c.tel_fixe,
    email: c.email, commune: c.commune,
    // Le consultant qui suit le contact dans Modelo ; à défaut, qui le traite dans la mission.
    suivi_par: c.suivi_par || null, madame_fichier: c.madame_fichier || null,
    etat: etat(c, base.doublons.has(c.id_contact)),
    // Un contact déjà marqué doublon ne peut pas être celui qu'on garde.
    choisissable: !(base.doublons.has(c.id_contact) || c.statut === 'DOUBLON'),
    recherches: (base.fiches.get(c.id_contact) || []).map(f => ({
      // Un projet saisi dans l'appli et pas encore créé dans Modelo n'a pas de numéro.
      numero: f.id_modelo_cree || (f.creee_appli === 1 ? null : f.id_fiche),
      type_recherche: f.type_recherche, type_bien: f.type_bien, budget_min: f.budget_min, budget_max: f.budget_max,
      secteur: f.localisation_mode === 'zone dessinée sur la carte' ? 'zone dessinée sur la carte' : (f.communes || f.codes_postaux || null),
      // Ce que l'appli en sait : archivée (ou fusionnée) par la mission, sinon active.
      archivee: ['ARCHIVER', 'FUSIONNER'].includes(f.decision),
    })),
  };
}

const chiffresTel = (t) => { let n = String(t || '').replace(/\D/g, '');
  if (n.startsWith('0033')) n = '0' + n.slice(4); else if (n.startsWith('33') && n.length >= 5) n = '0' + n.slice(2);
  return n; };

// Les contacts qui ont le même téléphone ou le même e-mail que la fiche ouverte.
function memesCoordonnees(contact, base = tous()) {
  const tels = [cleTel(contact.tel_portable), cleTel(contact.tel_fixe)].filter(Boolean);
  const mail = sansAccent(contact.email);
  if (!tels.length && !mail) return [];
  return base.contacts.filter(c => c.id_contact !== contact.id_contact && estEssai(c) === estEssai(contact)
    && ([cleTel(c.tel_portable), cleTel(c.tel_fixe)].some(t => t && tels.includes(t)) || (mail && sansAccent(c.email) === mail)))
    .slice(0, MAX_RESULTATS).map(c => vue(c, base));
}

// La recherche libre : nom, prénom, téléphone, e-mail, numéro Modelo du contact
// ou d'une de ses recherches. Sans casse ni accents, deux caractères au moins.
// Porte sur tous les contacts de la mission, sortis de la file compris, sauf
// la fiche ouverte. (La corbeille de la mission ne contient que des lots
// entiers vidés : ses contacts ne sont plus dans acq_contacts, ils ne peuvent
// pas ressortir ici.)
function chercher(q, saufId, base = tous()) {
  const texte = sansAccent(q);
  if (texte.replace(/\s/g, '').length < 2) return { resultats: [], trop: false, court: true };
  const numerique = /^[\d\s.+()-]+$/.test(String(q).trim());
  const chiffres = String(q).replace(/\D/g, ''), tel = chiffresTel(q);
  const mots = texte.split(' ').filter(Boolean);
  // De la ponctuation seule (« .. », « +- ») ne cherche rien.
  if (numerique && !chiffres) return { resultats: [], trop: false, court: false };
  const exacts = [], autres = [];
  // Les contacts d'essai (nom en ZZTEST) ne se mêlent pas aux vrais : une vraie
  // fiche ne les voit pas, une fiche d'essai ne voit qu'eux.
  const essai = estEssai(base.contacts.find(c => c.id_contact === String(saufId)));
  for (const c of base.contacts) {
    if (c.id_contact === String(saufId) || estEssai(c) !== essai) continue;
    const fiches = base.fiches.get(c.id_contact) || [];
    if (numerique) {
      if (c.id_contact === chiffres || fiches.some(f => f.id_fiche === chiffres || String(f.id_modelo_cree || '') === chiffres)) { exacts.push(c); continue; }
      if (chiffres.length >= 4 && [c.tel_portable, c.tel_fixe].map(chiffresTel).some(t => t && (t.includes(tel) || t.includes(chiffres)))) autres.push(c);
      continue;
    }
    const foin = sansAccent(`${c.nom || ''} ${c.prenom || ''} ${c.societe || ''} ${c.email || ''}`);
    if (mots.every(m => foin.includes(m))) autres.push(c);
  }
  const trouves = [...exacts, ...autres];
  return { resultats: trouves.slice(0, MAX_RESULTATS).map(c => vue(c, base)), trop: trouves.length > MAX_RESULTATS, court: false };
}

// La validation. `corps` : { id_contact_garde } ou { numero } ou
// { non_retrouve: true }, et `note`. Rend { ok, ... } ou { statut, error }.
function valider(contact, corps, moi) {
  const b = corps || {};
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().replace(/\s*\n+\s*/g, ' ').slice(0, 1000) : null;
  const choix = [b.id_contact_garde != null && String(b.id_contact_garde).trim() !== '', b.numero != null && String(b.numero).trim() !== '', b.non_retrouve === true].filter(Boolean).length;
  if (choix !== 1) return { statut: 400, error: 'Choisissez le contact gardé, ou saisissez son numéro Modelo, ou cochez « Doublon, contact non retrouvé ».' };
  if (contact.statut === 'DOUBLON' || actif(contact.id_contact)) return { statut: 409, error: 'Cette fiche est déjà marquée doublon.' };

  // Le contact gardé d'un autre doublon ne devient pas doublon à son tour : la
  // première fiche renverrait vers une fiche elle-même archivée.
  const garant = db.prepare(`SELECT id_contact FROM acq_doublons WHERE annule_le IS NULL AND non_retrouve = 0
    AND (id_contact_garde = ? OR (id_contact_garde IS NULL AND numero_saisi = ?)) ORDER BY id LIMIT 1`).get(contact.id_contact, contact.id_contact);
  if (garant) return { statut: 409, error: `Cette fiche est le contact gardé du doublon n° ${garant.id_contact}. Il faut d’abord faire remettre cette autre fiche dans la file par l’administration.` };

  let garde = null, numero = null;
  if (b.non_retrouve === true) {
    if (!note) return { statut: 400, error: 'Contact non retrouvé : la note est obligatoire (dites ce que vous savez du doublon).' };
  } else {
    numero = String(b.id_contact_garde != null && String(b.id_contact_garde).trim() !== '' ? b.id_contact_garde : b.numero).trim();
    const saisi = !(b.id_contact_garde != null && String(b.id_contact_garde).trim() !== '');
    if (saisi) {
      if (!/^\d+$/.test(numero)) return { statut: 400, error: 'Le numéro Modelo du contact s’écrit en chiffres seulement.' };
      // « 010 » et « 10 » sont le même contact : les zéros de tête tombent.
      numero = numero.replace(/^0+/, '');
      if (!numero) return { statut: 400, error: 'Indiquez le numéro Modelo du contact gardé.' };
      if (numero.length > 12) return { statut: 400, error: 'Numéro Modelo trop long : 12 chiffres au plus.' };
    }
    if (numero === String(contact.id_contact) || (saisi && numero === String(contact.id_contact).replace(/^0+/, ''))) return { statut: 400, error: 'Une fiche ne peut pas être le doublon d’elle-même.' };
    garde = db.prepare('SELECT id_contact, nom, prenom, statut FROM acq_contacts WHERE id_contact = ?').get(numero) || null;
    if (!garde && !saisi) return { statut: 404, error: 'Le contact choisi est introuvable.' };
    // Un contact d'essai s'efface (ZZTEST) : il ne doit ni écrire sur un vrai
    // contact dans Modelo, ni servir de « contact gardé » à une vraie fiche.
    if (estEssai(contact) && !estEssai(garde)) return { statut: 400, error: 'Cette fiche est un contact d’essai (ZZTEST) : elle ne peut être le doublon que d’un autre contact d’essai présent dans l’appli.' };
    if (!estEssai(contact) && estEssai(garde)) return { statut: 400, error: `Le contact n° ${garde.id_contact} est un contact d’essai (ZZTEST) : il ne peut pas être le contact gardé d’une vraie fiche.` };
    if (garde && (garde.statut === 'DOUBLON' || actif(garde.id_contact)))
      return { statut: 409, error: `Le contact n° ${garde.id_contact} est lui-même marqué doublon : choisissez le contact que l’on garde vraiment.` };
    if (!saisi) numero = null;   // choisi dans la liste : rien n'a été tapé
  }
  const id = db.transaction(() => {
    const r = db.prepare(`INSERT INTO acq_doublons (id_contact, id_contact_garde, numero_saisi, non_retrouve, note, user_id, madame_fichier, statut_avant, rappel_avant, statut_le_avant)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(contact.id_contact, garde ? garde.id_contact : null, numero, b.non_retrouve === true ? 1 : 0, note,
      moi.id, moi.nom_complet, contact.statut || null, contact.rappel_le || null, contact.statut_le || null);
    db.prepare("UPDATE acq_contacts SET statut = 'DOUBLON', statut_le = datetime('now'), rappel_le = NULL WHERE id_contact = ?").run(contact.id_contact);
    return r.lastInsertRowid;
  })();
  return { ok: true, id, statut_contact: 'DOUBLON', id_contact_garde: garde ? garde.id_contact : null, numero_saisi: numero,
    non_retrouve: b.non_retrouve === true, garde: garde ? { id_contact: garde.id_contact, nom: garde.nom, prenom: garde.prenom } : null };
}

// L'annulation par l'administration : le signalement est gardé, daté, et la
// fiche retrouve le statut qu'elle avait avant. À appeler dans une transaction.
// Rend null s'il n'y avait rien à lever ; sinon `deja_parti` dit si le doublon
// a déjà été écrit dans un fichier de report (Modelo est alors à corriger à la main).
function annuler(contact, par) {
  const d = actif(contact.id_contact);
  if (!d) return null;
  db.prepare("UPDATE acq_doublons SET annule_le = datetime('now'), annule_par = ? WHERE id = ?").run(par || null, d.id);
  // La date du statut est celle d'origine (un signalement d'avant cette colonne
  // n'en a pas gardé : la date du jour, comme avant).
  if (contact.statut === 'DOUBLON') db.prepare("UPDATE acq_contacts SET statut = ?, statut_le = COALESCE(?, datetime('now')), rappel_le = ? WHERE id_contact = ?")
    .run(d.statut_avant || null, d.statut_le_avant || null, d.statut_avant === 'A_RAPPELER' ? d.rappel_avant : null, contact.id_contact);
  const dejaParti = (contact.modelo_reporte_le || '') >= d.le
    || !!db.prepare("SELECT 1 FROM modelo_lignes WHERE mission = 'ACQ' AND id_ref = ? AND derniere_emission >= ?").get(contact.id_contact, d.le);
  return { id: d.id, deja_parti: dejaParti, ...etatApresLevee(contact.id_contact) };
}

// Où est vraiment la fiche une fois le doublon levé : dans la file, ou pas, et
// pourquoi (son statut d'avant, une exclusion, un stop, une opposition).
function etatApresLevee(idContact) {
  const c = db.prepare('SELECT * FROM acq_contacts WHERE id_contact = ?').get(idContact);
  const reste = c.exclu ? (LIBELLES_EXCLUSION[c.exclu] || c.exclu).toLowerCase()
    : A.STATUTS_FINAUX.includes(c.statut) ? (LIB_STATUT[c.statut] || c.statut)
    : c.stop_tel ? 'stop téléphone'
    : A.opposee(c) ? 'a demandé à ne plus être contacté' : null;
  return { dans_la_file: !reste, reste };
}

module.exports = { estEssai, actif, motif, memesCoordonnees, chercher, valider, annuler, tous, MAX_RESULTATS };
