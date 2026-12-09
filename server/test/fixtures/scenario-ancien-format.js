// Un même scénario de reports et de retours À L'ANCIEN FORMAT (sans `id_ligne`),
// joué sur une racine de serveur donnée : le dépôt, ou le code d'avant le
// 08/12/2026 extrait à part. Lancé par modelo-ancien-format.test.js, qui
// compare les deux sorties. Écrit un JSON sur la dernière ligne. Noms inventés.
// Usage : node scenario-ancien-format.js <racine du serveur> [zones]
// Avec « zones » : le seul cas où le nouveau code s'écarte exprès de l'ancien
// (recherche créée, numéro rendu, zones non enregistrées).
const path = require('path'), fs = require('fs'), os = require('os');
const ROOT = path.resolve(process.argv[2]);
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ancien-format-')), 't.db');
process.env.JWT_SECRET = 'dev';
const rq = (m) => require(path.join(ROOT, m));
const { db } = rq('src/database.js');
const I = rq('src/utils/acqImport');
const express = rq('node_modules/express'), jwt = rq('node_modules/jsonwebtoken');
db.prepare(`INSERT INTO users (email, password, prenom, nom, role, agence, actif, acces_acquereurs) VALUES
  ('adm@t.fr','x','Ada','Admin','admin',NULL,1,0), ('l@t.fr','x','Lila','Essai','conseiller','LE QUAI',1,1), ('m@t.fr','x','Max','Manager','manager','LE QUAI',1,1)`).run();
