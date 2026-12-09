// Reports vers Modelo, un identifiant par ligne (08/12/2026) : le fichier de
// report porte `id_ligne`, le retour marque ligne par ligne. Mission
// Acquéreurs, puis opération anciens clients. Noms inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelo-lignes-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'dev';

const { db } = require('../src/database.js');
const I = require('../src/utils/acqImport');
const M = require('../src/utils/acqModelo');
const D = require('../src/data/zones-isere.json');
let ok = 0, ko = 0;
const t = (n, f) => { try { f(); console.log('  ok  ', n); ok++; }
  catch (e) { console.log('  KO  ', n, '→', e.message); ko++; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };
const vrai = (a, m) => { if (!a) throw new Error(m || 'attendu vrai'); };
const pause = (ms) => new Promise(r => setTimeout(r, ms));

db.prepare(`INSERT INTO users (email, password, prenom, nom, role, agence, actif, acces_acquereurs) VALUES
  ('adm@t.fr','x','Ada','Admin','admin',NULL,1,0), ('l@t.fr','x','Lila','Essai','conseiller','LE QUAI',1,1), ('m@t.fr','x','Max','Manager','manager','LE QUAI',1,0)`).run();
const express = require('express'), jwt = require('jsonwebtoken');
const app = express(); app.use(express.json({ limit: '5mb' }));
app.use('/acquereurs', require('../src/routes/acqRoutes.js'));
app.use('/operation', require('../src/routes/opRoutes.js'));
const req = async (email, methode, url, corps) => {
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const jeton = jwt.sign({ id: u.id, email: u.email, role: u.role }, process.env.JWT_SECRET);
  const srv = app.listen(0);
  const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, {
    method: methode, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  const texte = await r.text(); srv.close();
  let j = null; try { j = JSON.parse(texte); } catch { /* un fichier CSV */ }
  return { statut: r.status, corps: j, texte };
};

// --- Mission Acquéreurs -------------------------------------------------------
const ENTETE = 'id_fiche;id_contact;civilite;nom;prenom;tel_portable;stop_tel;stop_mail;type_contact;suivi_par_contact;type_recherche;type_bien;alertes_a_verifier';
const F = (idf, idc, nom) => { const o = { id_fiche: idf, id_contact: idc, civilite: 'Mme', nom, prenom: 'Zoé',
  tel_portable: '06000000' + idc, stop_tel: 'NON', stop_mail: 'NON', type_contact: 'Acquéreur', type_recherche: 'Achat', type_bien: 'Maison' };
  return ENTETE.split(';').map(k => o[k] ?? '').join(';'); };
// Une ou deux recherches par contact : « 611 » et « 612 » pour le contact 61.
const NOMS = { 61: 'ALPHA', 62: 'BRAVO', 63: 'CHARLIE', 64: 'DELTA', 65: 'ECHO', 66: 'FOXTROT', 67: 'GOLF', 68: 'HOTEL', 69: 'INDIA', 71: 'JULIETT',
  72: 'KILO', 73: 'LIMA', 74: 'MIKE', 75: 'NOVEMBER', 76: 'OSCAR', 77: 'PAPA', 78: 'QUEBEC', 79: 'TANGUY', 80: 'URBAIN', 81: 'VALOIS', 83: 'XAVIER', 84: 'YVON', 85: 'ZELIE', 86: 'ARMAND' };
const DEUX = ['61', '63', '65', '66', '74', '75', '76', '86'];
I.importer([ENTETE, ...Object.entries(NOMS).flatMap(([idc, nom]) => [F(idc + '1', idc, nom), ...(DEUX.includes(idc) ? [F(idc + '2', idc, nom)] : [])])].join('\n'),
  { madameFichier: 'Lila Essai', simulation: false });
const projet = { etat_projet: 'ACTIF', type_bien: 'Maison', budget_max: 300000, secteurs: 'Meylan' };
const terrain = { ...projet, type_bien: 'Terrain' };
const Q = (nom) => { const c = Object.entries(D.quartiers).find(([, v]) => v.nom === nom)[0]; return { code: c, nom }; };
const neuf = { etat_projet: 'ACTIF', type_bien: 'Appartement', budget_max: 250000, surface_min: 60, secteurs: ['Crolles'] };
const clore = async (idc, corps) => { const r = await req('l@t.fr', 'POST', `/acquereurs/contacts/${idc}/cloture`, { joint: true, statut_final: 'REQUALIFIE', cle: 'a' + idc, ...corps });
  if (r.statut !== 201) throw new Error(`clôture ${idc} : ${r.statut} ${JSON.stringify(r.corps)}`); };
const tentative = (idc) => db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, canal, issue) VALUES (?, 'Lila Essai', 'APPEL', 'REPONDEUR')").run(idc);
const date = (idc) => db.prepare('SELECT modelo_reporte_le d FROM acq_contacts WHERE id_contact = ?').get(idc).d;
const suivie = (idLigne) => db.prepare('SELECT * FROM modelo_lignes WHERE id_ligne = ?').get(idLigne);

// Le fichier téléchargé, relu comme le ferait Exploration Modelo.
const telecharger = async () => { const r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const { lignes, colonnes } = I.lire(r.texte);
  return { statut: r.statut, lignes, colonnes, de: (idc) => lignes.filter(l => l.id_contact === idc), une: (idf) => lignes.find(l => l.id_fiche === idf),
    creation: (idc) => lignes.find(l => l.id_contact === idc && l.ref_creation) }; };
const cel = (v) => { const x = String(v ?? ''); return /[;"\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
// Le retour : le même fichier, `statut` rempli. `sans` retire des colonnes (ancien format).
const retour = (lignes, colonnes, { sans = [] } = {}) => { const cols = [...colonnes.filter(c => !sans.includes(c)), 'zones_enregistrees'];
  return [cols.join(';'), ...lignes.map(l => cols.map(k => cel(l[k])).join(';'))].join('\r\n'); };
const envoyer = (csv) => req('adm@t.fr', 'POST', '/acquereurs/admin/report/retour', { csv });
const okL = (l, plus = {}) => ({ ...l, statut: 'reporté', ...plus });
const koL = (l, motif, plus = {}) => ({ ...l, statut: 'échec', motif_echec: motif, ...plus });
const zonesOk = (l) => { const z = JSON.parse(l.zones_apres); return `${z.length} (${z.map(x => x.points.length).join(' / ')})`; };
const etat = async () => (await req('adm@t.fr', 'GET', '/acquereurs/admin/report/etat')).corps;
const decision = (qui, idLigne, quoi, corps = {}) => req(qui, 'POST', `/acquereurs/admin/report/lignes/${idLigne}/${quoi}`, corps);

(async () => {
  let r, f;
  await clore('61', { fiches: { 611: { decision: 'GARDER', projet }, 612: { decision: 'GARDER', projet: terrain } } });
  await clore('62', { fiches: { 621: { decision: 'GARDER', projet } } });
  await clore('63', { fiches: { 631: { decision: 'GARDER', projet: { ...projet, secteurs: ['Grenoble', 'Meylan'], quartiers_grenoble: [Q('Vallier'), Q('Saint-Bruno')] } }, 632: { decision: 'GARDER', projet } } });
  await clore('64', { fiches: { 641: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });
  await clore('65', { fiches: { 651: { decision: 'GARDER', projet }, 652: { decision: 'FUSIONNER', fusion_dans: '651' } } });   // une fusion : seule décision qui attend encore la validation (09/12/2026)
  await clore('66', { fiches: { 661: { decision: 'GARDER', projet }, 662: { decision: 'GARDER', projet: terrain } } });
  await clore('68', { fiches: { 681: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });

  console.log('\nun archivage à valider ne bloque plus le report');
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report');
  t('plus de 409 : le report est servi', () => eq(r.statut, 200));
  t('les lignes du contact dont l’archivage attend sont retenues', () => { eq(r.corps.lignes.some(l => l.id_contact === '65'), false);
    eq(r.corps.retenues.lignes, 2); eq(r.corps.retenues.contacts.map(c => c.id_contact).join(','), '65'); eq(r.corps.a_valider, 1); });
  t('le reste est servi', () => eq([...new Set(r.corps.lignes.map(l => l.id_contact))].sort().join(','), '61,62,63,64,66,68'));
  t('un aperçu n’enregistre rien : pas encore d’identifiant', () => { eq(r.corps.lignes.every(l => l.id_ligne === ''), true); eq(db.prepare('SELECT COUNT(*) n FROM modelo_lignes').get().n, 0); });
  r = await etat();
  t('l’état compte les lignes en attente de validation', () => { eq(r.lignes.en_attente_de_validation.lignes, 2); eq(r.lignes.a_reporter, 11); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/accueil');
  t('accueil de l’administrateur : seuls les contacts qui sortiront sont « à reporter »', () => { eq(r.corps.a_reporter, 6); eq(r.corps.a_valider, 1); eq(r.corps.a_decider, 0); });
  t('le chiffre vu par tous (« en attente de report ») n’a pas changé de sens', () => eq(r.corps.en_attente_modelo, 7));

  console.log('\nle fichier de report');
  const f1 = await telecharger();
  t('id_ligne est la dernière colonne, les autres n’ont pas bougé', () => { eq(f1.colonnes[f1.colonnes.length - 1], 'id_ligne');
    eq(f1.colonnes.slice(0, -1).join(';'), M.COLONNES.slice(0, -1).join(';')); eq(f1.colonnes.slice(-4).join(';'), 'zones_apres;creer_fiche;ref_creation;id_ligne'); });
  t('chaque ligne a son identifiant, unique', () => { eq(f1.lignes.length, 11); eq(f1.lignes.every(l => /^A-\d{6}$/.test(l.id_ligne)), true);
    eq(new Set(f1.lignes.map(l => l.id_ligne)).size, 11); });
  t('le contact retenu n’est pas dans le fichier', () => eq(f1.de('65').length, 0));
  t('premier fichier : le contenu est celui d’avant, à id_ligne près', () => { const avant = M.lignesReport(f1.lignes[0].jusqu_a).filter(l => l.id_contact !== '65');
    eq(JSON.stringify(f1.lignes.map(l => M.COLONNES.slice(0, -1).map(k => String(l[k] ?? '').replace(/\r\n/g, '\n')))), JSON.stringify(avant.map(l => M.COLONNES.slice(0, -1).map(k => String(l[k] ?? ''))))); });
  const f2 = await telecharger();
  const signature = (x) => x.lignes.map(l => `${l.id_contact}/${l.id_fiche}/${l.ref_creation}=${l.id_ligne}`).join(' ');
  t('report suivant, rien n’a changé : les mêmes identifiants', () => eq(signature(f2), signature(f1)));
  t('et pas une ligne de plus en base', () => eq(db.prepare('SELECT COUNT(*) n FROM modelo_lignes').get().n, 11));

  console.log('\nancien format : un retour sans id_ligne se comporte comme avant');
  const anc = f2.de('66');
  r = await envoyer(retour([okL(anc[0]), koL(anc[1], 'fiche modifiée')], f2.colonnes, { sans: ['id_ligne'] }));
  t('une ligne en échec : le contact entier reste à reporter', () => { eq(r.statut, 200); eq(r.corps.reportes, 0); eq(r.corps.echecs, 1); eq(r.corps.par_ligne, undefined); eq(date('66'), null); });
  f = await telecharger();
  t('et ses deux lignes repartent, comme avant', () => { eq(f.de('66').length, 2); eq(f.de('66').map(l => l.id_ligne).join(','), anc.map(l => l.id_ligne).join(',')); });
  t('aucun échec compté sur les lignes suivies', () => eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE id_ref = '66' AND (nb_echecs > 0 OR statut <> 'EN_ATTENTE')").get().n, 0));
  r = await envoyer(retour(f.de('66').map(l => okL(l)), f.colonnes, { sans: ['id_ligne'] }));
  t('tout reporté : le contact est marqué à la date du fichier', () => { eq(r.corps.reportes, 1); eq(date('66'), f.de('66')[0].jusqu_a); });
  f = await telecharger();
  t('il ne repart plus', () => eq(f.de('66').length, 0));

  console.log('\nle retour, ligne par ligne');
  const l611 = f.une('611'), l612 = f.une('612'), l631 = f.une('631'), l632 = f.une('632'), l641 = f.une('641'), c64 = f.creation('64'), l681 = f.une('681'), c68 = f.creation('68');
  t('la recherche avec quartiers porte ses zones, la création sa référence', () => { vrai(JSON.parse(l631.zones_apres).length >= 2); eq(l632.zones_apres, ''); eq(c64.ref_creation, 'N-64-1'); eq(c64.id_fiche, ''); });
  const retour1 = retour([okL(l611), koL(l612, 'fiche modifiée entre-temps'), okL(f.une('621')),
    okL(l631, { zones_enregistrees: '' }), okL(l632), okL(l641), okL(c64, { id_fiche: '17001' }), okL(l681), okL(c68, { id_fiche: '' })], f.colonnes);
  r = await envoyer(retour1);
  t('le retour est lu ligne par ligne', () => { eq(r.statut, 200, JSON.stringify(r.corps)); eq(r.corps.par_ligne, true); eq(r.corps.lignes.reportees, 6); eq(r.corps.lignes.en_echec, 3); eq(r.corps.lignes.inconnues.length, 0); eq(r.corps.lignes.sans_id, 0); });
  t('contacts entièrement reportés : 62 et 64', () => { eq(r.corps.reportes, 2); eq(date('62'), f.une('621').jusqu_a); eq(date('64'), l641.jusqu_a); });
  t('une ligne en échec : la date du contact n’avance pas', () => { eq(r.corps.echecs, 3); eq(date('61'), null); eq(date('63'), null); });
  t('zones manquantes : échec de cette ligne seulement', () => { const m = r.corps.motifs.find(x => x.id_contact === '63'); vrai(/^zones : /.test(m.motif), m.motif); eq(m.id_ligne, l631.id_ligne);
    eq(suivie(l632.id_ligne).statut, 'REPORTE'); eq(suivie(l631.id_ligne).statut, 'ECHEC'); });
  t('création : le numéro rendu arrive sur le projet, là où il arrivait', () => { eq(r.corps.creations.length, 1); eq(r.corps.creations[0].numero, '17001');
    const p = db.prepare("SELECT * FROM acq_fiches WHERE id_fiche = 'N-64-1'").get(); eq(p.id_modelo_cree, '17001'); vrai(p.creation_reportee_le); });
  t('création « reportée » sans numéro : échec de cette ligne, le reste du contact est reporté', () => { eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-68-1'").get().x, null);
    eq(suivie(c68.id_ligne).statut, 'ECHEC'); eq(date('68'), l681.jusqu_a); eq(M.creationsEnAttente().map(x => x.id_fiche).join(','), 'N-68-1'); });
  r = await envoyer(retour1);
  t('le même fichier chargé deux fois : refusé, rien ne bouge', () => { eq(r.statut, 409); eq(suivie(l612.id_ligne).nb_echecs, 1); });
  r = await req('l@t.fr', 'GET', '/acquereurs/contacts/64');
  t('l’appelante voit la recherche créée sous son numéro Modelo', () => { const p = r.corps.fiches.find(x => x.id_fiche === 'N-64-1'); eq(String(p.id_modelo_cree), '17001'); });

  console.log('\nle report suivant : seules les lignes en échec repartent');
  // Un appel de plus sur 61 avant le report suivant : la note change, mais la
  // ligne déjà reportée ne doit pas repartir sous un autre identifiant. Cet
  // appel-là partira une fois le fichier en cours clos (vérifié plus bas).
  await pause(1100);
  tentative('61');
  const f3 = await telecharger();
  t('contact à deux lignes dont une en échec : seule celle-là repart, sous le même identifiant', () => { eq(f3.de('61').length, 1); eq(f3.de('61')[0].id_ligne, l612.id_ligne); eq(f3.de('61')[0].id_fiche, '612'); });
  t('telle qu’elle était sortie, appel passé depuis ou non', () => { eq(f3.de('61')[0].jusqu_a, l612.jusqu_a); eq(f3.de('61')[0].type_bien_apres, 'Terrain'); });
  t('la ligne reportée n’est réémise sous aucun identifiant', () => { eq(f3.lignes.some(l => l.id_ligne === l611.id_ligne), false); eq(f3.lignes.some(l => l.id_contact === '61' && l.id_fiche === '611'), false); });
  t('zones : seule la recherche en échec repart', () => { eq(f3.de('63').length, 1); eq(f3.de('63')[0].id_ligne, l631.id_ligne); });
  t('rien pour les contacts reportés ; la recherche créée ne repart pas', () => { eq(f3.de('62').length, 0); eq(f3.de('64').length, 0); eq(f3.lignes.some(l => l.ref_creation === 'N-64-1'), false); });
  t('la création sans numéro repart seule, même identifiant', () => { eq(f3.de('68').length, 1); eq(f3.de('68')[0].id_ligne, c68.id_ligne); eq(f3.de('68')[0].ref_creation, 'N-68-1'); });
  t('trois lignes en tout', () => eq(f3.lignes.length, 3));
  r = await etat();
  t('l’état donne les lignes en échec qui repartent, avec leur motif', () => { eq(r.lignes.en_echec.map(l => l.id_ligne).sort().join(','), [l612.id_ligne, l631.id_ligne, c68.id_ligne].sort().join(','));
    eq(r.lignes.en_echec.find(l => l.id_ligne === l612.id_ligne).motif, 'fiche modifiée entre-temps'); eq(r.lignes.en_attente_de_decision.length, 0); });
  t('la liste « ces personnes restent à reporter » les contient', () => eq(r.echecs.map(e => e.id_contact).sort().join(','), '61,63,68'));

  console.log('\nun échec ne compte qu’une fois par sortie de la ligne');
  r = await envoyer(retour([koL(f3.de('61')[0], 'toujours refusée')], f3.colonnes));
  t('deuxième échec, après une deuxième sortie : la ligne s’arrête', () => { eq(r.corps.lignes.arretees.map(a => a.id_ligne).join(','), l612.id_ligne); eq(suivie(l612.id_ligne).nb_echecs, 2); });
  r = await envoyer(retour([koL(f3.de('63')[0], 'zones refusées')], f3.colonnes));
  t('63 : deuxième échec aussi', () => eq(suivie(l631.id_ligne).nb_echecs, 2));
  r = await decision('adm@t.fr', l631.id_ligne, 'renvoyer');
  r = await envoyer(retour([koL(f3.de('63')[0], 'un autre retour pour le même fichier')], f3.colonnes));
  t('un autre retour en échec sans nouvelle sortie : le compteur ne bouge pas, la ligne n’est pas arrêtée', () => { eq(r.corps.lignes.arretees.length, 0); eq(suivie(l631.id_ligne).nb_echecs, 0); eq(suivie(l631.id_ligne).statut, 'ECHEC'); });
  let f4 = await telecharger();
  t('elle ressort', () => eq(f4.de('63').map(l => l.id_ligne).join(','), l631.id_ligne));
  r = await envoyer(retour([okL(f4.de('63')[0], { zones_enregistrees: zonesOk(f4.de('63')[0]) }), koL(f4.de('68')[0], 'type de bien inconnu')], f4.colonnes));
  t('zones conformes cette fois : le contact est reporté ; la création est arrêtée', () => { eq(date('63'), l631.jusqu_a); eq(r.corps.lignes.arretees.map(a => a.id_ligne).join(','), c68.id_ligne); });

  console.log('\nlignes arrêtées : visibles, et l’administrateur tranche');
  f4 = await telecharger();
  t('les lignes arrêtées ne sont plus émises', () => { eq(f4.de('61').length, 0); eq(f4.de('68').length, 0); eq(f4.lignes.length, 0); });
  r = await etat();
  t('elles figurent dans l’état, en attente d’une décision, avec leur motif', () => { const d = r.lignes.en_attente_de_decision;
    eq(d.map(l => l.id_ligne).sort().join(','), [l612.id_ligne, c68.id_ligne].sort().join(','));
    const a = d.find(l => l.id_ligne === l612.id_ligne); eq(a.motif, 'toujours refusée'); eq(a.nom, 'ALPHA'); eq(a.nb_echecs, 2); eq(a.id_fiche, '612');
    eq(d.find(l => l.id_ligne === c68.id_ligne).nature, 'CREATION'); eq(r.lignes.en_echec.length, 0); });
  t('l’état dit que cette ligne, renvoyée, repartira telle quelle : sa voisine du même fichier est déjà reportée', () => { const d = r.lignes.en_attente_de_decision;
    eq(d.find(l => l.id_ligne === l612.id_ligne).voisine_traitee, true); eq(d.find(l => l.id_ligne === c68.id_ligne).voisine_traitee, false); });
  t('elles ne sont plus annoncées comme « restent à reporter », et rien n’attend de retour', () => { eq(r.echecs.length, 0); eq(r.en_attente_de_retour, false); });
  t('le contact dont une ligne attend une décision n’est pas marqué reporté', () => eq(date('61'), null));
  r = await req('adm@t.fr', 'GET', '/acquereurs/accueil');
  t('accueil : plus aucun contact « à reporter », deux lignes à trancher', () => { eq(r.corps.a_reporter, 0); eq(r.corps.a_decider, 2); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/creations');
  t('la création arrêtée est signalée comme telle', () => eq(r.corps.creations.find(c => c.id_fiche === 'N-68-1').suivi, 'ARRETEE'));
  r = await decision('l@t.fr', l612.id_ligne, 'renvoyer');
  t('décider est réservé à l’administrateur', () => eq(r.statut, 403));
  r = await decision('adm@t.fr', 'A-999999', 'renvoyer');
  t('ligne inconnue : 404', () => eq(r.statut, 404));
  r = await decision('adm@t.fr', l611.id_ligne, 'classer', { motif: 'essai' });
  t('une ligne qui n’est pas arrêtée ne se tranche pas', () => { eq(r.statut, 409); eq(suivie(l611.id_ligne).statut, 'REPORTE'); });

  console.log('\nRenvoyer');
  r = await decision('adm@t.fr', l612.id_ligne, 'renvoyer', { motif: 'fiche corrigée dans Modelo' });
  t('la ligne repasse en attente, compteur à zéro, la décision est gardée', () => { eq(r.statut, 200); const x = suivie(l612.id_ligne); eq(x.statut, 'EN_ATTENTE'); eq(x.nb_echecs, 0);
    eq(x.decision, 'RENVOYEE'); eq(x.decision_par, 'Ada Admin'); eq(x.decision_motif, 'fiche corrigée dans Modelo'); });
  t('et la décision est au journal', () => { const j = db.prepare("SELECT * FROM op_journal WHERE action = 'MODELO_LIGNE_RENVOYEE' ORDER BY id DESC").get(); vrai(j); eq(JSON.parse(j.details).id_ligne, l612.id_ligne); eq(j.auteur, 'Ada Admin'); });
  r = await decision('adm@t.fr', c68.id_ligne, 'renvoyer');
  let f5 = await telecharger();
  t('elles repartent au report suivant, sous le même identifiant', () => { eq(f5.de('61').map(l => l.id_ligne).join(','), l612.id_ligne); eq(f5.de('68').map(l => l.id_ligne).join(','), c68.id_ligne); });
  r = await envoyer(retour([koL(f5.de('61')[0], 'refusée encore'), okL(f5.de('68')[0], { id_fiche: '17068' })], f5.colonnes));
  t('la création renvoyée revient avec son numéro : rangé sur le projet', () => { eq(r.corps.creations[0].numero, '17068'); eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-68-1'").get().x, '17068'); eq(M.creationsEnAttente().length, 0); });
  f5 = await telecharger();
  r = await envoyer(retour([koL(f5.de('61')[0], 'refusée pour de bon')], f5.colonnes));
  t('la ligne renvoyée échoue encore deux fois : arrêtée de nouveau', () => { eq(r.corps.lignes.arretees.length, 1); eq(suivie(l612.id_ligne).nb_echecs, 2); });

  console.log('\nClasser sans reporter');
  r = await decision('adm@t.fr', l612.id_ligne, 'classer');
  t('sans motif : refusé, rien ne bouge', () => { eq(r.statut, 400); eq(suivie(l612.id_ligne).statut, 'ECHEC'); eq(date('61'), null); });
  r = await decision('adm@t.fr', l612.id_ligne, 'classer', { motif: 'Saisie à la main dans Modelo' });
  t('la ligne est classée, le contact est à jour jusqu’à la date de son fichier', () => { eq(r.statut, 200); eq(r.corps.contact_a_jour, true); eq(suivie(l612.id_ligne).statut, 'CLASSEE'); eq(date('61'), l612.jusqu_a); });
  r = await etat();
  t('le motif est gardé et visible dans le suivi', () => { const c = r.lignes.classees.find(x => x.id_ligne === l612.id_ligne); vrai(c); eq(c.motif, 'Saisie à la main dans Modelo'); eq(c.par, 'Ada Admin'); eq(c.nom, 'ALPHA'); });
  t('au journal, avec le motif', () => { const j = db.prepare("SELECT details FROM op_journal WHERE action = 'MODELO_LIGNE_CLASSEE'").get(); vrai(j); eq(JSON.parse(j.details).motif, 'Saisie à la main dans Modelo'); });
  const f6 = await telecharger();
  t('l’appel passé pendant que le contact était retenu part maintenant, seul, une fois', () => { const n = f6.de('61').filter(l => l.commentaire); eq(n.length, 1);
    eq((n[0].commentaire.match(/répondeur/g) || []).length, 1, n[0].commentaire); eq(/Appel du/.test(n[0].commentaire), false, n[0].commentaire); });
  t('sous des identifiants neufs ; la ligne classée ne revient pas', () => eq(f6.de('61').some(l => [l611.id_ligne, l612.id_ligne].includes(l.id_ligne)), false));
  r = await envoyer(retour(f6.de('61').map(l => okL(l)), f6.colonnes));
  t('reporté : le contact est à jour', () => { eq(r.corps.reportes, 1); eq(date('61'), f6.de('61')[0].jusqu_a); });
  r = await etat();
  t('plus rien à trancher', () => eq(r.lignes.en_attente_de_decision.length, 0));

  console.log('\ncréation arrêtée : renvoyer, ou saisir le numéro Modelo ; jamais classer');
  await clore('71', { fiches: { 711: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });
  f = await telecharger(); const c71 = f.creation('71');
  await envoyer(retour([okL(f.une('711')), koL(c71, 'refus 1')], f.colonnes));
  f = await telecharger(); await envoyer(retour([koL(f.creation('71'), 'refus 2')], f.colonnes));
  r = await decision('adm@t.fr', c71.id_ligne, 'classer', { motif: 'N’a pas à figurer dans Modelo' });
  t('classer une création : refusé (le projet resterait « à créer » pour toujours)', () => { eq(r.statut, 400); eq(suivie(c71.id_ligne).statut, 'ECHEC'); });
  r = await decision('adm@t.fr', l611.id_ligne, 'numero', { numero: '18000' });
  t('saisir un numéro sur une ligne qui n’est pas une création arrêtée : refusé', () => eq(r.statut, 409));
  r = await decision('adm@t.fr', c71.id_ligne, 'numero', { numero: 'N-12' });
  t('numéro pas en chiffres : refusé', () => { eq(r.statut, 400); eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-71-1'").get().x, null); });
  r = await decision('adm@t.fr', c71.id_ligne, 'numero', { numero: '711' });
  t('numéro déjà pris par une autre recherche : refusé, comme au retour', () => { eq(r.statut, 409); eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-71-1'").get().x, null); eq(suivie(c71.id_ligne).statut, 'ECHEC'); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/accueil'); const avantNumero = r.corps;
  r = await decision('adm@t.fr', c71.id_ligne, 'numero', { numero: '17071' });
  t('numéro saisi : rangé sur le projet, par le même chemin qu’au retour ; la ligne est reportée', () => { eq(r.statut, 200); const p = db.prepare("SELECT * FROM acq_fiches WHERE id_fiche = 'N-71-1'").get();
    eq(p.id_modelo_cree, '17071'); vrai(p.creation_reportee_le); eq(suivie(c71.id_ligne).statut, 'REPORTE'); eq(suivie(c71.id_ligne).decision, 'NUMERO_SAISI'); });
  r = await req('l@t.fr', 'GET', '/acquereurs/contacts/71');
  t('l’appelante voit le projet créé, comme après un retour normal (cf. contact 64)', () => { const p = r.corps.fiches.find(x => x.id_fiche === 'N-71-1'); eq(String(p.id_modelo_cree), '17071');
    const q = db.prepare("SELECT creee_appli, decision, id_modelo_cree IS NOT NULL AS a, creation_reportee_le IS NOT NULL AS b FROM acq_fiches WHERE id_fiche IN ('N-71-1', 'N-64-1') ORDER BY id_fiche").all(); eq(JSON.stringify(q[0]), JSON.stringify(q[1])); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/accueil');
  t('les compteurs sont justes : plus rien à créer, plus rien à trancher, le contact n’est plus « à reporter »', () => { eq(M.creationsEnAttente().length, 0, 'créations'); eq(r.corps.a_decider, avantNumero.a_decider - 1, 'à décider');
    eq(M.aReporter().some(c => c.id_contact === '71'), false, 'aReporter'); eq(r.corps.en_attente_modelo, avantNumero.en_attente_modelo, 'en attente'); });
  r = await etat();
  t('et l’encadré des échecs ne dit plus que cette personne reste à reporter', () => eq(r.echecs.some(e => e.id_contact === '71'), false));
  f = await telecharger();
  t('rien ne repart pour ce contact', () => eq(f.de('71').length, 0));
  await pause(1100);
  await req('l@t.fr', 'POST', '/acquereurs/contacts/71/cloture', { joint: true, statut_final: 'REQUALIFIE', cle: 'b71', fiches: { 711: { decision: 'GARDER', projet }, 'N-71-1': { decision: 'GARDER', projet: { ...neuf, budget_max: 400000 } } } });
  f = await telecharger();
  t('à l’appel suivant, le projet part sous son numéro Modelo, sans demande de création', () => { const l = f.une('17071'); vrai(l, 'ligne 17071 absente'); eq(l.creer_fiche, ''); eq(f.de('71').some(x => x.ref_creation), false); });
  await envoyer(retour(f.de('71').map(l => okL(l)), f.colonnes));

  console.log('\nligne arrêtée : rien de nouveau ne sort pour le contact tant que l’administrateur n’a pas tranché');
  tentative('79');
  f = await telecharger(); const n79 = f.de('79')[0];
  await envoyer(retour([koL(n79, 'fiche verrouillée')], f.colonnes));
  f = await telecharger(); await envoyer(retour([koL(f.de('79')[0], 'fiche verrouillée encore')], f.colonnes));
  t('une note seule sur son contact, en échec deux fois : arrêtée', () => { eq(suivie(n79.id_ligne).nb_echecs, 2); eq(date('79'), null); });
  await pause(1100); tentative('79');
  f = await telecharger(); r = await etat();
  t('note seule dans son fichier : l’état dit qu’elle repartira à jour', () => eq(r.lignes.en_attente_de_decision.find(l => l.id_ligne === n79.id_ligne).voisine_traitee, false));
  t('un appel de plus, sans décision : rien ne sort pour ce contact, la ligne attend toujours', () => { eq(f.de('79').length, 0); eq(r.lignes.en_attente_de_decision.map(l => l.id_ligne).join(','), n79.id_ligne);
    eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE id_ref = '79'").get().n, 1); });
  await decision('adm@t.fr', n79.id_ligne, 'renvoyer');
  f = await telecharger();
  t('Renvoyer : une seule note part, à jour des deux appels, sans doublon', () => { eq(f.de('79').length, 1); eq((f.de('79')[0].commentaire.match(/répondeur/g) || []).length, 2, f.de('79')[0].commentaire); });
  r = await envoyer(retour(f.de('79').map(l => okL(l)), f.colonnes));
  f = await telecharger();
  t('reportée : le contact est à jour, plus rien ne repart', () => { eq(r.corps.reportes, 1); vrai(date('79')); eq(f.de('79').length, 0); });
  // La même chose, mais classée : les appels passés depuis partent seuls.
  tentative('81');
  f = await telecharger(); const n81 = f.de('81')[0];
  await envoyer(retour([koL(n81, 'refus')], f.colonnes)); f = await telecharger(); await envoyer(retour([koL(f.de('81')[0], 'refus encore')], f.colonnes));
  await pause(1100); tentative('81');
  await decision('adm@t.fr', n81.id_ligne, 'classer', { motif: 'N’a pas à figurer dans Modelo' });
  f = await telecharger();
  t('Classer : l’appel passé depuis part seul, une fois', () => { eq(date('81') >= n81.jusqu_a, true); eq(f.de('81').length, 1); eq((f.de('81')[0].commentaire.match(/répondeur/g) || []).length, 1, f.de('81')[0].commentaire); });
  await envoyer(retour(f.de('81').map(l => okL(l)), f.colonnes));

  console.log('\nligne revenue sans id_ligne et retouchée, alors qu’un fichier plus récent est sorti');
  tentative('80'); tentative('83');
  const a1 = await telecharger();
  await pause(1100); tentative('80');
  const a2 = await telecharger();
  r = await envoyer(retour([okL(a1.de('80')[0], { id_ligne: '', commentaire: a1.de('80')[0].commentaire + ' (relu)', jusqu_a: '' }), okL(a1.de('83')[0])], a1.colonnes));
  t('sans date lisible pour dire de quel fichier elle vient : pas de rattachement, comptée dans sans_id', () => { eq(r.corps.lignes.rattachees, 0); eq(r.corps.lignes.sans_id, 1); eq(date('80'), null); });
  await pause(1100); tentative('83');
  const a3 = await telecharger();
  r = await envoyer(retour([okL(a1.de('80')[0], { id_ligne: '', commentaire: a1.de('80')[0].commentaire + ' (relu)' }), okL(a3.de('83')[0])], a3.colonnes));
  t('avec la date du fichier saisi : rattachée à la ligne de CE fichier, pas à celle du dernier', () => { eq(r.corps.lignes.rattachees, 1); eq(suivie(a1.de('80')[0].id_ligne).statut, 'REPORTE');
    eq(suivie(a2.de('80')[0].id_ligne).statut, 'EN_ATTENTE'); eq(date('80'), a1.de('80')[0].jusqu_a); });
  f = await telecharger();
  t('l’appel passé après le premier fichier part bien, seul', () => { eq(f.de('80').length, 1); eq((f.de('80')[0].commentaire.match(/répondeur/g) || []).length, 1, f.de('80')[0].commentaire); });
  await envoyer(retour(f.de('80').map(l => okL(l)), f.colonnes));

  console.log('\nretour à l’ancien format en échec, sur un contact dont les lignes sont suivies');
  await pause(1100); tentative('83');
  f = await telecharger();
  r = await envoyer(retour([koL(f.de('83')[0], 'fiche verrouillée')], f.colonnes, { sans: ['id_ligne'] }));
  const e83 = await etat();
  t('l’encadré des échecs montre le contact et le motif, comme avant', () => { eq(r.corps.par_ligne, undefined); const e = e83.echecs.find(x => x.id_contact === '83'); vrai(e, JSON.stringify(e83.echecs)); eq(e.motif, 'fiche verrouillée'); eq(e.nom, 'XAVIER'); });
  f = await telecharger(); await envoyer(retour(f.de('83').map(l => okL(l)), f.colonnes));

  console.log('\naprès la validation de l’archivage, les lignes retenues sortent');
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/a-valider');
  t('la validation est toujours là, inchangée', () => eq(r.corps.fiches.map(x => x.id_fiche).join(','), '652'));
  await req('adm@t.fr', 'POST', '/acquereurs/admin/valider', { fiches: [{ id_fiche: '652', accepte: true }] });
  f = await telecharger();
  t('ses deux lignes, dont l’archivage validé', () => { eq(f.de('65').length, 2); eq(f.une('652').archiver_fiche, 'oui'); eq(f.lignes.length, 2); });
  r = await envoyer(retour(f.lignes.map(l => okL(l)), f.colonnes));
  t('reportées : le contact est marqué', () => { eq(r.corps.reportes, 1); eq(date('65'), f.lignes[0].jusqu_a); });

  console.log('\ncréation et date « jusqu_a » : le numéro est rangé quelle que soit la date');
  await clore('67', { fiches: { 671: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });
  f = await telecharger();
  r = await envoyer(retour([okL(f.une('671'), { jusqu_a: '' }), okL(f.creation('67'), { id_fiche: '17067', jusqu_a: '' })], f.colonnes));
  t('« jusqu_a » vide : le numéro arrive sur le projet', () => { eq(r.corps.creations.map(c => c.numero).join(','), '17067'); eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-67-1'").get().x, '17067'); });
  t('la ligne saisie est reportée, à la date gardée à sa sortie, et on le dit', () => { eq(r.corps.reportes, 1); eq(date('67'), f.une('671').jusqu_a); eq(r.corps.lignes.dates_reprises, 1); eq(r.corps.sans_date.length, 0); });
  f = await telecharger();
  t('rien ne repart', () => eq(f.de('67').length, 0));
  await clore('72', { fiches: { 721: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: neuf }] });
  f = await telecharger();
  r = await envoyer(retour([okL(f.une('721')), okL(f.creation('72'), { id_fiche: '17072', id_ligne: '', jusqu_a: '18/11/2030 10:00' })], f.colonnes));
  t('création revenue sans id_ligne, date dans le futur : traitée par sa ref_creation, numéro rangé', () => { eq(r.corps.par_ligne, true); eq(r.corps.creations.map(c => c.numero).join(','), '17072');
    eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-72-1'").get().x, '17072'); eq(r.corps.lignes.sans_id, 0); eq(suivie(f.creation('72').id_ligne).statut, 'REPORTE'); });
  f = await telecharger();
  t('rien ne repart', () => eq(f.de('72').length, 0));

  console.log('\ndeux fichiers sortis à la suite, tous deux saisis');
  tentative('69');
  const g1 = await telecharger();
  await pause(1100); tentative('69');
  const g2 = await telecharger();
  t('un appel de plus avant le retour : la note a changé, autre identifiant', () => { eq(g2.de('69').length, 1); vrai(g2.de('69')[0].id_ligne !== g1.de('69')[0].id_ligne); });
  r = await envoyer(retour(g1.de('69').map(l => okL(l)), g1.colonnes));
  t('retour du premier : le contact est marqué jusqu’à ce fichier-là', () => { eq(r.corps.reportes, 1); eq(date('69'), g1.de('69')[0].jusqu_a); });
  r = await envoyer(retour(g2.de('69').map(l => okL(l)), g2.colonnes));
  t('retour du second : la date avance jusqu’au second', () => { eq(r.corps.reportes, 1); eq(date('69'), g2.de('69')[0].jusqu_a); });
  f = await telecharger();
  t('aucune ligne saisie ne repart', () => eq(f.de('69').length, 0));

  console.log('\nles mêmes, retours dans l’autre ordre, le second en échec');
  tentative('73');
  const h1 = await telecharger();
  await pause(1100); tentative('73');
  const h2 = await telecharger();
  r = await envoyer(retour(h2.de('73').map(l => koL(l, 'pas passé')), h2.colonnes));
  t('le second fichier revient en échec d’abord : rien n’est marqué', () => { eq(r.corps.echecs, 1); eq(date('73'), null); });
  r = await envoyer(retour(h1.de('73').map(l => okL(l)), h1.colonnes));
  t('puis le premier revient reporté : marqué jusqu’au premier', () => { eq(r.corps.reportes, 1); eq(date('73'), h1.de('73')[0].jusqu_a); });
  f = await telecharger();
  t('seul l’appel passé depuis repart, une fois ; la note déjà saisie ne repart pas', () => { eq(f.de('73').length, 1); eq((f.de('73')[0].commentaire.match(/répondeur/g) || []).length, 1, f.de('73')[0].commentaire);
    eq(f.lignes.some(l => l.id_ligne === h2.de('73')[0].id_ligne || l.id_ligne === h1.de('73')[0].id_ligne), false); });
  await envoyer(retour(f.de('73').map(l => okL(l)), f.colonnes));

  console.log('\n« jusqu_a » lisible sur une ligne du contact, vide sur l’autre');
  await clore('74', { fiches: { 741: { decision: 'GARDER', projet }, 742: { decision: 'GARDER', projet: terrain } } });
  f = await telecharger();
  r = await envoyer(retour([okL(f.une('741')), okL(f.une('742'), { jusqu_a: '' })], f.colonnes));
  t('le contact est marqué, à la date lisible', () => { eq(r.corps.reportes, 1); eq(date('74'), f.une('741').jusqu_a); eq(r.corps.sans_date.length, 0); });
  f = await telecharger();
  t('rien ne repart pour lui', () => eq(f.de('74').length, 0));

  console.log('\nretour mixte : une ligne sans id_ligne parmi des lignes qui en portent');
  await clore('75', { fiches: { 751: { decision: 'GARDER', projet }, 752: { decision: 'GARDER', projet: terrain } } });
  await clore('76', { fiches: { 761: { decision: 'GARDER', projet }, 762: { decision: 'GARDER', projet: terrain } } });
  f = await telecharger();
  r = await envoyer(retour([okL(f.une('751')), okL(f.une('752'), { id_ligne: '' }), okL(f.une('761')), okL(f.une('762'), { id_ligne: '', id_fiche: '999', commentaire_fiche: 'réécrit' })], f.colonnes));
  t('sans doute possible : rattachée à sa ligne suivie, le contact est reporté', () => { eq(r.corps.lignes.rattachees, 1); eq(suivie(f.une('752').id_ligne).statut, 'REPORTE'); eq(date('75'), f.une('751').jusqu_a); });
  t('pas de rattachement sûr : comptée dans sans_id, jamais ignorée en silence', () => { eq(r.corps.lignes.sans_id, 1); eq(r.corps.lignes.sans_id_detail[0].id_contact, '76'); eq(r.corps.incomplets.join(','), '76'); eq(date('76'), null); });
  const m1 = f; f = await telecharger();
  t('75 ne repart pas ; pour 76 seule la ligne non reconnue repart, même identifiant', () => { eq(f.de('75').length, 0); eq(f.de('76').map(l => l.id_ligne).join(','), m1.une('762').id_ligne); });
  await envoyer(retour(f.de('76').map(l => okL(l)), f.colonnes));

  console.log('\ncontrôles gardés');
  await pause(1100);
  tentative('62');
  const f7 = await telecharger();
  t('un appel après le report : une ligne neuve, un identifiant neuf', () => { eq(f7.de('62').length, 1); vrai(f7.de('62')[0].id_ligne !== l611.id_ligne); vrai(/Non joint/.test(f7.de('62')[0].commentaire), f7.de('62')[0].commentaire); });
  const avant62 = date('62');
  r = await envoyer(retour([okL(f7.de('62')[0], { id_ligne: 'A-999999' })], f7.colonnes));
  t('identifiant inconnu : rien n’est marqué, et on le dit', () => { eq(r.corps.lignes.inconnues.join(','), 'A-999999'); eq(date('62'), avant62); });
  r = await envoyer(retour([okL(f7.de('62')[0], { id_ligne: l611.id_ligne })], f7.colonnes));
  t('identifiant d’un autre contact : pareil', () => { eq(r.corps.lignes.inconnues.join(','), l611.id_ligne); eq(date('62'), avant62); eq(suivie(l611.id_ligne).statut, 'REPORTE'); });
  const f8 = await telecharger();
  t('elle ressort sous le même identifiant', () => eq(f8.de('62')[0].id_ligne, f7.de('62')[0].id_ligne));
  r = await envoyer(retour([okL(f8.de('62')[0], { jusqu_a: '18/11/2030 10:00' })], f8.colonnes));
  t('date dans le futur : la ligne est reportée, mais à la date gardée à sa sortie, jamais dans le futur', () => { eq(r.corps.reportes, 1); eq(r.corps.lignes.dates_reprises, 1); eq(date('62'), f8.de('62')[0].jusqu_a); });
  r = await envoyer(retour([koL(f8.de('62')[0], 'trop tard')], f8.colonnes));
  t('un échec annoncé après coup sur une ligne reportée : elle reste reportée', () => { eq(r.corps.lignes.deja_traitees, 1); eq(suivie(f8.de('62')[0].id_ligne).statut, 'REPORTE'); });
  f = await telecharger();
  t('plus rien à reporter : fichier vide', () => eq(f.lignes.length, 0));

  console.log('\nle compte rendu du dernier retour est gardé par le serveur');
  r = await etat();
  t('l’état rend le dernier retour chargé, avec son détail', () => { vrai(r.compte_rendu, 'pas de compte rendu'); eq(r.compte_rendu.par, 'Ada Admin'); eq(r.compte_rendu.par_ligne, true);
    eq(r.compte_rendu.lignes.deja_traitees, 1); eq(Array.isArray(r.compte_rendu.lignes.inconnues), true); vrai(r.compte_rendu.le); });
  await pause(1100); tentative('62');
  f = await telecharger();
  await envoyer(retour([okL(f.de('62')[0], { id_ligne: 'A-888888' })], f.colonnes));
  r = await etat();
  t('une ligne laissée de côté y figure, d’où que l’import ait été fait', () => eq(r.compte_rendu.lignes.inconnues.join(','), 'A-888888'));
  await envoyer(retour([okL(f.de('62')[0])], f.colonnes));

  console.log('\ncréation revenue avec son numéro, mais zones non enregistrées');
  const avecZones = { ...neuf, secteurs: ['Grenoble'], quartiers_grenoble: [Q('Vallier'), Q('Saint-Bruno')] };
  await clore('84', { fiches: { 841: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: avecZones }] });
  await clore('85', { fiches: { 851: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: avecZones }] });
  f = await telecharger();
  t('la création porte des zones', () => vrai(JSON.parse(f.creation('84').zones_apres).length >= 1));
  r = await envoyer(retour([okL(f.une('841')), okL(f.creation('84'), { id_fiche: '17084', zones_enregistrees: '' })], f.colonnes));
  t('ligne par ligne : le numéro est rangé quand même', () => { eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-84-1'").get().x, '17084'); eq(r.corps.creations.map(c => c.numero).join(','), '17084'); });
  t('la création est reportée (jamais redemandée), l’écart des zones est dit à part', () => { eq(suivie(f.creation('84').id_ligne).statut, 'REPORTE'); eq(r.corps.creations_sans_zones.length, 1);
    vrai(/recherche créée sous le n° 17084, mais les zones ne sont pas enregistrées/.test(r.corps.creations_sans_zones[0].motif), r.corps.creations_sans_zones[0].motif); eq(r.corps.echecs, 0); eq(r.corps.reportes, 1); });
  r = await etat();
  t('l’état le garde visible', () => { eq(r.lignes.creations_sans_zones.map(c => c.numero).join(','), '17084'); eq(r.compte_rendu.creations_sans_zones.length, 1); });
  // Ancien format : le même cas. Avant, le numéro était perdu et la création redemandée.
  r = await envoyer(retour([okL(f.une('851')), okL(f.creation('85'), { id_fiche: '17085', zones_enregistrees: '1 (3)' })], f.colonnes, { sans: ['id_ligne'] }));
  t('ancien format : le numéro est rangé aussi ; le contact reste en échec, avec un motif clair', () => { eq(r.corps.par_ligne, undefined); eq(db.prepare("SELECT id_modelo_cree x FROM acq_fiches WHERE id_fiche = 'N-85-1'").get().x, '17085');
    eq(r.corps.creations.map(c => c.numero).join(','), '17085'); eq(r.corps.echecs, 1); vrai(/recherche créée sous le n° 17085, mais les zones/.test(r.corps.motifs[0].motif), r.corps.motifs[0].motif); eq(date('85'), null); });
  f = await telecharger();
  t('au fichier suivant : plus aucune demande de création ; 84 ne repart pas', () => { eq(f.lignes.some(l => l.ref_creation), false); eq(f.de('84').length, 0); });
  t('ancien format : le contact repart, la recherche sous son numéro avec ses zones à enregistrer', () => { const l = f.une('17085'); vrai(l, 'ligne 17085 absente'); eq(l.creer_fiche, ''); vrai(JSON.parse(l.zones_apres).length >= 1); eq(f.de('85').length, 2); });
  await envoyer(retour(f.de('85').map(l => okL(l, l.zones_apres ? { zones_enregistrees: zonesOk(l) } : {})), f.colonnes));

  console.log('\nun contact avec une ligne arrêtée et une autre en échec simple');
  await clore('86', { fiches: { 861: { decision: 'GARDER', projet }, 862: { decision: 'GARDER', projet: terrain } } });
  f = await telecharger();
  await envoyer(retour([koL(f.une('861'), 'note refusée'), koL(f.une('862'), 'recherche verrouillée')], f.colonnes));
  f = await telecharger();
  await envoyer(retour([koL(f.une('861'), 'note refusée encore')], f.colonnes));
  r = await etat();
  t('la ligne arrêtée attend une décision ; l’autre, en échec une fois, reste annoncée', () => { eq(r.lignes.en_attente_de_decision.some(l => l.id_ligne === f.une('861').id_ligne), true);
    eq(r.lignes.en_echec.some(l => l.id_ligne === f.une('862').id_ligne), true); eq(r.echecs.some(e => e.id_contact === '86'), true); });
  await decision('adm@t.fr', f.une('861').id_ligne, 'classer', { motif: 'N’a pas à figurer dans Modelo' });
  f = await telecharger(); await envoyer(retour(f.de('86').map(l => okL(l)), f.colonnes));

  console.log('\naucun appel ne peut tomber entre un fichier et le suivant');
  const L = require('../src/utils/modeloLignes');
  { let heure = 0, sommeils = 0; const horloge = ['2026-12-08 10:00:00', '2026-12-08 10:00:00', '2026-12-08 10:00:00', '2026-12-08 10:00:01'];
    const tours = L.attendreApres('2026-12-08 10:00:00', { maintenant: () => horloge[Math.min(heure++, 3)], dormir: () => { sommeils++; } });
    t('horloge injectée : on attend tant que la seconde du fichier n’est pas passée, puis on rend la main', () => { eq(tours, 3); eq(sommeils, 3); });
    t('si elle est déjà passée, on n’attend pas', () => eq(L.attendreApres('2026-12-08 09:59:59', { maintenant: () => '2026-12-08 10:00:00', dormir: () => { throw new Error('ne devait pas dormir'); } }), 0)); }
  tentative('62');
  f = await telecharger();
  const apresFichier = db.prepare("SELECT datetime('now') d").get().d;
  tentative('62');
  t('dès que le fichier est rendu, l’horloge a dépassé sa date : un appel enregistré aussitôt est daté après', () => { vrai(apresFichier > f.de('62')[0].jusqu_a, `${apresFichier} / ${f.de('62')[0].jusqu_a}`);
    vrai(db.prepare("SELECT MAX(horodatage) h FROM acq_appels WHERE id_contact = '62'").get().h > f.de('62')[0].jusqu_a); });
  await envoyer(retour(f.de('62').map(l => okL(l)), f.colonnes));
  f = await telecharger();
  t('cet appel part dans le fichier suivant, une fois', () => { eq(f.de('62').length, 1); eq((f.de('62')[0].commentaire.match(/répondeur/g) || []).length, 1, f.de('62')[0].commentaire); });
  await envoyer(retour(f.de('62').map(l => okL(l)), f.colonnes));

  console.log('\ncontacts d’essai effacés : leurs lignes suivies aussi');
  db.prepare("INSERT INTO acq_contacts (id_contact, nom, prenom, tel_portable, madame_fichier) VALUES ('70', 'ZZTEST ROMEO', 'Zoé', '0600000070', 'Lila Essai')").run();
  db.prepare("INSERT INTO acq_fiches (id_fiche, id_contact, type_recherche, communes) VALUES ('701', '70', 'Achat', 'Meylan')").run();
  tentative('70');
  f = await telecharger();
  t('le contact d’essai a sa ligne suivie', () => { eq(f.de('70').length, 1); eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE mission = 'ACQ' AND id_ref = '70'").get().n, 1); });
  const autres = db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE id_ref <> '70'").get().n;
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/essais/effacer', { confirmer: 'ZZTEST' });
  t('effacé avec lui, et seulement les siennes', () => { eq(r.corps.retires, 1); eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE id_ref = '70'").get().n, 0);
    eq(db.prepare('SELECT COUNT(*) n FROM modelo_lignes').get().n, autres); });

  // --- Opération anciens clients ---------------------------------------------
  console.log('\nopération anciens clients');
  const fiche = (id, nom) => db.prepare(`INSERT INTO op_contacts (id_modelo, nom, prenom, conseiller, agence, script, courrier_etat, a_dispatcher, tel_portable, role)
    VALUES (?, ?, 'Paul', 'Lila Essai', 'LE QUAI', 1, 'ENVOYE', 0, '0639980001', 'ACQUEREUR')`).run(id, nom);
  const opTentative = (id) => db.prepare("INSERT INTO op_appels (id_modelo, conseiller, issue, horodatage) VALUES (?, 'Lila Essai', 'REPONDEUR', datetime('now'))").run(id);
  for (const [id, nom] of [['P-1', 'SIERRA'], ['P-2', 'TANGO'], ['P-3', 'UNIFORM'], ['P-4', 'VICTOR'], ['P-5', 'WHISKY']]) { fiche(id, nom); opTentative(id); }
  const opDate = (id) => db.prepare('SELECT modelo_reporte_le d FROM op_contacts WHERE id_modelo = ?').get(id).d;
  const lire = async (suffixe = '') => { const x = await req('adm@t.fr', 'GET', '/operation/modelo/a-reporter' + suffixe); return { ...x.corps, de: (id) => x.corps.fiches.find(l => l.id_modelo === id) }; };
  const exporter = () => lire('?enregistrer=1');   // le bouton « À reporter »
  const opRetour = (lignes) => req('adm@t.fr', 'POST', '/operation/modelo/retour', { lignes });
  const opDecision = (qui, idLigne, quoi, corps = {}) => req(qui, 'POST', `/operation/modelo/lignes/${idLigne}/${quoi}`, corps);

  let o = await lire();
  t('lire sans exporter n’écrit rien (affichage, bouton « Recommandations »)', () => { eq(o.fiches.length, 5); eq(o.fiches.every(l => l.id_ligne === ''), true); eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE mission = 'OPE'").get().n, 0); });
  const o1 = await exporter();
  t('chaque fiche du fichier a son id_ligne, en dernière colonne', () => { eq(o1.fiches.length, 5); eq(o1.fiches.every(l => /^O-\d{6}$/.test(l.id_ligne)), true);
    eq(new Set(o1.fiches.map(l => l.id_ligne)).size, 5); eq(Object.keys(o1.fiches[0]).pop(), 'id_ligne'); });
  const o2 = await exporter();
  t('report suivant : les mêmes identifiants', () => eq(o2.fiches.map(l => l.id_ligne).join(','), o1.fiches.map(l => l.id_ligne).join(',')));
  r = await opRetour([
    { id_modelo: 'P-1', statut: 'reporté', jusqu_a: o2.de('P-1').jusqu_a, id_ligne: o2.de('P-1').id_ligne },
    { id_modelo: 'P-2', statut: 'échec', motif_echec: 'fiche introuvable', id_ligne: o2.de('P-2').id_ligne },
    { id_modelo: 'P-3', statut: 'échec', motif_echec: 'ancien format' },
    { id_modelo: 'P-4', statut: 'reporté', id_ligne: o2.de('P-1').id_ligne },
  ]);
  t('retour par ligne : reportée, en échec, et un identifiant qui n’est pas celui de la fiche', () => { eq(r.statut, 200); eq(r.corps.reportees, 1); eq(r.corps.echecs, 2);
    eq(r.corps.lignes_inconnues.length, 1); eq(opDate('P-1'), o2.de('P-1').jusqu_a); eq(opDate('P-4'), null); });
  r = await opRetour([{ id_modelo: 'P-2', statut: 'échec', motif_echec: 'fiche introuvable', id_ligne: o2.de('P-2').id_ligne }]);
  t('un autre retour en échec pour la même sortie : le compteur ne bouge pas', () => { eq(r.corps.arretees.length, 0); eq(suivie(o2.de('P-2').id_ligne).nb_echecs, 1); });
  await lire(); await lire();
  r = await opRetour([{ id_modelo: 'P-2', statut: 'échec', motif_echec: 'fiche introuvable', id_ligne: o2.de('P-2').id_ligne }]);
  t('le même retour rechargé : refusé', () => { eq(r.statut, 409); vrai(/déjà été chargé/.test(r.corps.error)); });
  r = await opRetour([{ id_modelo: 'P-2', statut: 'échec', motif_echec: 'après deux clics sur Recommandations', id_ligne: o2.de('P-2').id_ligne }]);
  t('cliquer « Recommandations » entre deux retours ne compte pas pour une sortie', () => { eq(r.corps.arretees.length, 0); eq(suivie(o2.de('P-2').id_ligne).nb_echecs, 1); eq(suivie(o2.de('P-2').id_ligne).emissions, 2); });
  const o3 = await exporter();
  t('la fiche reportée ne repart plus', () => eq(!!o3.de('P-1'), false));
  t('la fiche en échec repart, même identifiant', () => eq(o3.de('P-2').id_ligne, o2.de('P-2').id_ligne));
  t('ancien format (sans id_ligne) : la fiche en échec repart comme avant, sans échec compté', () => { eq(o3.de('P-3').id_ligne, o2.de('P-3').id_ligne); eq(suivie(o3.de('P-3').id_ligne).nb_echecs, 0); });
  r = await opRetour([{ id_modelo: 'P-1', statut: 'reporté', jusqu_a: '2020-01-01 00:00:00', id_ligne: o2.de('P-1').id_ligne }]);
  t('un retour tardif sur une fiche déjà reportée : elle ne bouge pas', () => { eq(r.corps.deja_reportees, 1); eq(r.corps.reportees, 0); eq(opDate('P-1'), o2.de('P-1').jusqu_a); });
  r = await opRetour([{ id_modelo: 'P-2', statut: 'échec', motif_echec: 'toujours introuvable', id_ligne: o3.de('P-2').id_ligne },
    { id_modelo: 'P-5', statut: 'échec', motif_echec: 'refus A', id_ligne: o3.de('P-5').id_ligne }]);
  t('deuxième échec après une deuxième sortie : la ligne s’arrête', () => { eq(r.corps.arretees.length, 1); eq(r.corps.arretees[0].id_modelo, 'P-2'); });
  let o4 = await exporter();
  t('elle n’est plus émise, et figure parmi celles qui attendent une décision, avec son motif', () => { eq(!!o4.de('P-2'), false);
    eq(o4.arretees.length, 1); eq(o4.arretees[0].id_ligne, o3.de('P-2').id_ligne); eq(o4.arretees[0].motif, 'toujours introuvable'); eq(o4.arretees[0].nom, 'TANGO'); eq(opDate('P-2'), null); });
  r = await req('adm@t.fr', 'GET', '/operation/pilotage');
  t('pilotage : le compteur ne promet que ce que le fichier contiendra', () => { eq(r.corps.modelo.a_reporter, o4.fiches.length); eq(r.corps.modelo.a_decider, 1); });
  r = await opDecision('l@t.fr', o3.de('P-2').id_ligne, 'renvoyer');
  t('décider est réservé à l’administrateur', () => eq(r.statut, 403));
  r = await opDecision('adm@t.fr', o3.de('P-2').id_ligne, 'renvoyer', { motif: 'fiche retrouvée' });
  o4 = await exporter();
  t('Renvoyer : la fiche repart, même identifiant, compteur à zéro', () => { eq(r.statut, 200); eq(o4.de('P-2').id_ligne, o3.de('P-2').id_ligne); eq(suivie(o3.de('P-2').id_ligne).nb_echecs, 0); eq(o4.arretees.length, 0);
    vrai(db.prepare("SELECT 1 FROM op_journal WHERE action = 'MODELO_LIGNE_RENVOYEE' AND id_modelo = 'P-2'").get()); });
  r = await opRetour([{ id_modelo: 'P-5', statut: 'échec', motif_echec: 'refus B', id_ligne: o4.de('P-5').id_ligne }]);
  await pause(1100); opTentative('P-5');
  let o5 = await exporter();
  t('fiche arrêtée, un appel de plus, sans décision : rien ne sort pour elle', () => { eq(!!o5.de('P-5'), false); eq(o5.arretees.map(a => a.id_modelo).join(','), 'P-5'); eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE id_ref = 'P-5'").get().n, 1); });
  r = await opDecision('adm@t.fr', o4.de('P-5').id_ligne, 'classer');
  t('classer sans motif : refusé', () => { eq(r.statut, 400); eq(suivie(o4.de('P-5').id_ligne).statut, 'ECHEC'); });
  r = await opDecision('adm@t.fr', o4.de('P-5').id_ligne, 'classer', { motif: 'Autre : fiche supprimée' });
  o5 = await lire();
  t('le motif est gardé, au journal et dans le suivi', () => { eq(o5.classees[0].motif, 'Autre : fiche supprimée'); eq(o5.classees[0].nom, 'WHISKY');
    eq(JSON.parse(db.prepare("SELECT details FROM op_journal WHERE action = 'MODELO_LIGNE_CLASSEE' AND id_modelo = 'P-5'").get().details).motif, 'Autre : fiche supprimée'); });
  t('Classer sans reporter : la note ne repart plus, la fiche est tenue pour à jour jusqu’à cette note', () => { eq(r.statut, 200); eq(suivie(o4.de('P-5').id_ligne).statut, 'CLASSEE'); eq(o5.arretees.length, 0); eq(opDate('P-5'), o4.de('P-5').jusqu_a); });
  o5 = await exporter();
  t('l’appel passé pendant l’attente part maintenant, seul', () => { vrai(o5.de('P-5'), 'P-5 absente'); vrai(o5.de('P-5').id_ligne !== o4.de('P-5').id_ligne); eq((o5.de('P-5').commentaire.match(/répondeur/g) || []).length, 1, o5.de('P-5').commentaire); });
  // Renvoyer après un appel de plus : la note part à jour, une fois.
  fiche('P-6', 'YANKEE'); opTentative('P-6');
  let p6 = (await exporter()).de('P-6');
  await opRetour([{ id_modelo: 'P-6', statut: 'échec', motif_echec: 'un', id_ligne: p6.id_ligne }]); await exporter();
  await opRetour([{ id_modelo: 'P-6', statut: 'échec', motif_echec: 'deux', id_ligne: p6.id_ligne }]);
  await pause(1100); opTentative('P-6');
  await opDecision('adm@t.fr', p6.id_ligne, 'renvoyer');
  const p6b = (await exporter()).de('P-6');
  t('Renvoyer après un appel de plus : une seule note, à jour des deux appels', () => { vrai(p6b, 'P-6 absente'); eq((p6b.commentaire.match(/répondeur/g) || []).length, 2, p6b.commentaire); });
  await opRetour([{ id_modelo: 'P-6', statut: 'reporté', jusqu_a: p6b.jusqu_a, id_ligne: p6b.id_ligne }]);
  // Un retour tardif ne fait pas reculer la date.
  fiche('P-7', 'ZOULOU'); opTentative('P-7');
  const t1 = (await exporter()).de('P-7'); await pause(1100); opTentative('P-7'); const t2 = (await exporter()).de('P-7');
  await opRetour([{ id_modelo: 'P-7', statut: 'reporté', jusqu_a: t2.jusqu_a, id_ligne: t2.id_ligne }]);
  r = await opRetour([{ id_modelo: 'P-7', statut: 'reporté', jusqu_a: t1.jusqu_a, id_ligne: t1.id_ligne }]);
  const apresTardif = await exporter();
  t('retour du premier fichier arrivé après celui du second : la date ne recule pas, la note ne repart pas', () => { eq(r.statut, 200); eq(opDate('P-7'), t2.jusqu_a); eq(!!apresTardif.de('P-7'), false); eq(!!apresTardif.de('P-6'), false); });
  // Date « jusqu_a » d'un retour suivi : reconnue, ou reprise de la sortie de la ligne.
  fiche('P-8', 'ALBAN'); opTentative('P-8'); fiche('P-9', 'BRUNE'); opTentative('P-9');
  const d8 = await exporter();
  const apresExport = db.prepare("SELECT datetime('now') d").get().d;
  t('opération : dès que le fichier est rendu, l’horloge a dépassé la date de son dernier élément', () => vrai(apresExport > d8.de('P-8').jusqu_a, `${apresExport} / ${d8.de('P-8').jusqu_a}`));
  const tableur = d8.de('P-8').jusqu_a.replace(/^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d).*/, '$3/$2/$1 $4');
  r = await opRetour([{ id_modelo: 'P-8', statut: 'reporté', jusqu_a: tableur, id_ligne: d8.de('P-8').id_ligne }, { id_modelo: 'P-9', statut: 'reporté', jusqu_a: '2031-01-01 10:00:00', id_ligne: d8.de('P-9').id_ligne }]);
  t('date reformatée par un tableur, ou dans le futur : la fiche est marquée à la date gardée à la sortie de la ligne', () => { eq(r.corps.reportees, 2); eq(opDate('P-8'), d8.de('P-8').jusqu_a); eq(opDate('P-9'), d8.de('P-9').jusqu_a); eq(r.corps.dates_reprises, 2); });
  await pause(1100); opTentative('P-9');
  const d9 = await exporter();
  t('ce qui arrive ensuite repart bien (une date dans le futur l’aurait caché)', () => { vrai(d9.de('P-9'), 'P-9 absente'); eq(!!d9.de('P-8'), false); });
  r = await opRetour([{ id_modelo: 'P-9', statut: 'reporté', jusqu_a: d9.de('P-9').jusqu_a, id_ligne: 'O-777777' }]);
  const cr = await lire();
  t('opération : le compte rendu du dernier retour est gardé et rendu avec le report', () => { vrai(cr.compte_rendu, 'pas de compte rendu'); eq(cr.compte_rendu.lignes_inconnues.join(','), 'O-777777'); eq(cr.compte_rendu.par, 'Ada Admin'); });
  await opRetour([{ id_modelo: 'P-9', statut: 'reporté', jusqu_a: d9.de('P-9').jusqu_a, id_ligne: d9.de('P-9').id_ligne }]);
  // La pastille du listing et le panneau : même nombre pour l'administrateur ; rien de changé pour un manager.
  fiche('P-10', 'CLOVIS'); opTentative('P-10');
  let p10 = (await exporter()).de('P-10');
  await opRetour([{ id_modelo: 'P-10', statut: 'échec', motif_echec: 'un', id_ligne: p10.id_ligne }]); await exporter();
  await opRetour([{ id_modelo: 'P-10', statut: 'échec', motif_echec: 'deux', id_ligne: p10.id_ligne }]);
  const fichier = await lire(), listeAdmin = (await req('adm@t.fr', 'GET', '/operation/listing')).corps, listeManager = (await req('m@t.fr', 'GET', '/operation/listing')).corps;
  t('listing de l’administrateur : « à reporter » = les fiches du prochain fichier (la fiche arrêtée n’y est pas)', () => { eq(listeAdmin.lignes.filter(l => l.a_reporter).length, fichier.fiches.length);
    eq(listeAdmin.lignes.find(l => l.id_modelo === 'P-10').a_reporter, false); eq(fichier.arretees.map(a => a.id_modelo).join(','), 'P-10'); });
  t('listing d’un manager : inchangé, la fiche arrêtée y reste « à reporter »', () => { eq(listeManager.statut === undefined, true); eq(listeManager.lignes.find(l => l.id_modelo === 'P-10').a_reporter, true); });
  await opDecision('adm@t.fr', p10.id_ligne, 'classer', { motif: 'N’a pas à figurer dans Modelo' });
  r = await req('adm@t.fr', 'GET', '/operation/mon-acces');
  t('accueil de l’administrateur (opération) : même compte que le fichier', () => { eq(r.corps.modelo_a_reporter, apresTardif.fiches.length); eq(r.corps.modelo_a_decider, 0); });
  r = await req('l@t.fr', 'GET', '/operation/mon-acces');
  t('un conseiller reçoit les champs d’avant, sans le nouveau', () => { eq(r.corps.modelo_a_reporter, null); eq('modelo_a_decider' in r.corps, false); });
  // Ancien format de bout en bout : sans id_ligne, la fiche est marquée comme avant.
  r = await opRetour([{ id_modelo: 'P-3', statut: 'reporté', jusqu_a: o5.de('P-3').jusqu_a }, { id_modelo: 'P-4', statut: 'reporté' }]);
  const o6 = await exporter();
  t('ancien format : reportées, elles sortent du report', () => { eq(r.corps.reportees, 2); eq(opDate('P-3'), o5.de('P-3').jusqu_a); vrai(opDate('P-4')); eq(!!o6.de('P-3'), false); eq(!!o6.de('P-4'), false); });
  t('et leurs lignes suivies sont soldées', () => eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE mission = 'OPE' AND id_ref IN ('P-3','P-4') AND statut = 'REPORTE'").get().n, 2));
  r = await opRetour([{ id_modelo: 'P-3', statut: 'reporté', jusqu_a: o5.de('P-3').jusqu_a }, { id_modelo: 'P-4', statut: 'reporté' }]);
  t('un retour à l’ancien format reste rechargeable, comme avant', () => { eq(r.statut, 200); eq(r.corps.reportees, 2); });

  console.log('\nvider la Mission Acquéreurs : ses lignes suivies partent en corbeille, pas celles de l’opération');
  // Un contact entamé (une ligne reportée, l'autre en échec) et un contact en
  // attente : après la remise, le fichier doit être exactement le même.
  await clore('78', { fiches: { 781: { decision: 'GARDER', projet } } });
  await pause(1100); tentative('66'); tentative('66');
  f = await telecharger();
  db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, canal, issue) VALUES ('66', 'Lila Essai', 'APPEL', 'PAS_DE_REPONSE')").run();
  await envoyer(retour([okL(f.une('661')), koL(f.une('662'), 'refus')], f.colonnes));
  const avantVidage = await telecharger();
  t('avant : une ligne en échec qui repart seule, et une ligne en attente', () => { eq(avantVidage.de('66').map(l => l.id_ligne).join(','), f.une('662').id_ligne); eq(avantVidage.de('78').length, 1); eq(avantVidage.lignes.length, 2); });
  const nb = (m) => db.prepare('SELECT COUNT(*) n FROM modelo_lignes WHERE mission = ?').get(m).n;
  const photo = () => JSON.stringify(db.prepare("SELECT id_ligne, id_ref, statut, nb_echecs, sorties, depuis, cle FROM modelo_lignes WHERE mission = 'ACQ' ORDER BY id").all());
  const acqAvant = nb('ACQ'), opeAvant = nb('OPE'), photoAvant = photo();
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/vider', { confirmation: 'EFFACER' });
  t('vidée : plus de ligne Acquéreurs, celles de l’opération intactes', () => { eq(r.statut, 200, JSON.stringify(r.corps)); vrai(acqAvant > 0); eq(nb('ACQ'), 0); eq(nb('OPE'), opeAvant); });
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/corbeille/restaurer', { lot: r.corps.lot });
  t('lot remis : les lignes suivies reviennent à l’identique', () => { eq(r.statut, 200, JSON.stringify(r.corps)); eq(nb('ACQ'), acqAvant); eq(photo(), photoAvant); });
  const apresRemise = await telecharger();
  t('après la remise, le fichier est le même : mêmes lignes, mêmes identifiants, rien de plus', () => { eq(signature(apresRemise), signature(avantVidage)); eq(apresRemise.lignes.length, 2); });

  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
