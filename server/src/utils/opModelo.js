// Report vers Modelo : ce que l'appli a recueilli, au format convenu avec
// la conversation « Exploration Modelo » (04/11/2026), qui le saisit fiche par
// fiche dans le navigateur de Loïck. Une note de suivi par fiche et par
// passage, rédigée ici ; les champs (adresse, e-mail, stop) avec leur valeur
// « avant » pour que le report refuse d'écraser une fiche modifiée entre-temps.
const { db } = require('../database');
const L = require('./modeloLignes');

const SANS_CONTACT = new Set(['REPONDEUR', 'PAS_DE_REPONSE']);
const ISSUE_TEXTE = {
  JOINT: 'Joint.',
  REFUS_FERME: 'Refus de démarchage : ne plus appeler ni écrire.',
  DECEDE: 'Personne décédée.',
  ERREUR_IDENTITE: 'Pas la bonne personne au bout du fil.',
};
const SITUATION_TEXTE = { PROPRIETAIRE: 'propriétaire', LOCATAIRE: 'locataire', HEBERGE: 'hébergé', BAILLEUR: 'bailleur', AUTRE: 'autre' };
const PROJET_TEXTE = { VENTE: 'vente', ACHAT: 'achat', INVESTISSEMENT: 'investissement', MISE_EN_LOCATION: 'mise en location', AUTRE: 'autre', AUCUN: null };

const jjmm = (sql) => { const d = depuis(sql); return d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) : ''; };
const jjmmaaaa = (sql) => { const d = depuis(sql); return d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''; };
function depuis(sql) {
  if (!sql) return null;
  // UTC 'AAAA-MM-JJ HH:MM:SS' ; un rappel_le local 'AAAA-MM-JJTHH:MM' se lit tel quel.
  const d = sql.includes('T') && sql.length === 16 ? new Date(sql) : new Date(sql.replace(' ', 'T') + (sql.length > 10 ? 'Z' : 'T12:00:00'));
  return isNaN(d) ? null : d;
}
const maj = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
const diff = (avant, apres) => {
  const a = (avant || '').trim(), b = (apres || '').trim();
  return b && b.toLowerCase() !== a.toLowerCase() ? b : '';
};

