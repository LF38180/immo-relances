// Mission Acquéreurs, décision de Loïck du 09/12/2026 : l'archivage d'une
// recherche n'attend plus sa validation ; la fusion, si. Un archivage refusé
// avant reste refusé. Noms inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acq-archivage-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'dev';

const { db } = require('../src/database.js');
const I = require('../src/utils/acqImport');
const M = require('../src/utils/acqModelo');
let ok = 0, ko = 0;
const t = (n, f) => { try { f(); console.log('  ok  ', n); ok++; }
  catch (e) { console.log('  KO  ', n, '→', e.message); ko++; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };

db.prepare(`INSERT INTO users (email, password, prenom, nom, role, agence, actif, acces_acquereurs) VALUES
  ('adm@t.fr','x','Ada','Admin','admin',NULL,1,0), ('l@t.fr','x','Lila','Essai','conseiller','LE QUAI',1,1)`).run();
const express = require('express'), jwt = require('jsonwebtoken');
const app = express(); app.use(express.json({ limit: '5mb' }));
app.use('/acquereurs', require('../src/routes/acqRoutes.js'));
const req = async (email, methode, url, corps) => {
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const jeton = jwt.sign({ id: u.id, email: u.email, role: u.role }, process.env.JWT_SECRET);
  const srv = app.listen(0);
  const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method: methode,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` }, body: corps ? JSON.stringify(corps) : undefined });
  const texte = await r.text(); srv.close();
  let j = null; try { j = JSON.parse(texte); } catch { /* un fichier CSV */ }
  return { statut: r.status, corps: j, texte };
};
const ENTETE = 'id_fiche;id_contact;civilite;nom;prenom;tel_portable;stop_tel;stop_mail;type_contact;suivi_par_contact;type_recherche;type_bien;alertes_a_verifier';
const F = (idf, idc, nom) => { const o = { id_fiche: idf, id_contact: idc, civilite: 'Mme', nom, prenom: 'Zoé', tel_portable: '06000000' + idc,
  stop_tel: 'NON', stop_mail: 'NON', type_contact: 'Acquéreur', type_recherche: 'Achat', type_bien: 'Maison' }; return ENTETE.split(';').map(k => o[k] ?? '').join(';'); };
// 61 : une recherche gardée, une archivée. 62 : statut « abandonné » (archive tout).
// 63 : une fusion. 64 : archivage refusé avant le 09/12. 65 : en pause (n'archive pas).
I.importer([ENTETE, F('611', '61', 'ALPHA'), F('612', '61', 'ALPHA'), F('621', '62', 'BRAVO'), F('622', '62', 'BRAVO'),
  F('631', '63', 'CHARLIE'), F('632', '63', 'CHARLIE'), F('641', '64', 'DELTA'), F('642', '64', 'DELTA'), F('651', '65', 'ECHO')].join('\n'), { madameFichier: 'Lila Essai', simulation: false });
const projet = { etat_projet: 'ACTIF', type_bien: 'Maison', budget_max: 300000, secteurs: 'Meylan' };
const clore = async (idc, corps) => { const r = await req('l@t.fr', 'POST', `/acquereurs/contacts/${idc}/cloture`, { joint: true, statut_final: 'REQUALIFIE', cle: 'a' + idc, ...corps });
  if (r.statut !== 201) throw new Error(`clôture ${idc} : ${r.statut} ${JSON.stringify(r.corps)}`); };

(async () => {
  await clore('61', { fiches: { 611: { decision: 'GARDER', projet }, 612: { decision: 'ARCHIVER', motif: 'projet ancien' } } });
  await clore('62', { statut_final: 'ABANDONNE', fiches: { 621: { decision: 'GARDER', projet }, 622: { decision: 'GARDER', projet } } });
  await clore('63', { fiches: { 631: { decision: 'GARDER', projet }, 632: { decision: 'FUSIONNER', fusion_dans: '631' } } });
  await clore('64', { fiches: { 641: { decision: 'GARDER', projet }, 642: { decision: 'ARCHIVER', motif: 'projet ancien' } } });
  db.prepare("UPDATE acq_fiches SET archivage_valide = 0, archivage_valide_par = 'Ada Admin' WHERE id_fiche = '642'").run();
  await clore('65', { statut_final: 'EN_PAUSE', fiches: { 651: { decision: 'GARDER', projet: { ...projet, etat_projet: 'EN_PAUSE' } } } });

  let r = await req('adm@t.fr', 'GET', '/acquereurs/admin/a-valider');
  t('seule la fusion attend une validation', () => eq(r.corps.fiches.map(f => f.id_fiche).join(','), '632'));
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report');
  t('l’aperçu : la personne de la fusion est retenue, les autres sortent', () => { eq(r.statut, 200); eq(r.corps.retenues.contacts.map(c => c.id_contact).join(','), '63'); eq(r.corps.a_valider, 1); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const f1 = I.lire(r.texte).lignes, une = (idf) => f1.find(l => l.id_fiche === idf);
  t('l’archivage décidé par l’appelante part sans validation, sur sa seule recherche', () => { eq(une('612').archiver_fiche, 'oui'); eq(une('612').fusion_dans, ''); eq(une('611').archiver_fiche, ''); });
  t('statut « abandonné » : toutes les recherches de la personne partent à l’archivage', () => { eq(une('621').archiver_fiche, 'oui'); eq(une('622').archiver_fiche, 'oui'); });
  t('chaque ligne d’archivage porte le numéro de sa recherche et son identifiant de ligne', () => eq(f1.filter(l => l.archiver_fiche).every(l => /^\d+$/.test(l.id_fiche) && /^A-\d{6}$/.test(l.id_ligne)), true));
  t('un archivage refusé avant le 09/12 reste refusé', () => eq(une('642')?.archiver_fiche || '', ''));
  t('« en pause » n’archive pas', () => eq(une('651')?.archiver_fiche || '', ''));
  t('la fusion n’est pas dans le fichier', () => { eq(f1.filter(l => l.id_contact === '63').length, 0); eq(f1.some(l => l.fusion_dans), false); });

  await req('adm@t.fr', 'POST', '/acquereurs/admin/valider', { fiches: [{ id_fiche: '632', accepte: true }] });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const f2 = I.lire(r.texte).lignes;
  t('fusion validée : elle sort au fichier suivant, avec sa recherche de destination', () => { const l = f2.find(x => x.id_fiche === '632'); eq(l.archiver_fiche, 'oui'); eq(l.fusion_dans, '631'); });
  t('plus rien n’attend', () => eq(M.archivagesEnAttente().length, 0));

  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
