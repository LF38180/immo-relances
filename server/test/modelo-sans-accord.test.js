// Décision de Loïck du 10/12/2026 : plus aucune ligne n'attend son accord.
// Changement de consultant, création de recherche, « à proposer » : tout sort
// libre au premier passage et se rend « reporté » sans refus. Noms inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sans-accord-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'dev';
delete process.env.PONT_MODELO_CLE;

const { db } = require('../src/database.js');
const I = require('../src/utils/acqImport');
const MA = require('../src/utils/acqModelo');
const MO = require('../src/utils/opModelo');
let ok = 0, ko = 0;
const t = (n, f) => { try { f(); console.log('  ok  ', n); ok++; }
  catch (e) { console.log('  KO  ', n, '→', e.message); ko++; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };
const vrai = (a, m) => { if (!a) throw new Error(m || 'attendu vrai'); };

db.prepare(`INSERT INTO users (email, password, prenom, nom, role, agence, actif, acces_acquereurs) VALUES
  ('adm@t.fr','x','Ada','Admin','admin',NULL,1,0), ('l@t.fr','x','Lila','Essai','conseiller','LE QUAI',1,1)`).run();
const express = require('express'), jwt = require('jsonwebtoken');
const app = express(); app.use(express.json({ limit: '5mb' }));
app.use('/api/acquereurs', require('../src/routes/acqRoutes.js'));
app.use('/api/operation', require('../src/routes/opRoutes.js'));
app.use('/api/pont/modelo', require('../src/routes/pontModeloRoutes.js'));
const CLE = 'cle-d-essai-locale-0123456789', FAUSSE = 'une-autre-cle-de-meme-forme-1';
const appel = async (autorisation, methode, url, corps) => {
  const srv = app.listen(0);
  const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method: methode,
    headers: { 'Content-Type': 'application/json', ...(autorisation ? { Authorization: autorisation } : {}) }, body: corps ? JSON.stringify(corps) : undefined });
  const texte = await r.text(); srv.close();
  let j = null; try { j = JSON.parse(texte); } catch { /* un fichier CSV */ }
  return { statut: r.status, corps: j, texte };
};
const jeton = (email) => { const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email); return 'Bearer ' + jwt.sign({ id: u.id, email: u.email, role: u.role }, process.env.JWT_SECRET); };
const pont = (methode, url, corps, cle = CLE) => appel(`Pont ${cle}`, methode, '/api/pont/modelo' + url, corps);
const nb = (table, ou = '1=1') => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${ou}`).get().n;
const cel = (v) => { const x = String(v ?? ''); return /[;"\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
const enCsv = (lignes, colonnes) => [colonnes.join(';'), ...lignes.map(l => colonnes.map(k => cel(l[k])).join(';'))].join('\r\n');

// Mission Acquéreurs : trois contacts requalifiés (chaque ligne demande une
// réattribution : elle attend le oui de Loïck), un simple répondeur.
const ENTETE = 'id_fiche;id_contact;civilite;nom;prenom;tel_portable;stop_tel;stop_mail;type_contact;suivi_par_contact;type_recherche;type_bien;alertes_a_verifier';
const F = (idf, idc, nom) => { const o = { id_fiche: idf, id_contact: idc, civilite: 'Mme', nom, prenom: 'Zoé', tel_portable: '06000000' + idc,
  stop_tel: 'NON', stop_mail: 'NON', type_contact: 'Acquéreur', type_recherche: 'Achat', type_bien: 'Maison' }; return ENTETE.split(';').map(k => o[k] ?? '').join(';'); };
I.importer([ENTETE, F('611', '61', 'ALPHA'), F('621', '62', 'BRAVO'), F('631', '63', 'CHARLIE'), F('641', '64', 'DELTA')].join('\n'), { madameFichier: 'Lila Essai', simulation: false });
const projet = { etat_projet: 'ACTIF', type_bien: 'Maison', budget_max: 300000, secteurs: 'Meylan' };
const clore = async (idc) => { const r = await appel(jeton('l@t.fr'), 'POST', `/api/acquereurs/contacts/${idc}/cloture`,
  { joint: true, statut_final: 'REQUALIFIE', cle: 'a' + idc, fiches: { [idc + '1']: { decision: 'GARDER', projet } } });
  if (r.statut !== 201) throw new Error(`clôture ${idc} : ${r.statut} ${JSON.stringify(r.corps)}`); };
// Opération anciens clients : deux fiches avec un appel ; la seconde porte un « à proposer à Loïck ».
const fiche = (id, nom) => db.prepare(`INSERT INTO op_contacts (id_modelo, nom, prenom, conseiller, agence, script, courrier_etat, a_dispatcher, tel_portable, role)
  VALUES (?, ?, 'Paul', 'Lila Essai', 'LE QUAI', 1, 'ENVOYE', 0, '0639980001', 'ACQUEREUR')`).run(id, nom);
const opAppel = (id, issue) => db.prepare("INSERT INTO op_appels (id_modelo, conseiller, issue, horodatage) VALUES (?, 'Lila Essai', ?, datetime('now'))").run(id, issue);

(async () => {
  process.env.PONT_MODELO_CLE = CLE;
  await clore('61');
  let r = await appel(jeton('l@t.fr'), 'POST', '/api/acquereurs/contacts/64/cloture', { joint: true, statut_final: 'REQUALIFIE', cle: 'a64',
    fiches: { 641: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: { etat_projet: 'ACTIF', type_bien: 'Appartement', budget_max: 250000, surface_min: 60, secteurs: ['Crolles'] } }] });
  if (r.statut !== 201) throw new Error('clôture 64 : ' + JSON.stringify(r.corps));
  fiche('P-2', 'TANGO'); opAppel('P-2', 'FAUX_NUMERO');

  r = await pont('GET', '/acquereurs/a-reporter?apercu=1');
  t('aperçu Acquéreurs : rien n’attend', () => { eq(r.statut, 200); vrai(r.corps.lignes >= 3); eq(r.corps.attendent_loick, 0); });
  r = await pont('GET', '/acquereurs/a-reporter');
  const f = I.lire(r.corps.csv), creation = f.lignes.find(l => l.creer_fiche), requalifie = f.lignes.find(l => l.id_contact === '61');
  t('le fichier porte bien un changement de consultant et une création, et aucune ne figure « à ne pas saisir »', () => { vrai(creation, 'création'); vrai(requalifie.nego_contact_cible || requalifie.nego_fiche_cible, 'changement de consultant');
    eq(r.corps.attendent_loick.length, 0); eq(r.corps.sans_partie_sensible.length, 0); });
  t('rien n’est retiré du fichier', () => vrai(requalifie.nego_contact_cible || requalifie.nego_fiche_cible));
  r = await appel(jeton('adm@t.fr'), 'GET', '/api/acquereurs/admin/report/accords');
  t('l’écran n’a rien à faire valider ; le suivi compte toujours', () => { eq(r.statut, 200); eq(r.corps.a_valider.length, 0); eq(r.corps.suivi.attendent_accord, 0); eq(r.corps.suivi.envoyees, f.lignes.length); });
  r = await pont('POST', '/acquereurs/retour', { csv: enCsv([{ ...requalifie, statut: 'reporté' }, { ...creation, statut: 'reporté', id_fiche: '777001' }], [...f.colonnes, 'zones_enregistrees']) });
  t('retour « reporté » du changement de consultant et de la création : pris sans accord', () => { eq(r.statut, 200, JSON.stringify(r.corps));
    eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(requalifie.id_ligne).statut, 'REPORTE'); eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(creation.id_ligne).statut, 'REPORTE');
    eq(db.prepare('SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = ?').get(creation.ref_creation).x, '777001'); });

  r = await pont('GET', '/operation/a-reporter');
  const o = I.lire(r.corps.csv).lignes[0];
  t('opération : la note avec « à proposer » sort libre, proposition gardée dans le fichier', () => { eq(r.corps.attendent_loick.length, 0); vrai(o.a_proposer_a_loick, 'proposition présente'); });
  r = await pont('POST', '/operation/retour', { csv: enCsv([{ id_modelo: 'P-2', statut: 'reporté', jusqu_a: o.jusqu_a, id_ligne: o.id_ligne }], ['id_modelo', 'statut', 'jusqu_a', 'id_ligne']) });
  t('son retour « reporté » est pris', () => { eq(r.statut, 200, JSON.stringify(r.corps)); eq(r.corps.reportees, 1); });
  r = await appel(jeton('adm@t.fr'), 'POST', `/api/acquereurs/admin/report/lignes/${requalifie.id_ligne}/accord`, { accord: 'OUI' });
  t('donner un accord n’a plus d’objet : refusé proprement', () => eq(r.statut, 400));

  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