// Les fiches qui ont du nouveau depuis leur dernier report : un appel avec
// contact (joint, rappel, refus, décédé, faux numéro, erreur d'identité) ou
// une saisie sur la fiche (adresse, NPAI, résultat) postérieurs à la date du
// dernier report. Depuis le 13/11 (demande de Loïck), les tentatives seules
// (pas de réponse, répondeur, SMS envoyé) ouvrent aussi une note « Non
// joint. Tentatives : … » : avant, elles n'apparaissaient dans Modelo qu'au
// premier contact abouti, et un client jamais joint n'y laissait aucune trace.
function fichesAReporter() {
  const contacts = db.prepare(`
    SELECT c.*, r.updated_at AS resultat_le, r.adresse_maj, r.complement_maj, r.code_postal_maj, r.commune_maj,
           r.email_maj, r.tel_portable_maj, r.tel_fixe_maj, r.toujours_proprietaire, r.revendu_quand, r.revendu_par_qui, r.statut_actuel, r.situations,
           r.situation_autre, r.investissement_locatif, r.projet, r.projet_type, r.projet_autre, r.projet_echeance,
           r.actualisation, r.date_rdv, r.soiree, r.panneau, r.fiche_confirmee, r.npai AS r_npai,
           r.recommandation_nom, r.recommandation_tel, r.recommandation_email, r.recommandation_motif, r.recommandation_mode
    FROM op_contacts c LEFT JOIN op_resultats r ON r.id_modelo = c.id_modelo`).all();
  const appelsDe = db.prepare(`SELECT * FROM op_appels WHERE id_modelo = ? AND horodatage > ? ORDER BY horodatage ASC, id ASC`);
  // Qui a signalé le courrier revenu : le journal (depuis le 04/11), à défaut
  // la personne qui a saisi les premiers retours avant le journal.
  const auteurNpai = db.prepare(`SELECT auteur FROM op_journal WHERE id_modelo = ? AND action = 'NPAI' ORDER BY le DESC LIMIT 1`);
  const SAISIE_NPAI_AVANT_JOURNAL = 'Loïck FERRUCCI';

  // Les réponses reçues par mail pour la soirée (26/11/2026) : elles ouvrent
  // une note elles aussi, et une désinscription fait remonter les deux stops.
  const reponsesDe = db.prepare(`SELECT reponse, participants, recue_le, created_at FROM op_reponses_soiree
    WHERE id_modelo = ? AND annulee_le IS NULL AND created_at > ? ORDER BY created_at, id`);

  const fiches = []; const recommandations = [];
  for (const c of contacts) {
    const depuisLe = c.modelo_reporte_le || '';
    const appels = appelsDe.all(c.id_modelo, depuisLe);
    const reponsesMail = reponsesDe.all(c.id_modelo, depuisLe);
    const avecContact = appels.filter(a => !SANS_CONTACT.has(a.issue));
    const tentatives = appels.filter(a => SANS_CONTACT.has(a.issue));
    const resultatNouveau = !!(c.resultat_le && c.resultat_le > depuisLe);
    if (!avecContact.length && !resultatNouveau && !tentatives.length && !reponsesMail.length) continue;

    const dernier = avecContact[avecContact.length - 1] || null;
    // Sans appel : le conseiller de la fiche ; sans conseiller (fiche à
    // répartir), la personne qui a signalé le courrier revenu. Jamais un nom
    // générique : Modelo réattribue la fiche à qui agit dessus.
    const derniereTentative = tentatives[tentatives.length - 1] || null;
    const agent = dernier?.conseiller || derniereTentative?.conseiller || c.conseiller
      || auteurNpai.get(c.id_modelo)?.auteur || SAISIE_NPAI_AVANT_JOURNAL;
    const dateNote = dernier?.horodatage || (resultatNouveau ? c.resultat_le : null) || derniereTentative?.horodatage || reponsesMail[reponsesMail.length - 1]?.created_at || c.resultat_le;

    const parts = [];
    if (dernier) {
      if (dernier.issue === 'A_RAPPELER') {
        const r = depuis(dernier.rappel_le);
        parts.push(`Joint, à rappeler${r ? ` le ${r.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} à ${r.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h')}` : ''}.`);
      } else if (dernier.issue === 'FAUX_NUMERO') {
        parts.push(`Faux numéro${c.tel_portable || c.tel_fixe ? ` (${c.tel_portable || c.tel_fixe})` : ''}.`);
      } else parts.push(ISSUE_TEXTE[dernier.issue] || `${maj(dernier.issue.toLowerCase().replace(/_/g, ' '))}.`);
    }
    if (c.r_npai === 1 || c.npai === 1) parts.push('Courrier du président revenu (NPAI).');
    const situ = (c.situations || c.statut_actuel || '').split(',').filter(Boolean).map(s => SITUATION_TEXTE[s] || s.toLowerCase());
    if (situ.length) parts.push(maj(situ.join(' et ')) + (c.situation_autre ? ` (${c.situation_autre})` : '') + '.');
    if (c.toujours_proprietaire === 1) parts.push('Toujours propriétaire du bien.');
    if (c.toujours_proprietaire === 0) parts.push(`N'est plus propriétaire du bien${c.revendu_quand ? `, revendu ${c.revendu_quand}` : ''}${c.revendu_par_qui ? ` par ${c.revendu_par_qui}` : ''}.`);
    if (c.investissement_locatif === 1) parts.push('Achat réalisé en investissement locatif.');
    if (c.investissement_locatif === 0) parts.push('Achat pour y habiter.');
    const projet = c.projet_type || c.projet;
    if (projet === 'AUCUN') parts.push('Aucun projet.');
    else if (projet) parts.push(`Projet : ${PROJET_TEXTE[projet] || projet.toLowerCase()}${c.projet_autre ? ` (${c.projet_autre})` : ''}${c.projet_echeance ? ` d'ici ${c.projet_echeance} mois` : ''}.`);
    if (c.actualisation === 'ACCEPTEE') parts.push(`Actualisation de la valeur acceptée${c.date_rdv ? `, RDV le ${jjmm(c.date_rdv)}` : ''}.`);
    if (c.actualisation === 'A_REPROPOSER') parts.push('Actualisation à reproposer.');
    if (c.actualisation === 'REFUSEE') parts.push('Actualisation refusée.');
    if (c.soiree === 1) parts.push('Soirée du 3 décembre : oui.');
    if (c.panneau === 1) parts.push('Panneau « Vendu par Le Quai » : oui.');
    if (c.fiche_confirmee === 1 && !c.adresse_maj) parts.push('Coordonnées confirmées.');
    if (c.adresse_maj) parts.push(`Nouvelle adresse : ${[c.adresse_maj, c.complement_maj, c.code_postal_maj, c.commune_maj].filter(Boolean).join(', ')}.`);
    if (diff(c.email, c.email_maj)) parts.push(`Nouvel e-mail : ${c.email_maj}.`);
    if (diff(c.tel_portable, c.tel_portable_maj)) parts.push(`Nouveau portable : ${c.tel_portable_maj}.`);
    if (diff(c.tel_fixe, c.tel_fixe_maj)) parts.push(`Nouveau fixe : ${c.tel_fixe_maj}.`);
    if (c.recommandation_nom) parts.push(`Recommandation : ${c.recommandation_nom} (voir fichier des recommandations).`);
    if (dernier?.notes) parts.push(`Note : « ${dernier.notes.trim()} »`);
    // Appels dans le vide d'un côté, SMS de l'autre : format demandé par la
    // conversation Modelo le 13/11 (« Non joint. SMS envoyé le 13/11. »).
    const essais = tentatives.filter(a => a.canal !== 'SMS');
    const sms = tentatives.filter(a => a.canal === 'SMS');
    if (essais.length) parts.push('Tentatives : ' + essais.map(a => `${jjmm(a.horodatage)} ${a.issue === 'REPONDEUR' ? 'répondeur' : 'pas de réponse'}`).join(', ') + '.');
    for (const a of sms) parts.push(`SMS envoyé le ${jjmm(a.horodatage)}${a.sms_texte ? ` : « ${a.sms_texte.trim().replace(/\s+/g, ' ')} »` : '.'}`);

    const avantReponses = parts.length;
    const jourFr = (j) => String(j || '').slice(0, 10).split('-').reverse().join('/');
    for (const r of reponsesMail) parts.push(r.reponse === 'OUI' ? `Soirée du 3 décembre : a confirmé sa présence par mail le ${jourFr(r.recue_le)}${r.participants ? ` (${r.participants} personne${r.participants > 1 ? 's' : ''})` : ''}.`
      : r.reponse === 'NON' ? `Soirée du 3 décembre : a répondu non par mail le ${jourFr(r.recue_le)}.`
      : `S’est désinscrit de nos listes de diffusion le ${jourFr(r.recue_le)} : stop mail et stop téléphone.`);

    // Rien à dire : une ligne de résultat vide (un essai d'avant l'opération)
    // ou une saisie sans contenu. Pas de note vide dans Modelo.
    if (!parts.length) continue;
    // Pas de conversation, mais des informations saisies : le dire en tête,
    // pour que la note ne se lise pas comme un appel abouti.
    if (!dernier && !(c.r_npai === 1 || c.npai === 1)) {
      const seulementTentatives = tentatives.length && avantReponses === (essais.length ? 1 : 0) + sms.length;
      // Une réponse par mail, sans rien d'autre : pas d'en-tête, la phrase se suffit.
      if (avantReponses > 0 || tentatives.length) parts.unshift(seulementTentatives ? 'Non joint.'
        : tentatives.length ? 'Non joint. Infos connues de l’agent :' : 'Sans appel. Infos saisies par l’agent :');
    }

    const refus = dernier?.issue === 'REFUS_FERME' || c.stop_telephone === 1 && avecContact.some(a => a.issue === 'REFUS_FERME');
    const proposer = [];
    if (dernier?.issue === 'DECEDE') proposer.push('Archiver la fiche (décédé)');
    if (dernier?.issue === 'FAUX_NUMERO') proposer.push(`Retirer le numéro ${c.tel_portable || c.tel_fixe || ''}`.trim());
    if (dernier?.issue === 'ERREUR_IDENTITE') proposer.push('Identité à vérifier');
    if (c.recommandation_nom) proposer.push('Recommandation à créer (fichier des recommandations)');

    fiches.push({
      id_modelo: c.id_modelo, nom: c.nom, prenom: c.prenom || '', agent,
      date_note: depuis(dateNote) ? depuis(dateNote).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-') : '',
      commentaire: `[OPÉ ANCIENS CLIENTS 2026] [${jjmmaaaa(dateNote)} — ${agent}] ${parts.join(' ')}`.trim(),
      stop_tel: (c.stop_telephone === 1 || refus) ? 1 : 0,
      stop_mail: (c.stop_mail === 1 || refus) ? 1 : 0,
      email_avant: c.email || '', email_apres: diff(c.email, c.email_maj),
      tel_port_avant: c.tel_portable || '', tel_port_apres: diff(c.tel_portable, c.tel_portable_maj),
      tel_fixe_avant: c.tel_fixe || '', tel_fixe_apres: diff(c.tel_fixe, c.tel_fixe_maj),
      adresse_avant: c.adresse || '', adresse_apres: diff(c.adresse, c.adresse_maj),
      cp_avant: c.code_postal || '', cp_apres: c.adresse_maj ? diff(c.code_postal, c.code_postal_maj) : '',
      commune_avant: c.commune || '', commune_apres: c.adresse_maj ? diff(c.commune, c.commune_maj) : '',
      a_proposer_a_loick: proposer.join(' ; '),
      // Pour le marquage : la date du dernier élément inclus.
      jusqu_a: [dernier?.horodatage, c.resultat_le, tentatives[tentatives.length - 1]?.horodatage, reponsesMail[reponsesMail.length - 1]?.created_at].filter(Boolean).sort().pop(),
    });
    if (c.recommandation_nom) recommandations.push({
      id_modelo: c.id_modelo, client: `${c.prenom || ''} ${c.nom}`.trim(), agent,
      nom: c.recommandation_nom, tel: c.recommandation_tel || '', email: c.recommandation_email || '',
      motif: c.recommandation_motif || '', qui_fait_le_lien: c.recommandation_mode === 'IL_FAIT_LE_LIEN' ? 'le client' : 'l’agent',
    });
  }
  fiches.sort((a, b) => a.agent.localeCompare(b.agent) || a.nom.localeCompare(b.nom));
  return { fiches, recommandations };
}

// Le report tel qu'il sort, avec un `id_ligne` par fiche (08/12/2026, voir
// modeloLignes.js). Une fiche = une ligne (sa note de suivi) :
// - reportée, elle ne repart plus ;
// - en échec, elle repart au report suivant sous le même identifiant tant que
//   son contenu n'a pas changé ; au deuxième échec elle s'arrête et attend une
//   décision de l'administrateur (`arretees`) : d'ici là rien de nouveau ne sort
//   pour cette fiche, même après un appel de plus. Classée sans report, elle
//   ne repart plus, et ce qui arrive ensuite repart normalement.
// `enregistrer` : vrai quand le fichier sort vraiment ; sinon rien n'est écrit.
// Les recommandations (second fichier) ne changent pas.
function fichesSuivies({ enregistrer = false } = {}) {
  const { fiches, recommandations } = fichesAReporter();
  const depuis = db.prepare('SELECT modelo_reporte_le d FROM op_contacts WHERE id_modelo = ?');
  const sorties = [], arretees = [];
  db.transaction(() => {
    for (const f of fiches) {
      // Le contenu métier : tout sauf `jusqu_a`, qui ne dit rien de la saisie à faire.
      const colonnes = Object.keys(f).filter(k => k !== 'jusqu_a' && k !== 'id_ligne');
      const r = L.preparerLot('OPE', f.id_modelo, depuis.get(f.id_modelo)?.d,
        [{ ligne: f, nature: 'NOTE', id_fiche: f.id_modelo, empreinte: L.empreinte(f, colonnes), jusqu_a: f.jusqu_a || '' }], { enregistrer });
      sorties.push(...r.emises);
      for (const a of r.arretees) arretees.push({ id_ligne: a.id_ligne, id_modelo: f.id_modelo, nom: f.nom, prenom: f.prenom, motif: a.motif, echecs: a.nb_echecs, retour_le: a.retour_le });
    }
  })();
  // Les notes classées sans report par l'administrateur, avec leur motif.
  const nomDe = db.prepare('SELECT nom, prenom FROM op_contacts WHERE id_modelo = ?');
  const classees = L.classees('OPE').map(x => ({ id_ligne: x.id_ligne, id_modelo: x.id_ref, ...(nomDe.get(x.id_ref) || {}), le: x.decision_le, par: x.decision_par, motif: x.decision_motif }));
  return { fiches: sorties, recommandations, arretees, classees };
}

// Le même calcul, pour l'affichage seulement (compteurs de l'administrateur) :
// gardé quelques secondes et refait dès qu'une écriture a eu lieu dans la base.
// L'export du fichier et le retour ne passent jamais par ici.
let memoire = null;
function apercu() {
  const ecritures = db.prepare('SELECT total_changes() n').get().n;
  if (memoire && memoire.ecritures === ecritures && Date.now() - memoire.le < 5000) return memoire.suivi;
  const suivi = fichesSuivies();
  memoire = { ecritures, le: Date.now(), suivi };
  return suivi;
}

// Les colonnes du fichier de report, dans l'ordre. Les mêmes que COLS_REPORT de
// l'écran (ListingPage.jsx) : un essai vérifie que les deux listes ne divergent pas.
const COLONNES_REPORT = ['id_modelo', 'nom', 'prenom', 'agent', 'date_note', 'commentaire', 'stop_tel', 'stop_mail',
  'email_avant', 'email_apres', 'tel_port_avant', 'tel_port_apres', 'tel_fixe_avant', 'tel_fixe_apres',
  'adresse_avant', 'adresse_apres', 'cp_avant', 'cp_apres', 'commune_avant', 'commune_apres', 'a_proposer_a_loick', 'jusqu_a', 'id_ligne'];

module.exports = { fichesAReporter, fichesSuivies, apercu, COLONNES_REPORT };