const app = express(); app.use(express.json({ limit: '5mb' }));
app.use('/acquereurs', rq('src/routes/acqRoutes.js'));
app.use('/operation', rq('src/routes/opRoutes.js'));
const req = async (email, methode, url, corps) => {
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const jeton = jwt.sign({ id: u.id, email: u.email, role: u.role }, process.env.JWT_SECRET);
  const srv = app.listen(0);
  const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method: methode, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` }, body: corps ? JSON.stringify(corps) : undefined });
  const texte = await r.text(); srv.close(); let j = null; try { j = JSON.parse(texte); } catch { /* CSV */ }
  return { statut: r.status, corps: j, texte };
};
const ENTETE = 'id_fiche;id_contact;civilite;nom;prenom;tel_portable;stop_tel;stop_mail;type_contact;suivi_par_contact;type_recherche;type_bien;alertes_a_verifier';
const F = (idf, idc, nom) => { const o = { id_fiche: idf, id_contact: idc, civilite: 'Mme', nom, prenom: 'Zoé', tel_portable: '06000000' + idc, stop_tel: 'NON', stop_mail: 'NON', type_contact: 'Acquéreur', type_recherche: 'Achat', type_bien: 'Maison' };
  return ENTETE.split(';').map(k => o[k] ?? '').join(';'); };
I.importer([ENTETE, F('611', '61', 'ALPHA'), F('612', '61', 'ALPHA'), F('621', '62', 'BRAVO'), F('641', '64', 'DELTA'), F('661', '66', 'FOXTROT'), F('662', '66', 'FOXTROT'),
  F('681', '68', 'HOTEL'), F('691', '69', 'INDIA'), F('701', '70', 'JULIETT')].join('\n'), { madameFichier: 'Lila Essai', simulation: false });
const projet = { etat_projet: 'ACTIF', type_bien: 'Maison', budget_max: 300000, secteurs: 'Meylan' };
const neuf = { etat_projet: 'ACTIF', type_bien: 'Appartement', budget_max: 250000, surface_min: 60, secteurs: ['Crolles'] };
const clore = (idc, corps) => req('l@t.fr', 'POST', `/acquereurs/contacts/${idc}/cloture`, { joint: true, statut_final: 'REQUALIFIE', cle: 'a' + idc, ...corps });
const tentative = (idc) => db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, canal, issue) VALUES (?, 'Lila Essai', 'APPEL', 'REPONDEUR')").run(idc);
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const cel = (v) => { const x = String(v ?? ''); return /[;"\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
// Les fichiers sortis : leur date « jusqu_a » reçoit une étiquette (F1, F2…),
// pour comparer deux exécutions qui n'ont pas lieu à la même seconde.
const fichiers = {};
const etiquette = (d) => (d == null ? null : fichiers[d] || 'AUTRE');
const sansHeure = (x) => JSON.parse(JSON.stringify(x ?? null).replace(/\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?/g, 'DATE').replace(/\d\d\/\d\d\/\d{4}/g, 'JOUR'));
const sortie = { etapes: [] };
const noter = (nom, valeur) => sortie.etapes.push([nom, sansHeure(valeur)]);
let n = 0;
// Le fichier téléchargé ; l'ancien format n'a pas la colonne `id_ligne`.
const telecharger = async () => { await pause(1100);
  const r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const { lignes, colonnes } = I.lire(r.texte); const nom = 'F' + (++n);
  if (lignes[0]) fichiers[lignes[0].jusqu_a] = fichiers[lignes[0].jusqu_a] || nom;
  const cols = colonnes.filter(c => c !== 'id_ligne');
  noter(`${nom} : colonnes`, cols.join(';'));
  noter(`${nom} : lignes`, lignes.map(l => cols.map(k => (k === 'jusqu_a' ? etiquette(l[k]) : l[k]))));
  return { lignes, cols, de: (idc) => lignes.filter(l => l.id_contact === idc) }; };
const retour = (nom, lignes, cols) => req('adm@t.fr', 'POST', '/acquereurs/admin/report/retour', { csv: [cols.join(';'), ...lignes.map(l => cols.map(k => cel(l[k])).join(';'))].join('\r\n') })
  .then(r => { noter(nom, { statut: r.statut, corps: r.corps }); return r; });
// Ce que voient une conseillère et un manager : doit rester EXACTEMENT comme avant.
const vues = async (quand) => { for (const [qui, nom] of [['l@t.fr', 'conseillère'], ['m@t.fr', 'manager']])
  for (const u of ['/acquereurs/accueil', '/acquereurs/suivi', '/acquereurs/contacts/61', '/operation/mon-acces', '/operation/pilotage', '/operation/listing']) {
    const r = await req(qui, 'GET', u); noter(`vue ${nom} ${u} (${quand})`, { statut: r.statut, corps: r.corps }); } };
// L'état du report et l'accueil, vus par l'administrateur et par l'appelante.
const ecrans = async (quand) => {
  noter(`état du report (${quand})`, (await req('adm@t.fr', 'GET', '/acquereurs/admin/report/etat')).corps);
  noter(`accueil de l’administrateur (${quand})`, (await req('adm@t.fr', 'GET', '/acquereurs/accueil')).corps);
  noter(`accueil de l’appelante (${quand})`, (await req('l@t.fr', 'GET', '/acquereurs/accueil')).corps);
};
const okL = (l, plus = {}) => ({ ...l, statut: 'reporté', ...plus });
const koL = (l, motif) => ({ ...l, statut: 'échec', motif_echec: motif });

(async () => {
  if (process.argv[3] === 'zones') {
    const D = rq('src/data/zones-isere.json'); const Q = (nom) => ({ code: Object.entries(D.quartiers).find(([, v]) => v.nom === nom)[0], nom });
    await clore('70', { fiches: { 701: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: { ...neuf, secteurs: ['Grenoble'], quartiers_grenoble: [Q('Vallier'), Q('Saint-Bruno')] } }] });
    const z = await telecharger();
    const r = await retour('création reportée avec son numéro, zones non relues', z.de('70').map(l => okL(l, l.ref_creation ? { id_fiche: '17070' } : {})), z.cols);
    const suivant = await telecharger();
    console.log('\n' + JSON.stringify({ creations: r.corps.creations, echecs: r.corps.echecs, motif: r.corps.motifs[0]?.motif || null,
      numero_sur_le_projet: db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-70-1'").get().x,
      fichier_suivant: suivant.lignes.map(l => ({ id_fiche: l.id_fiche, creer_fiche: l.creer_fiche, ref_creation: l.ref_creation, zones: !!l.zones_apres })) }));
    process.exit(0);
  }
  await clore('61', { fiches: { 611: { decision: 'GARDER', projet }, 612: { decision: 'GARDER', projet: { ...projet, type_bien: 'Terrain' } } } });
  await clore('62', { fiches: { 621: { decision: 'GARDER', projet } } });
  await clore('64', { fiches: { 641: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });
  await clore('66', { fiches: { 661: { decision: 'GARDER', projet }, 662: { decision: 'GARDER', projet: { ...projet, type_bien: 'Terrain' } } } });
  await clore('68', { fiches: { 681: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });
  tentative('69');
  await ecrans('avant tout fichier');
  const f1 = await telecharger();
  await ecrans('fichier sorti, pas de retour');
  await retour('61 : une ligne reportée, une en échec', [okL(f1.de('61')[0]), koL(f1.de('61')[1], 'fiche modifiée')], f1.cols);
  await ecrans('après un échec');
  await vues('après un échec');
  await retour('64 : création avec numéro, jusqu_a vide', f1.de('64').map(l => okL(l, { jusqu_a: '', ...(l.ref_creation ? { id_fiche: '17001' } : {}) })), f1.cols);
  await retour('66 : jusqu_a lisible sur une ligne seulement', [okL(f1.de('66')[0]), okL(f1.de('66')[1], { jusqu_a: '' })], f1.cols);
  await retour('68 : création reportée sans numéro', f1.de('68').map(l => okL(l)), f1.cols);
  await retour('62 : date dans le futur', f1.de('62').map(l => okL(l, { jusqu_a: '18/11/2030 10:00' })), f1.cols);
  const j = f1.de('62')[0].jusqu_a, fr = `${j.slice(8, 10)}/${j.slice(5, 7)}/${j.slice(0, 4)} ${j.slice(11, 19)}`;   // avec les secondes : sans elles, le résultat dépendrait de la seconde où l'essai tourne
  await retour('62 : date reformatée par un tableur', f1.de('62').map(l => okL(l, { jusqu_a: fr })), f1.cols);
  await retour('62 : le même fichier une deuxième fois', f1.de('62').map(l => okL(l, { jusqu_a: fr })), f1.cols);
  await retour('62 : un fichier plus ancien', f1.de('62').map(l => okL(l, { jusqu_a: '2026-01-05 10:00:00' })), f1.cols);
  await ecrans('après plusieurs retours');
  await retour('contact inconnu', [okL({ ...f1.de('62')[0], id_contact: '999' })], f1.cols);
  await pause(1100); tentative('69');
  const f2 = await telecharger();
  await retour('69 : retour du premier fichier', f1.de('69').map(l => okL(l)), f1.cols);
  await retour('69 : retour du second fichier', f2.de('69').map(l => okL(l)), f2.cols);
  await retour('61 : tout reporté', f2.de('61').map(l => okL(l)), f2.cols);
  await retour('64 et 68 : reportés, création avec numéro', [...f2.de('64'), ...f2.de('68')].map(l => okL(l, l.ref_creation ? { id_fiche: '17068' } : {})), f2.cols);
  await telecharger();
  await pause(1100); tentative('61');
  await telecharger();
  await ecrans('à la fin');
  await vues('à la fin');
  const date = (t, c) => db.prepare(`SELECT ${c} id, modelo_reporte_le d FROM ${t} ORDER BY 1`).all();
  sortie.tables = sansHeure({
    acq_contacts: db.prepare('SELECT id_contact, statut, modelo_reporte_le d FROM acq_contacts ORDER BY id_contact').all().map(c => ({ ...c, d: etiquette(c.d) })),
    acq_fiches: db.prepare('SELECT id_fiche, id_contact, decision, id_modelo_cree, creation_reportee_le IS NOT NULL AS rangee, archivage_valide FROM acq_fiches ORDER BY id_fiche').all(),
    acq_modelo_reports: db.prepare('SELECT id_contact, id_fiche, statut, motif, par FROM acq_modelo_reports ORDER BY id').all(),
    acq_reports: db.prepare('SELECT par, contacts, fiches FROM acq_reports ORDER BY id').all(),
    acq_telechargements: db.prepare('SELECT par, contacts, lignes FROM acq_telechargements ORDER BY id').all(),
    journal: db.prepare("SELECT auteur, action, details FROM op_journal WHERE action = 'MODELO_RETOUR' ORDER BY id").all(),
  });

  // Opération anciens clients, retours sans `id_ligne`.
  for (const [id, nom] of [['P-1', 'SIERRA'], ['P-2', 'TANGO'], ['P-3', 'UNIFORM']]) {
    db.prepare(`INSERT INTO op_contacts (id_modelo, nom, prenom, conseiller, agence, script, courrier_etat, a_dispatcher, tel_portable, role) VALUES (?, ?, 'Paul', 'Lila Essai', 'LE QUAI', 1, 'ENVOYE', 0, '0639980001', 'ACQUEREUR')`).run(id, nom);
    db.prepare("INSERT INTO op_appels (id_modelo, conseiller, issue, horodatage) VALUES (?, 'Lila Essai', 'REPONDEUR', datetime('now'))").run(id); }
  const exporter = async (nom) => { const r = await req('adm@t.fr', 'GET', '/operation/modelo/a-reporter?enregistrer=1');
    noter(nom, { statut: r.statut, fiches: r.corps.fiches.map(({ id_ligne, ...f }) => f), recommandations: r.corps.recommandations }); return r.corps.fiches; };
  // Le nouveau code ajoute des clés à la réponse ; celles d'avant sont comparées.
  const opRetour = async (nom, lignes) => { const r = await req('adm@t.fr', 'POST', '/operation/modelo/retour', { lignes });
    noter(nom, { statut: r.statut, ok: r.corps.ok, reportees: r.corps.reportees, echecs: r.corps.echecs, inconnues: r.corps.inconnues }); };
  const o1 = await exporter('opération : premier export');
  const ret = [{ id_modelo: 'P-1', statut: 'reporté', champs_modifies: 'note', horodatage: '2026-11-04 11:00:00', jusqu_a: o1.find(x => x.id_modelo === 'P-1').jusqu_a },
    { id_modelo: 'P-2', statut: 'échec', motif_echec: 'identité' }, { id_modelo: 'X-9', statut: 'reporté' }];
  await opRetour('opération : retour', ret);
  await exporter('opération : export suivant');
  await opRetour('opération : le même retour rechargé', ret);
  await opRetour('opération : échec une deuxième, puis une troisième fois', [{ id_modelo: 'P-2', statut: 'échec', motif_echec: 'identité' }]);
  await opRetour('opération : échec encore', [{ id_modelo: 'P-2', statut: 'échec', motif_echec: 'identité' }]);
  await exporter('opération : la fiche en échec repart toujours');
  await opRetour('opération : reporté sans jusqu_a', [{ id_modelo: 'P-3', statut: 'reporté' }]);
  await exporter('opération : dernier export');
  await vues('après l’opération');
  const j1 = o1.find(x => x.id_modelo === 'P-1').jusqu_a;
  sortie.tables_operation = sansHeure({
    op_contacts: db.prepare("SELECT id_modelo, modelo_reporte_le d FROM op_contacts ORDER BY id_modelo").all().map(c => ({ id: c.id_modelo,
      // P-1 est marquée à la date « jusqu_a » de son fichier ; P-3, revenue sans date, à l'heure du chargement (quelconque).
      d: c.d == null ? null : c.id_modelo !== 'P-1' ? 'DATE' : c.d === j1 ? 'JUSQU_A_P1' : 'AUTRE' })),
    op_modelo_reports: db.prepare('SELECT id_modelo, statut, motif, champs, par FROM op_modelo_reports ORDER BY id').all(),
    journal: db.prepare("SELECT auteur, action, id_modelo, details FROM op_journal WHERE action = 'MODELO_RETOUR' AND details NOT LIKE '%acquereurs%' ORDER BY id").all(),
  });
  console.log('\n' + JSON.stringify(sortie));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
