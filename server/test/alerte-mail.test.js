// Alerte par mail à Marine quand un client lui est transmis.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alerte-mail-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'dev';

const { db } = require('../src/database.js');
const I = require('../src/utils/acqImport');
const M = require('../src/utils/acqModelo');
let ok = 0, ko = 0;
const t = (n, f) => { try { f(); console.log('  ok  ', n); ok++; }
  catch (e) { console.log('  KO  ', n, '→', e.message); ko++; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };

db.prepare(`INSERT INTO users (email, password, prenom, nom, role, actif, acces_acquereurs) VALUES
  ('adm@t.fr','x','Ada','Admin','admin',1,0), ('l@t.fr','x','Lila','Essai','conseiller',1,1), ('ma@t.fr','x','Marine','Test','courtage',1,0)`).run();
const express = require('express'), jwt = require('jsonwebtoken');
const app = express(); app.use(express.json({ limit: '5mb' }));
app.use('/acquereurs', require('../src/routes/acqRoutes.js'));
app.use('/courtage', require('../src/routes/courtageRoutes.js'));
const req = async (email, methode, url, corps) => {
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const jeton = jwt.sign({ id: u.id, email: u.email, role: u.role }, process.env.JWT_SECRET);
  const srv = app.listen(0);
  const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, {
    method: methode, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  const j = await r.json().catch(() => null); srv.close();
  return { statut: r.status, corps: j };
};

const ENTETE = 'id_fiche;id_contact;civilite;nom;prenom;tel_portable;stop_tel;stop_mail;type_contact;suivi_par_contact;type_recherche;type_bien;alertes_a_verifier';
const L = (idf, idc, extra = {}) => { const o = { id_fiche: idf, id_contact: idc, civilite: 'Mme', nom: 'NOM' + idc, prenom: 'Zoé',
  tel_portable: '06000000' + idc, stop_tel: 'NON', stop_mail: 'NON', type_contact: 'Acquéreur', type_recherche: 'Achat', type_bien: 'Maison', ...extra };
  return ENTETE.split(';').map(k => o[k] ?? '').join(';'); };

const AL = require('../src/utils/alerteMail');
const envoyes = []; let panne = null;
AL._test({ sendMail: async (m) => { if (panne) { const e = new Error(panne); e.code = 'EAUTH'; throw e; } envoyes.push(m); return { messageId: 'x' }; } });
const attendre = () => new Promise(r => setTimeout(r, 60));
const journal = () => db.prepare('SELECT type, statut, destinataire, erreur, fiche_id FROM courtage_alertes ORDER BY id').all();
I.importer([ENTETE, L('401', '41'), L('402', '42'), L('403', '43'), L('404', '44')].join('\n'), { madameFichier: 'Lila Essai', simulation: false });
const projet = { etat_projet: 'EN_PAUSE', type_bien: 'Appartement/Maison', budget_max: 320000, secteurs: 'Meylan, Corenc', mode_financement: 'Crédit', apport: 40000 };
const clore = (idc, idf, marine, notes) => req('l@t.fr', 'POST', `/acquereurs/contacts/${idc}/cloture`,
  { cle: 'k' + idc, statut_final: 'EN_PAUSE', joint: true, marine, notes, fiches: { [idf]: { decision: 'GARDER', projet } } });
const reglerEnv = (o) => { for (const [k, v] of Object.entries(o)) { if (v == null) delete process.env[k]; else process.env[k] = v; } };

(async () => {
  console.log('\nrien de réglé : aucune alerte, mais la fiche part');
  let r = await clore('41', '401', { proposee: true, accord: true }, 'Premier achat');
  await attendre();
  t('l’appel est enregistré, la fiche est chez Marine', () => { eq(r.statut, 201); eq(r.corps.courtage.ok, true); });
  t('aucun mail', () => eq(envoyes.length, 0));
  t('le journal dit pourquoi', () => { const j = journal(); eq(j.length, 1); eq(j[0].statut, 'NON_CONFIGURE'); eq(/ALERTE_MAIL_ACTIVE/.test(j[0].erreur), true); });
  t('l’état : pas prêt', () => eq(AL.etat().pret, false));

  console.log('\nréglé : le mail part');
  reglerEnv({ ALERTE_MAIL_EXPEDITEUR: 'expediteur@ex.fr', ALERTE_MAIL_MOT_DE_PASSE: 'abcd efgh ijkl mnop', ALERTE_MAIL_ACTIVE: '1' });
  t('sans l’adresse de Marine : toujours pas prêt', () => eq(AL.etat().pret, false));
  r = await req('adm@t.fr', 'POST', '/courtage/alerte/essai');
  t('essai refusé tant que l’adresse manque, et dit pourquoi', () => { eq(r.statut, 409); eq(/adresse d’alerte de Marine/.test(r.corps.error), true); });
  db.prepare("INSERT OR REPLACE INTO parametres (cle, valeur) VALUES ('courtage_mail_alerte', 'marine@ex.fr')").run();
  t('prêt', () => eq(AL.etat().pret, true));
  r = await clore('42', '402', { proposee: true, accord: true }, 'Doit vendre avant d’acheter');
  await attendre();
  const m = envoyes[0];
  t('un mail, à Marine, depuis l’adresse réglée', () => { eq(envoyes.length, 1); eq(m.to, 'marine@ex.fr'); eq(/expediteur@ex\.fr/.test(m.from), true); });
  t('l’objet', () => eq(m.subject, '[Appli] Nouveau client à rappeler pour une simulation'));
  t('il nomme qui transmet et la mission', () => eq(/Lila vient de vous transmettre un client de la Mission Acquéreurs/.test(m.text), true, m.text));
  t('il donne le projet et la note', () => { eq(/Projet : maison ou appartement, budget 320 000 €, secteur Meylan, Corenc/.test(m.text), true, m.text); eq(/Note de Lila : Doit vendre avant d’acheter/.test(m.text), true); });
  t('ni le nom ni le téléphone du client', () => { for (const x of [m.text, m.html]) { eq(/NOM42/i.test(x), false); eq(/Zoé/.test(x), false); eq(/0600000042|06 00 00 00 42/.test(x), false); } });
  t('le lien vers l’appli', () => { eq(/https:\/\/immo-relances-production\.up\.railway\.app/.test(m.text), true); eq(/href="https:\/\/immo-relances-production/.test(m.html), true); });
  t('le mot de passe n’est nulle part dans le mail', () => eq(/abcd|mnop/.test(JSON.stringify(m)), false));
  t('journal : envoyé, rattaché à la fiche', () => { const j = journal().pop(); eq(j.statut, 'ENVOYE'); eq(j.type, 'TRANSMISSION'); eq(j.fiche_id, r.corps.courtage.fiche_id); });

  console.log('\nun seul mail par client');
  const avant = envoyes.length;
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/transmettre', { id_contact: '42', type: 'MARINE' });
  await attendre();
  t('renvoyer un client déjà transmis : pas de second mail', () => { eq(r.statut, 200); eq(envoyes.length, avant); });
  r = await clore('44', '404', { proposee: true, accord: false });
  await attendre();
  t('proposé sans accord : rien ne part', () => eq(envoyes.length, avant));

  console.log('\nle bouton « Envoyer à Marine » de l’admin');
  db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, issue, statut_final, details) VALUES ('43', 'Lila Essai', 'JOINT', 'REQUALIFIE', ?)").run(JSON.stringify({ marine: { proposee: true, accord: true } }));
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/transmettre', { id_contact: '43', type: 'MARINE' });
  await attendre();
  t('il prévient Marine aussi', () => { eq(r.statut, 200); eq(envoyes.length, avant + 1); eq(/Ada vient de vous transmettre/.test(envoyes[avant].text), true); });

  console.log('\nl’envoi échoue');
  panne = 'Invalid login: 535 Username and Password not accepted';
  db.prepare("UPDATE acq_contacts SET tel_portable = '0600000099' WHERE id_contact = '44'").run();
  r = await clore('44', '404', { proposee: true, accord: true });
  // même clé qu'au-dessus : l'appel est déjà enregistré, on passe par l'admin
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/transmettre', { id_contact: '44', type: 'MARINE' });
  await attendre();
  t('la fiche arrive quand même chez Marine', () => { eq(r.statut, 200); eq(r.corps.courtage.ok, true); eq(!!db.prepare('SELECT 1 FROM courtage_fiches WHERE id = ?').get(r.corps.courtage.fiche_id), true); });
  t('l’échec est noté, sans le mot de passe', () => { const j = journal().pop(); eq(j.statut, 'ECHEC'); eq(/EAUTH/.test(j.erreur), true); eq(/abcd|mnop/.test(j.erreur), false); });
  r = await req('adm@t.fr', 'POST', '/courtage/alerte/essai');
  t('le mail d’essai dit que ça ne marche pas', () => { eq(r.statut, 409); eq(/non envoyé/.test(r.corps.error), true); });
  panne = null;
  r = await req('adm@t.fr', 'POST', '/courtage/alerte/essai');
  t('réparé : le mail d’essai part', () => { eq(r.statut, 200); eq(envoyes[envoyes.length - 1].subject, '[Appli] Mail d’essai des alertes courtage'); });

  console.log('\nqui peut');
  r = await req('l@t.fr', 'POST', '/courtage/alerte/essai');
  t('pas l’appelante', () => eq(r.statut, 403));
  r = await req('ma@t.fr', 'GET', '/courtage/alerte');
  t('pas Marine non plus : réglage d’administration', () => eq(r.statut, 403));
  r = await req('adm@t.fr', 'GET', '/courtage/alerte');
  t('l’admin lit l’état', () => { eq(r.statut, 200); eq(r.corps.pret, true); eq(r.corps.echecs >= 1, true); eq(JSON.stringify(r.corps).includes('abcd'), false); });

  console.log('\ncoupure');
  reglerEnv({ ALERTE_MAIL_ACTIVE: '0' });
  t('ALERTE_MAIL_ACTIVE=0 coupe tout', () => eq(AL.etat().pret, false));
  reglerEnv({ ALERTE_MAIL_ACTIVE: '1' });
  db.prepare("UPDATE parametres SET valeur = '' WHERE cle = 'courtage_mail_alerte'").run();
  t('adresse vidée dans les paramètres : coupé aussi', () => eq(AL.etat().pret, false));

  console.log(`\n${ok} OK, ${ko} KO`); process.exit(ko ? 1 : 0);
})();
