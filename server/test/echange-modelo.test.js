// Le programme d'échange du Mac (outils/echange-modelo.js, lot 4, 09/12/2026),
// lancé pour de vrai contre un serveur d'essai de ce poste : aperçu,
// récupération, dépôt du retour, dossier vidé. Clé d'essai, dossier temporaire.
// Noms inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echange-modelo-'));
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

const { execFile } = require('child_process');
const OUTIL = path.join(__dirname, '..', '..', 'outils', 'echange-modelo.js'), DOSSIER = path.join(tmp, 'echanges');
(async () => {
  process.env.PONT_MODELO_CLE = CLE;
  await clore('61');
  db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, canal, issue) VALUES ('63', 'Lila Essai', 'APPEL', 'REPONDEUR')").run();
  fiche('P-1', 'SIERRA'); opAppel('P-1', 'REPONDEUR');
  const srv = app.listen(0, '127.0.0.1'); await new Promise(pret => srv.once('listening', pret)); const URL_ESSAI = `http://127.0.0.1:${srv.address().port}`;
  const outil = (args, env = {}) => new Promise((fin) => execFile(process.execPath, [OUTIL, ...args, '--url', URL_ESSAI],
    { env: { PATH: process.env.PATH, HOME: os.homedir(), PONT_MODELO_CLE_ESSAI: CLE, LEQUAI_ECHANGES_ESSAI: DOSSIER, ...env } }, (e, sortie, erreurs) => fin({ code: e ? e.code : 0, texte: sortie + erreurs })));
  const dans = (d) => fs.existsSync(path.join(DOSSIER, d)) ? fs.readdirSync(path.join(DOSSIER, d)) : [];
  const sansNom = (texte) => { for (const nom of ['ALPHA', 'BRAVO', 'CHARLIE', 'SIERRA', 'TANGO', 'Zoé', 'Paul', CLE]) if (texte.includes(nom)) throw new Error('le programme affiche « ' + nom + ' »'); };
  let r;

  console.log('\nrefus avant tout envoi');
  r = await new Promise((fin) => execFile(process.execPath, [OUTIL, 'apercu', '--url', 'https://exemple.invalid'], { env: { PATH: process.env.PATH, PONT_MODELO_CLE_ESSAI: CLE } }, (e, s, x) => fin({ code: e ? e.code : 0, texte: s + x })));
  t('une autre adresse que la production ou ce poste : refusée', () => { eq(r.code, 2); vrai(/Adresse refusée/.test(r.texte)); });
  r = await outil(['apercu'], { PONT_MODELO_CLE_ESSAI: '' });
  t('sans clé d’essai sur ce poste : rien n’est envoyé (le trousseau ne sert pas ici)', () => { eq(r.code, 2); vrai(/clé d’essai/.test(r.texte)); });
  r = await outil(['apercu'], { PONT_MODELO_CLE_ESSAI: FAUSSE });
  t('mauvaise clé : « Clé refusée »', () => { eq(r.code, 1); vrai(/Clé refusée/.test(r.texte)); });
  r = await outil(['recuperer', 'courtage']);
  t('mission inconnue : mode d’emploi', () => { eq(r.code, 2); vrai(/Usage/.test(r.texte)); });

  console.log('\naperçu');
  r = await outil(['apercu']);
  t('des nombres par mission, aucun nom, rien d’écrit', () => { eq(r.code, 0, r.texte); vrai(/acquereurs : \d+ ligne/.test(r.texte)); vrai(/operation : 1 ligne/.test(r.texte)); sansNom(r.texte);
    eq(nb('modelo_lignes'), 0); eq(fs.existsSync(DOSSIER), false); });

  console.log('\nrécupérer');
  r = await outil(['recuperer', 'acquereurs']);
  const fichiers = dans('a-reporter');
  t('le fichier et ses consignes sont dans le dossier d’échange, lisibles par le seul utilisateur', () => { eq(r.code, 0, r.texte); sansNom(r.texte); eq(fichiers.length, 2);
    eq(fichiers.every(f => f.startsWith('acquereurs__')), true); eq(fichiers.every(f => (fs.statSync(path.join(DOSSIER, 'a-reporter', f)).mode & 0o077) === 0), true);
    eq(fs.statSync(DOSSIER).mode & 0o077, 0); });
  const csv = fichiers.find(f => f.endsWith('.csv')), lu = I.lire(fs.readFileSync(path.join(DOSSIER, 'a-reporter', csv), 'utf-8'));
  const consignes = fs.readFileSync(path.join(DOSSIER, 'a-reporter', fichiers.find(f => f.endsWith('.consignes.txt'))), 'utf-8');
  const sensible = lu.lignes.find(l => l.id_contact === '61'), libre = lu.lignes.find(l => l.id_contact === '63');
  t('le fichier est le report habituel, avec ses id_ligne', () => { eq(lu.colonnes.join(';'), MA.COLONNES.join(';')); eq(lu.lignes.every(l => /^A-\d{6}$/.test(l.id_ligne)), true); eq(nb('modelo_lignes', "mission = 'ACQ'"), lu.lignes.length); });
  t('les consignes listent la ligne qui attend Loïck, par son identifiant seulement', () => { vrai(consignes.includes(sensible.id_ligne)); vrai(!consignes.split('NE PAS SAISIR')[1].split('SAISIR SANS')[0].includes(libre.id_ligne)); sansNom(consignes); });
  r = await outil(['recuperer', 'acquereurs']);
  t('récupérer une seconde fois sans avoir déposé le retour : refusé', () => { eq(r.code, 1); eq(dans('a-reporter').length, 2); eq(nb('acq_telechargements'), 1); });
  r = await outil(['recuperer', 'acquereurs', '--encore']);
  t('avec --encore : un second fichier, mêmes identifiants', () => { eq(r.code, 0, r.texte); const tous = dans('a-reporter').filter(f => f.endsWith('.csv')); eq(tous.length, 2);
    const autre = I.lire(fs.readFileSync(path.join(DOSSIER, 'a-reporter', tous.find(f => f !== csv)), 'utf-8')); eq(autre.lignes.map(l => l.id_ligne).sort().join(','), lu.lignes.map(l => l.id_ligne).sort().join(',')); });

  console.log('\ndéposer le retour');
  const ecrire = (nom, lignes) => { const f = path.join(DOSSIER, 'retours', nom); fs.writeFileSync(f, enCsv(lignes, lu.colonnes)); return f; };
  let retour = ecrire('retour-refuse.csv', [{ ...sensible, statut: 'reporté' }, { ...libre, statut: 'reporté' }]);
  r = await outil(['deposer', 'acquereurs', retour]);
  t('retour qui marque « reporté » la ligne sans accord : refusé, rien d’effacé, rien de marqué', () => { eq(r.code, 1); vrai(r.texte.includes(sensible.id_ligne)); sansNom(r.texte);
    eq(fs.existsSync(retour), true); eq(dans('a-reporter').length, 4); eq(nb('modelo_lignes', "statut = 'REPORTE'"), 0); });
  fs.unlinkSync(retour);
  retour = ecrire('retour.csv', [{ ...libre, statut: 'reporté' }]);
  r = await outil(['deposer', 'acquereurs', retour]);
  t('bon retour : pris, compte rendu en nombres', () => { eq(r.code, 0, r.texte); vrai(/Retour pris : 1 reporté, 0 en échec/.test(r.texte), r.texte); sansNom(r.texte);
    eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(libre.id_ligne).statut, 'REPORTE'); });
  t('le dossier d’échange est vidé pour cette mission', () => { eq(dans('a-reporter').length, 0); eq(dans('retours').length, 0); });
  retour = ecrire('retour.csv', [{ ...libre, statut: 'reporté' }]);
  r = await outil(['deposer', 'acquereurs', retour]);
  t('le même retour une seconde fois : « déjà pris », rien de modifié, dossier rangé', () => { eq(r.code, 0, r.texte); vrai(/déjà été pris/.test(r.texte)); eq(fs.existsSync(retour), false);
    eq(nb('acq_reports'), 1); });

  console.log('\nopération, puis plus rien à reporter');
  r = await outil(['recuperer', 'operation']);
  const csvOp = dans('a-reporter').find(f => f.endsWith('.csv')), op = I.lire(fs.readFileSync(path.join(DOSSIER, 'a-reporter', csvOp), 'utf-8'));
  t('fichier de l’opération récupéré', () => { eq(r.code, 0, r.texte); vrai(csvOp.startsWith('operation__')); eq(op.lignes.length, 1); eq(op.colonnes.join(';'), MO.COLONNES_REPORT.join(';')); });
  retour = path.join(DOSSIER, 'retours', 'retour-op.csv');
  fs.writeFileSync(retour, enCsv([{ id_modelo: 'P-1', statut: 'reporté', jusqu_a: op.lignes[0].jusqu_a, id_ligne: op.lignes[0].id_ligne }], ['id_modelo', 'statut', 'jusqu_a', 'id_ligne']));
  r = await outil(['deposer', 'operation', retour]);
  t('retour de l’opération pris, dossier vidé', () => { eq(r.code, 0, r.texte); vrai(/1 reporté/.test(r.texte)); eq(dans('a-reporter').length, 0); eq(dans('retours').length, 0); });
  r = await outil(['recuperer', 'operation']);
  t('plus rien à reporter : rien n’est récupéré, rien n’est écrit', () => { eq(r.code, 0); vrai(/Rien à reporter/.test(r.texte)); eq(dans('a-reporter').length, 0); });

  console.log('\nporte fermée');
  delete process.env.PONT_MODELO_CLE;
  r = await outil(['apercu']);
  t('clé retirée côté serveur : le programme le dit et ne fait rien', () => { eq(r.code, 1); vrai(/n’existe pas/.test(r.texte)); });

  srv.close();
  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
