// Les deux portes à clé des reports Modelo (09/12/2026) : lire les lignes à
// reporter, déposer un retour. Fermées sans clé ; la clé n'ouvre rien d'autre ;
// un fichier sorti par la porte est suivi comme un fichier téléchargé à
// l'écran. Noms inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pont-modelo-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'dev';
delete process.env.PONT_MODELO_CLE;

const { db } = require('../src/database.js');
const I = require('../src/utils/acqImport');
const MA = require('../src/utils/acqModelo');
const MO = require('../src/utils/opModelo');
// Le mécanisme d'accord est éteint depuis le 10/12/2026 : ces essais le rallument pour le vérifier quand même.
require('../src/utils/modeloLignes').reglages.soumis = new Set(['CREATION', 'CONSULTANT', 'PROPOSITION']);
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
I.importer([ENTETE, F('611', '61', 'ALPHA'), F('621', '62', 'BRAVO'), F('631', '63', 'CHARLIE')].join('\n'), { madameFichier: 'Lila Essai', simulation: false });
const projet = { etat_projet: 'ACTIF', type_bien: 'Maison', budget_max: 300000, secteurs: 'Meylan' };
const clore = async (idc) => { const r = await appel(jeton('l@t.fr'), 'POST', `/api/acquereurs/contacts/${idc}/cloture`,
  { joint: true, statut_final: 'REQUALIFIE', cle: 'a' + idc, fiches: { [idc + '1']: { decision: 'GARDER', projet } } });
  if (r.statut !== 201) throw new Error(`clôture ${idc} : ${r.statut} ${JSON.stringify(r.corps)}`); };
// Opération anciens clients : deux fiches avec un appel ; la seconde porte un « à proposer à Loïck ».
const fiche = (id, nom) => db.prepare(`INSERT INTO op_contacts (id_modelo, nom, prenom, conseiller, agence, script, courrier_etat, a_dispatcher, tel_portable, role)
  VALUES (?, ?, 'Paul', 'Lila Essai', 'LE QUAI', 1, 'ENVOYE', 0, '0639980001', 'ACQUEREUR')`).run(id, nom);
const opAppel = (id, issue) => db.prepare("INSERT INTO op_appels (id_modelo, conseiller, issue, horodatage) VALUES (?, 'Lila Essai', ?, datetime('now'))").run(id, issue);

(async () => {
  await clore('61'); await clore('62');
  db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, canal, issue) VALUES ('63', 'Lila Essai', 'APPEL', 'REPONDEUR')").run();
  fiche('P-1', 'SIERRA'); opAppel('P-1', 'REPONDEUR'); fiche('P-2', 'TANGO'); opAppel('P-2', 'FAUX_NUMERO');
  let r;

  console.log('\nsans clé : les portes n’existent pas');
  for (const [methode, url] of [['GET', '/acquereurs/a-reporter'], ['GET', '/operation/a-reporter?apercu=1'], ['POST', '/acquereurs/retour'], ['POST', '/operation/retour']]) {
    r = await pont(methode, url, methode === 'POST' ? { csv: 'x' } : undefined);
    t(`${methode} ${url} : 404`, () => eq(r.statut, 404));
  }
  for (const mauvaise of ['trop-courte', CLE + ' ', ' ' + CLE, CLE + '\n']) {
    process.env.PONT_MODELO_CLE = mauvaise;
    r = await appel(`Pont ${mauvaise.trim()}`, 'GET', '/api/pont/modelo/acquereurs/a-reporter?apercu=1');
    t(`clé mal posée (${JSON.stringify(mauvaise).slice(0, 14)}…) : toujours 404`, () => eq(r.statut, 404));
  }
  t('rien n’a été écrit', () => { eq(nb('modelo_lignes'), 0); eq(nb('acq_telechargements'), 0); });

  console.log('\nclé posée : il faut la présenter');
  process.env.PONT_MODELO_CLE = CLE;
  r = await appel(null, 'GET', '/api/pont/modelo/acquereurs/a-reporter');
  t('sans rien : 401', () => eq(r.statut, 401));
  r = await appel(jeton('adm@t.fr'), 'GET', '/api/pont/modelo/acquereurs/a-reporter');
  t('avec le compte de l’administrateur au lieu de la clé : 401', () => eq(r.statut, 401));
  r = await pont('GET', '/acquereurs/a-reporter', undefined, FAUSSE);
  t('avec une autre clé : 401', () => eq(r.statut, 401));
  r = await pont('GET', '/courtage/a-reporter');
  t('mission inconnue : 404', () => eq(r.statut, 404));
  t('toujours rien d’écrit', () => { eq(nb('modelo_lignes'), 0); eq(nb('acq_telechargements'), 0); });

  console.log('\nla clé n’ouvre rien d’autre');
  for (const [methode, url] of [['GET', '/api/acquereurs/admin/report'], ['GET', '/api/acquereurs/contacts'], ['GET', '/api/operation/modelo/a-reporter'],
    ['POST', '/api/acquereurs/admin/report/lignes/A-000001/classer'], ['POST', '/api/operation/modelo/retour']]) {
    r = await appel(`Pont ${CLE}`, methode, url, methode === 'POST' ? { motif: 'x', lignes: [] } : undefined);
    const r2 = await appel(`Bearer ${CLE}`, methode, url, methode === 'POST' ? { motif: 'x', lignes: [] } : undefined);
    t(`${methode} ${url} : refusé`, () => { eq(r.statut, 401); eq(r2.statut, 401); });
  }

  console.log('\nMission Acquéreurs par la porte');
  r = await pont('GET', '/acquereurs/a-reporter?apercu=1');
  const prevu = r.corps;
  t('aperçu : des nombres, aucun nom, rien d’écrit', () => { eq(r.statut, 200); eq(prevu.sorti, false); vrai(prevu.lignes >= 3, `lignes ${prevu.lignes}`);
    eq(Object.keys(prevu).sort().join(','), 'attendent_loick,lignes,mission,sorti'); eq(nb('modelo_lignes'), 0); eq(nb('acq_telechargements'), 0); });
  r = await pont('GET', '/acquereurs/a-reporter');
  const sortie = r.corps, lu = I.lire(sortie.csv);
  t('le fichier sort : mêmes colonnes que le téléchargement, un id_ligne par ligne', () => { eq(r.statut, 200); eq(sortie.sorti, true); eq(sortie.lignes, prevu.lignes);
    eq(lu.colonnes.join(';'), MA.COLONNES.join(';')); eq(lu.colonnes[lu.colonnes.length - 1], 'id_ligne'); eq(lu.lignes.length, sortie.lignes);
    eq(lu.lignes.every(l => /^A-\d{6}$/.test(l.id_ligne)), true); vrai(/^Report_Modelo_Acquereurs_.*\.csv$/.test(sortie.nom_fichier)); });
  t('la sortie est notée comme un téléchargement, au nom de « Échange automatique »', () => { eq(nb('acq_telechargements'), 1);
    eq(db.prepare('SELECT par FROM acq_telechargements').get().par, 'Échange automatique'); eq(nb('modelo_lignes', "mission = 'ACQ'"), sortie.lignes); });
  const sensibles = new Set(sortie.attendent_loick), libres = lu.lignes.filter(l => !sensibles.has(l.id_ligne));
  t('les lignes qui changent le conseiller attendent Loïck ; la simple note de répondeur, non', () => {
    eq(sortie.attendent_loick.length, prevu.attendent_loick); vrai(sensibles.size >= 2, 'au moins les deux requalifiés');
    eq(lu.lignes.filter(l => sensibles.has(l.id_ligne)).every(l => l.nego_contact_cible || l.nego_fiche_cible || l.fusion_dans || l.creer_fiche || l.a_proposer_a_loick), true);
    eq(libres.length, 1); eq(libres[0].id_contact, '63'); eq(libres.every(l => !l.nego_contact_cible && !l.nego_fiche_cible), true); });
  r = await appel(jeton('adm@t.fr'), 'GET', '/api/acquereurs/admin/report?format=csv');
  t('le téléchargement à l’écran, juste après, donne les mêmes identifiants', () => { eq(r.statut, 200);
    eq(I.lire(r.texte).lignes.map(l => l.id_ligne).sort().join(','), lu.lignes.map(l => l.id_ligne).sort().join(',')); });

  // Le retour : seules les lignes libres sont rendues ; les autres attendent.
  const retourAcq = enCsv(libres.map(l => ({ ...l, statut: 'reporté' })), lu.colonnes);
  r = await pont('POST', '/acquereurs/retour', { csv: retourAcq }, FAUSSE);
  t('déposer un retour avec une autre clé : 401, rien de marqué', () => { eq(r.statut, 401); eq(nb('modelo_lignes', "statut = 'REPORTE'"), 0); });
  r = await pont('POST', '/acquereurs/retour', {});
  t('déposer sans fichier : 400', () => eq(r.statut, 400));
  r = await pont('POST', '/acquereurs/retour', { csv: retourAcq });
  t('retour déposé : la ligne rendue est reportée, comme à l’écran', () => { eq(r.statut, 200, JSON.stringify(r.corps)); eq(r.corps.ok, true);
    eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(libres[0].id_ligne).statut, 'REPORTE');
    eq(db.prepare('SELECT par FROM acq_reports ORDER BY id DESC LIMIT 1').get().par, 'Échange automatique');
    vrai(db.prepare("SELECT modelo_reporte_le d FROM acq_contacts WHERE id_contact = '63'").get().d, 'contact 63 à jour'); });
  t('les lignes qui attendent Loïck n’ont pas bougé', () => eq(nb('modelo_lignes', "mission = 'ACQ' AND statut = 'EN_ATTENTE'"), sensibles.size));
  r = await pont('POST', '/acquereurs/retour', { csv: retourAcq });
  t('le même retour déposé deux fois : refusé (409)', () => eq(r.statut, 409));
  r = await pont('GET', '/acquereurs/a-reporter');
  t('fichier suivant : les lignes en attente repartent sous le même identifiant, la ligne reportée ne repart pas', () => { eq(r.statut, 200);
    const ids = I.lire(r.corps.csv).lignes.map(l => l.id_ligne).sort().join(','); eq(ids, [...sensibles].sort().join(',')); eq(r.corps.attendent_loick.length, sensibles.size); });

  console.log('\nopération anciens clients par la porte');
  const ecran = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'src', 'pages', 'operation', 'ListingPage.jsx'), 'utf-8');
  const colsEcran = /const COLS_REPORT = \[([\s\S]*?)\]/.exec(ecran)[1].replace(/\/\/[^\n]*/g, '').match(/'([^']+)'/g).map(x => x.slice(1, -1));
  t('les colonnes du fichier sont celles de l’écran', () => eq(MO.COLONNES_REPORT.join(';'), colsEcran.join(';')));
  r = await pont('GET', '/operation/a-reporter?apercu=1');
  t('aperçu : 2 lignes dont 1 attend Loïck, rien d’écrit', () => { eq(r.statut, 200); eq(r.corps.lignes, 2); eq(r.corps.attendent_loick, 1); eq(r.corps.sorti, false); eq(nb('modelo_lignes', "mission = 'OPE'"), 0); });
  r = await pont('GET', '/operation/a-reporter');
  const op = I.lire(r.corps.csv);
  t('le fichier sort avec ses id_ligne', () => { eq(r.statut, 200); eq(op.colonnes.join(';'), MO.COLONNES_REPORT.join(';')); eq(op.lignes.length, 2);
    eq(op.lignes.every(l => /^O-\d{6}$/.test(l.id_ligne)), true); eq(nb('modelo_lignes', "mission = 'OPE'"), 2);
    eq(r.corps.attendent_loick.join(','), op.lignes.find(l => l.id_modelo === 'P-2').id_ligne); });
  r = await appel(jeton('adm@t.fr'), 'GET', '/api/operation/modelo/a-reporter?enregistrer=1');
  t('l’export à l’écran donne les mêmes identifiants', () => eq(r.corps.fiches.map(f => f.id_ligne).sort().join(','), op.lignes.map(l => l.id_ligne).sort().join(',')));
  const p1 = op.lignes.find(l => l.id_modelo === 'P-1');
  const retourOp = enCsv([{ id_modelo: 'P-1', statut: ' reporté ', motif_echec: '', champs_modifies: 'note', horodatage: '', jusqu_a: p1.jusqu_a, id_ligne: p1.id_ligne }],
    ['id_modelo', 'statut', 'motif_echec', 'champs_modifies', 'horodatage', 'jusqu_a', 'id_ligne']);
  // Le même lecteur que l'écran : mêmes lignes, donc même empreinte « déjà chargé ».
  const lecteur = (texte, nom) => { const m = new RegExp('function ' + nom + '\\(texte\\) \\{([\\s\\S]*?)\\n\\}').exec(texte); return m[1].replace(/\s*if \(!entete\) return \[\]/, '').replace(/\s+/g, ' ').trim(); };
  t('le lecteur du retour est le même texte que celui de l’écran', () => eq(lecteur(fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'pontModeloRoutes.js'), 'utf-8'), 'lireCsvEcran'), lecteur(ecran, 'lireCsv')));
  const sale = '\ufeffID_Modelo; Statut ;id_ligne\r\n\r\n P-9 ; reporté ;"O-1;x"\r\n;;\r\n';
  t('en-têtes en minuscules, espaces retirés, lignes vides ignorées', () => eq(JSON.stringify(require('../src/routes/pontModeloRoutes.js').lireCsvEcran(sale)), JSON.stringify([{ id_modelo: 'P-9', statut: 'reporté', id_ligne: 'O-1;x' }])));
  r = await pont('GET', '/constructor/a-reporter?apercu=1');
  t('nom de mission piégé : 404, pas d’erreur', () => eq(r.statut, 404));
  r = await pont('POST', '/operation/retour', { csv: 'nom;prenom\r\nX;Y' });
  t('retour sans les colonnes attendues : 400', () => eq(r.statut, 400));
  r = await pont('POST', '/operation/retour', { csv: retourOp });
  t('retour déposé : la fiche rendue est reportée, l’autre attend', () => { eq(r.statut, 200, JSON.stringify(r.corps)); eq(r.corps.reportees, 1); eq(r.corps.echecs, 0);
    eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(p1.id_ligne).statut, 'REPORTE');
    eq(db.prepare("SELECT modelo_reporte_le d FROM op_contacts WHERE id_modelo = 'P-1'").get().d, p1.jusqu_a);
    eq(db.prepare("SELECT modelo_reporte_le d FROM op_contacts WHERE id_modelo = 'P-2'").get().d, null);
    eq(db.prepare("SELECT par FROM modelo_retours WHERE mission = 'OPE' ORDER BY id DESC LIMIT 1").get().par, 'Échange automatique'); });
  r = await pont('POST', '/operation/retour', { csv: retourOp });
  t('le même retour déposé deux fois : refusé (409)', () => eq(r.statut, 409));
  r = await pont('GET', '/operation/a-reporter?apercu=1');
  t('il reste la ligne qui attend Loïck', () => { eq(r.corps.lignes, 1); eq(r.corps.attendent_loick, 1); });

  console.log('\njournal et frein');
  const actions = db.prepare("SELECT action, auteur FROM op_journal WHERE action LIKE 'PONT_MODELO_%'").all();
  t('chaque usage est au journal, au nom de « Échange automatique »', () => { for (const a of ['PONT_MODELO_APERCU', 'PONT_MODELO_LECTURE', 'PONT_MODELO_RETOUR']) vrai(actions.some(x => x.action === a), a);
    eq(actions.every(x => x.auteur === 'Échange automatique'), true); });
  t('le journal ne contient aucun nom de client', () => { const tout = db.prepare("SELECT details FROM op_journal WHERE action LIKE 'PONT_MODELO_%'").all().map(x => x.details).join(' ');
    for (const nom of ['ALPHA', 'BRAVO', 'CHARLIE', 'SIERRA', 'TANGO']) vrai(!tout.includes(nom), nom); });
  for (let i = 0; i < 6; i++) r = await pont('GET', '/acquereurs/a-reporter?apercu=1', undefined, FAUSSE);
  t('après cinq mauvaises clés : 429', () => eq(r.statut, 429));
  r = await pont('GET', '/acquereurs/a-reporter?apercu=1');
  t('la bonne clé passe quand même', () => eq(r.statut, 200));

  console.log('\nclé retirée : tout se referme');
  delete process.env.PONT_MODELO_CLE;
  r = await pont('GET', '/acquereurs/a-reporter?apercu=1');
  t('404 de nouveau', () => eq(r.statut, 404));
  r = await appel(jeton('adm@t.fr'), 'GET', '/api/acquereurs/admin/report');
  t('le téléchargement à l’écran marche toujours', () => eq(r.statut, 200));

  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
