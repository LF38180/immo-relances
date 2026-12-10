// Mission Acquéreurs, issue « Doublon » de la fiche d'appel (09/12/2026) :
// recherche du contact gardé, refus, sortie durable de la file, lignes du
// report Modelo, annulation par l'administration, compteurs d'appels.
// Noms, téléphones et adresses inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acq-doublon-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'dev';

const { db } = require('../src/database.js');
const I = require('../src/utils/acqImport');
const M = require('../src/utils/acqModelo');
const L = require('../src/utils/modeloLignes');
let ok = 0, ko = 0;
const t = (n, f) => { try { f(); console.log('  ok  ', n); ok++; }
  catch (e) { console.log('  KO  ', n, '→', e.message); ko++; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };
const vrai = (v, m) => { if (!v) throw new Error(m || 'condition fausse'); };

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
const ENTETE = 'id_fiche;id_contact;civilite;nom;prenom;email;tel_portable;stop_tel;stop_mail;type_contact;suivi_par_contact;type_recherche;type_bien;budget_max;communes;alertes_a_verifier';
const F = (idf, idc, nom, prenom, tel, plus = {}) => { const o = { id_fiche: idf, id_contact: idc, civilite: 'Mme', nom, prenom, tel_portable: tel,
  stop_tel: 'NON', stop_mail: 'NON', type_contact: 'Acquéreur', type_recherche: 'Achat', type_bien: 'Maison', budget_max: '300000', communes: 'Meylan', ...plus };
  return ENTETE.split(';').map(k => o[k] ?? '').join(';'); };
// 71 : la fiche que l'on garde. 72 : son doublon (même téléphone, écrit autrement).
// 73 : même e-mail que 72. 74 : doublon « non retrouvé ». 75 : doublon d'un numéro
// saisi à la main, absent de l'appli. 76 : témoin, reste dans la file. 77 : stop
// téléphone (hors file). 78 : doublon annulé avant le report.
const CSV = [ENTETE,
  F('711', '71', 'DURAND-ESSAI', 'Éloïse', '06 00 00 00 71', { email: 'eloise.durand@exemple.test' }), F('712', '71', 'DURAND-ESSAI', 'Éloïse', '06 00 00 00 71', { type_bien: 'Appartement' }),
  F('721', '72', 'DURAND ESSAI', 'Eloise', '+33 6 00 00 00 71', { email: 'Commun@Exemple.test' }), F('722', '72', 'DURAND ESSAI', 'Eloise', '+33 6 00 00 00 71'),
  F('731', '73', 'MARTINEAU', 'Zoé', '0600000073', { email: 'commun@exemple.test' }),
  F('741', '74', 'PETITBON', 'Rémi', '0600000074'),
  F('751', '75', 'GRANDJEAN', 'Noël', '0600000075'),
  F('761', '76', 'LEFÈVRE', 'Anaïs', '0600000076'),
  F('771', '77', 'STOPPÉ', 'Inès', '0600000077', { stop_tel: 'OUI' }),
  F('781', '78', 'REVENANT', 'Côme', '0600000078')].join('\n');
I.importer(CSV, { madameFichier: 'Lila Essai', simulation: false });
const cherche = async (id, q) => (await req('l@t.fr', 'POST', `/acquereurs/contacts/${id}/doublon/recherche`, { q: q ?? '' })).corps;
const ids = (liste) => liste.map(x => x.id_contact).join(',');
const dansLaFile = async () => (await req('l@t.fr', 'GET', '/acquereurs/file')).corps.file.map(x => x.id_contact);
const appels = () => db.prepare('SELECT COUNT(*) n FROM acq_appels').get().n;
const suivi = async () => { const s = (await req('l@t.fr', 'GET', '/acquereurs/suivi')).corps; return `${s.appels}/${s.traites}/${s.joints}`; };

(async () => {
  console.log('avant tout doublon : le report ne change pas');
  // Non-régression : une personne appelée qui n'a AUCUNE recherche ne sortait
  // aucune ligne. Elle ne doit pas en sortir une (note à id_fiche vide) aujourd'hui.
  db.prepare("INSERT INTO acq_contacts (id_contact, nom, prenom, tel_portable, madame_fichier) VALUES ('90', 'SANSFICHE', 'Paul', '0600000090', 'Lila Essai')").run();
  let r = await req('l@t.fr', 'POST', '/acquereurs/contacts/90/tentative', { issue: 'PAS_DE_REPONSE', cle: 't90' });
  eq(r.statut, 201, 'tentative sans recherche');
  t('base sans doublon : un contact appelé sans recherche ne sort aucune ligne, comme avant', () => {
    const maintenant = db.prepare("SELECT datetime('now') d").get().d;
    eq(db.prepare('SELECT COUNT(*) n FROM acq_doublons').get().n, 0); eq(M.aReporter().map(c => c.id_contact).join(','), '90');
    eq(JSON.stringify(M.lignesReport(maintenant)), '[]'); eq(M.lignesSuivies(maintenant).lignes.length, 0); });

  console.log('\nla recherche');
  r = await cherche('72');
  t('d’office : même téléphone (écrit autrement) et même e-mail (casse différente)', () => eq(ids(r.memes), '71,73'));
  t('sans texte, pas de résultat de recherche', () => eq(r.resultats.length, 0));
  r = await cherche('72', 'eloise');
  t('prénom sans accent : trouve « Éloïse », jamais la fiche ouverte', () => eq(ids(r.resultats), '71'));
  r = await cherche('71', 'LEFEVRE ana');
  t('nom et prénom, sans casse ni accents', () => eq(ids(r.resultats), '76'));
  r = await cherche('76', '71');
  t('numéro Modelo du contact', () => eq(r.resultats[0].id_contact, '71'));
  r = await cherche('76', '712');
  t('numéro Modelo d’une recherche', () => eq(ids(r.resultats), '71'));
  r = await cherche('71', '06.00.00.00.76');
  t('téléphone, quelle que soit l’écriture', () => eq(ids(r.resultats), '76'));
  r = await cherche('71', 'commun@exemple');
  t('e-mail', () => eq(ids(r.resultats), '72,73'));
  r = await cherche('71', 'e');
  t('un seul caractère : rien, et c’est dit', () => { eq(r.resultats.length, 0); eq(r.court, true); });
  r = await cherche('71', 'stoppe');
  t('un contact hors de la file est trouvé, avec la raison', () => { eq(ids(r.resultats), '77'); eq(r.resultats[0].etat.code, 'SORTI'); vrai(/stop/i.test(r.resultats[0].etat.libelle)); });
  r = await cherche('72', 'durand');
  t('chaque résultat montre ses recherches et son état dans la mission', () => { const x = r.resultats[0];
    eq(x.recherches.map(f => f.numero).join(','), '711,712'); eq(x.recherches[1].type_bien, 'Appartement'); eq(x.recherches[0].secteur, 'Meylan');
    eq(x.recherches[0].budget_max, 300000); eq(x.recherches[0].archivee, false); eq(x.etat.code, 'FILE'); eq(x.choisissable, true); });
  db.transaction(() => { for (let i = 0; i < 25; i++) db.prepare("INSERT INTO acq_contacts (id_contact, nom, prenom, tel_portable, madame_fichier) VALUES (?, 'FOULE', ?, ?, 'Lila Essai')").run(String(9000 + i), 'Test' + i, '06110000' + String(i).padStart(2, '0')); })();
  r = await cherche('71', 'foule');
  t('vingt résultats au plus, et l’écran sait qu’il y en a d’autres', () => { eq(r.resultats.length, 20); eq(r.trop, true); });
  db.prepare("DELETE FROM acq_contacts WHERE nom = 'FOULE'").run();

  console.log('\nles refus');
  const marquer = (id, corps) => req('l@t.fr', 'POST', `/acquereurs/contacts/${id}/doublon`, corps);
  r = await marquer('72', { id_contact_garde: '72' });
  t('doublon de soi-même : refusé', () => { eq(r.statut, 400); vrai(/elle-même/.test(r.corps.error)); });
  r = await marquer('72', { numero: '72' });
  t('son propre numéro saisi à la main : refusé', () => eq(r.statut, 400));
  r = await marquer('74', { non_retrouve: true, note: '  ' });
  t('« non retrouvé » sans note : refusé', () => { eq(r.statut, 400); vrai(/note/.test(r.corps.error)); });
  r = await marquer('75', { numero: '12A45' });
  t('numéro saisi avec autre chose que des chiffres : refusé', () => eq(r.statut, 400));
  r = await marquer('75', {});
  t('rien de choisi : refusé', () => eq(r.statut, 400));
  r = await marquer('75', { id_contact_garde: '4040' });
  t('contact choisi inconnu : refusé', () => eq(r.statut, 404));
  t('aucun refus n’a rien écrit', () => { eq(db.prepare('SELECT COUNT(*) n FROM acq_doublons').get().n, 0); eq(db.prepare("SELECT COUNT(*) n FROM acq_contacts WHERE statut = 'DOUBLON'").get().n, 0); });

  console.log('\nla validation');
  // Un vrai appel sur le témoin, et un rappel convenu sur 78, pour que les compteurs ne soient pas à zéro.
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/76/tentative', { issue: 'PAS_DE_REPONSE', cle: 't76' });
  eq(r.statut, 201, 'tentative témoin');
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/78/cloture', { statut_final: 'A_RAPPELER', date_prochaine_action: '2027-01-15T10:00', cle: 'c78' });
  eq(r.statut, 201, 'rappel convenu');
  const appelsAvant = appels(), suiviAvant = await suivi();
  const accueilAvant = (await req('l@t.fr', 'GET', '/acquereurs/accueil')).corps;
  r = await marquer('72', { id_contact_garde: '71', note: 'Même personne, deux orthographes du nom.' });
  t('doublon validé, sans validation de l’administration', () => { eq(r.statut, 201); eq(r.corps.id_contact_garde, '71'); });
  t('la fiche porte le statut DOUBLON et une trace dans acq_doublons', () => { eq(db.prepare("SELECT statut FROM acq_contacts WHERE id_contact = '72'").get().statut, 'DOUBLON');
    const d = db.prepare("SELECT * FROM acq_doublons WHERE id_contact = '72'").get(); eq(d.id_contact_garde, '71'); eq(d.non_retrouve, 0); eq(d.madame_fichier, 'Lila Essai'); eq(d.annule_le, null); vrai(d.user_id > 0); });
  t('rien n’est effacé : ses deux recherches sont toujours là', () => eq(db.prepare("SELECT COUNT(*) n FROM acq_fiches WHERE id_contact = '72'").get().n, 2));
  let file = await dansLaFile();
  t('elle sort de la file, le contact gardé y reste', () => { eq(file.includes('72'), false); eq(file.includes('71'), true); });
  r = await marquer('72', { id_contact_garde: '71' });
  t('la même fiche une seconde fois : refusé', () => eq(r.statut, 409));
  r = await marquer('73', { id_contact_garde: '72' });
  t('doublon d’un doublon : refusé, message clair', () => { eq(r.statut, 409); vrai(/lui-même marqué doublon/.test(r.corps.error)); });
  r = await marquer('73', { numero: '72' });
  t('… même en saisissant son numéro à la main', () => eq(r.statut, 409));
  r = await cherche('73', 'durand');
  t('la recherche montre qu’un contact est déjà marqué doublon, et ne le propose pas', () => { const x = r.resultats.find(y => y.id_contact === '72'); eq(x.etat.code, 'DOUBLON'); eq(x.choisissable, false); });
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/72/tentative', { issue: 'PAS_DE_REPONSE', cle: 't72' });
  t('plus d’appel enregistré sur une fiche marquée doublon', () => eq(r.statut, 409));
  r = await marquer('74', { non_retrouve: true, note: 'Dit avoir une autre fiche chez nous, introuvable.' });
  t('« non retrouvé » avec une note : accepté', () => { eq(r.statut, 201); eq(r.corps.non_retrouve, true); });
  r = await marquer('75', { numero: '99999', note: 'Fiche vue dans Modelo.' });
  t('numéro Modelo saisi à la main, absent de l’appli : accepté', () => { eq(r.statut, 201); eq(r.corps.numero_saisi, '99999'); eq(r.corps.id_contact_garde, null); });
  r = await marquer('78', { id_contact_garde: '76' });
  eq(r.statut, 201, 'doublon 78');
  const suiviApres = await suivi();
  t('un doublon n’est pas un appel : aucun appel de plus en base', () => eq(appels(), appelsAvant));
  t('… et le suivi ne bouge pas (appels / traités / joints)', () => eq(suiviApres, suiviAvant));
  const accueilApres = (await req('l@t.fr', 'GET', '/acquereurs/accueil')).corps;
  t('accueil : « joints » inchangé ; les doublons jamais appelés ne comptent plus dans « jamais appelés »', () => { eq(accueilApres.joints, accueilAvant.joints);
    eq(accueilApres.jamais_appeles, accueilAvant.jamais_appeles - 3); });
  r = await req('l@t.fr', 'GET', '/acquereurs/effectues');
  t('« Effectués » ne liste que les appels', () => eq(r.corps.length, 3));

  console.log('\nla sortie est durable');
  I.importer(CSV, { madameFichier: 'Lila Essai', simulation: false });
  file = await dansLaFile();
  t('après un réimport du même fichier, les doublons ne reviennent pas dans la file', () => { eq(['72', '74', '75', '78'].some(x => file.includes(x)), false); eq(file.includes('71'), true);
    eq(db.prepare("SELECT COUNT(*) n FROM acq_contacts WHERE statut = 'DOUBLON'").get().n, 4); });

  console.log('\nl’administration');
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/contacts');
  const adm = (id) => r.corps.contacts.find(c => c.id_contact === id);
  t('la liste des contacts dit de qui la fiche est le doublon', () => { eq(adm('72').doublon_motif, 'Doublon de DURAND-ESSAI Éloïse (n° 71)'); eq(adm('74').doublon_motif, 'Doublon, contact non retrouvé');
    eq(adm('75').doublon_motif, 'Doublon du contact n° 99999'); eq(adm('71').doublon_motif, undefined); });
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/78/reintegrer', {});
  t('annulation avant le report : le doublon est levé, pas effacé', () => { eq(r.statut, 200); eq(r.corps.doublon_leve, true); eq(r.corps.doublon_deja_parti, false);
    const d = db.prepare("SELECT * FROM acq_doublons WHERE id_contact = '78'").get(); vrai(d.annule_le); eq(d.annule_par, 'Ada Admin'); });
  t('la fiche retrouve son statut et son rappel d’avant', () => { const c = db.prepare("SELECT statut, rappel_le, exclu_leve FROM acq_contacts WHERE id_contact = '78'").get();
    eq(c.statut, 'A_RAPPELER'); eq(c.rappel_le, '2027-01-15T10:00'); eq(c.exclu_leve, 0); });

  console.log('\nle report Modelo');
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report');
  t('l’aperçu : rien n’attend une validation', () => { eq(r.statut, 200); eq(r.corps.a_valider, 0); eq(r.corps.retenues.lignes, 0); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const lu1 = I.lire(r.texte), f1 = lu1.lignes;
  const de = (f, idc) => f.filter(l => l.id_contact === idc);
  t('le format du fichier ne change pas : mêmes colonnes, id_ligne en dernier', () => { eq(lu1.colonnes.join(';'), M.COLONNES.join(';')); eq(lu1.colonnes[lu1.colonnes.length - 1], 'id_ligne'); });
  t('fiche doublon : la note dit de qui, avec la note de l’appelante, sur la première ligne seulement', () => { const l = de(f1, '72'); eq(l.length, 2);
    eq(l[0].commentaire, '[MISSION ACQUÉREURS 2026] Doublon du contact n° 71 (DURAND-ESSAI Éloïse). Même personne, deux orthographes du nom.'); eq(l[1].commentaire, ''); eq(l[0].agent, 'Lila Essai'); });
  t('fiche doublon : ses recherches partent à l’archivage, avec le motif', () => { const l = de(f1, '72'); eq(l.map(x => x.id_fiche).join(','), '721,722'); eq(l.every(x => x.archiver_fiche === 'oui'), true);
    vrai(/doublon du contact n° 71/.test(l[0].commentaire_fiche)); vrai(/par Lila Essai/.test(l[1].commentaire_fiche)); eq(l.every(x => x.alerte_mail === 'non'), true); });
  t('contact gardé : une seule ligne, une note, rien d’autre ne change', () => { const l = de(f1, '71'); eq(l.length, 1);
    eq(l[0].commentaire, '[MISSION ACQUÉREURS 2026] Doublon repéré : le contact n° 72 (DURAND ESSAI Eloise) est la même personne, ses recherches ont été archivées.');
    const autres = M.COLONNES.filter(k => !['id_contact', 'id_fiche', 'nom', 'prenom', 'agent', 'date_note', 'type_note', 'commentaire', 'jusqu_a', 'id_ligne'].includes(k));
    eq(autres.filter(k => l[0][k] !== '').join(','), ''); });
  t('« non retrouvé » : la note seulement, aucun archivage', () => { const l = de(f1, '74'); eq(l.length, 1);
    eq(l[0].commentaire, '[MISSION ACQUÉREURS 2026] Doublon, contact non retrouvé. Dit avoir une autre fiche chez nous, introuvable.'); eq(l[0].archiver_fiche, ''); eq(l[0].alerte_mail, ''); });
  t('numéro saisi à la main : archivage du doublon, et une note sur le contact gardé absent de l’appli', () => { const l = de(f1, '75'); eq(l.length, 1); eq(l[0].archiver_fiche, 'oui');
    eq(l[0].commentaire, '[MISSION ACQUÉREURS 2026] Doublon du contact n° 99999. Fiche vue dans Modelo.');
    const g = de(f1, '99999'); eq(g.length, 1); eq(g[0].id_fiche, ''); eq(g[0].archiver_fiche, '');
    eq(g[0].commentaire, '[MISSION ACQUÉREURS 2026] Doublon repéré : le contact n° 75 (GRANDJEAN Noël) est la même personne, ses recherches ont été archivées.'); });
  t('doublon annulé avant le report : ni archivage, ni mention, seulement son appel', () => { const l = de(f1, '78'); eq(l.length, 1); eq(l[0].archiver_fiche, ''); eq(/oublon/.test(l[0].commentaire), false);
    eq(de(f1, '76').some(x => /oublon/.test(x.commentaire)), false); });
  const duDoublon = f1.filter(l => ['71', '72', '74', '75', '99999'].includes(l.id_contact));
  t('chaque ligne porte son identifiant de ligne', () => { eq(duDoublon.length, 6); eq(f1.every(l => /^A-\d{6}$/.test(l.id_ligne)), true); });
  t('aucune de ces lignes n’est « sensible » : pas d’accord de l’administration à attendre', () => eq(duDoublon.filter(l => L.raisonsSensibles('ACQ', l).length || L.etatAccord('ACQ', l).attend).length, 0));
  const suiviesAvant = db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE mission = 'ACQ'").get().n;
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const f2 = I.lire(r.texte).lignes;
  t('le report demandé deux fois : les mêmes lignes, sous les mêmes identifiants, aucune en double', () => { eq(f2.length, f1.length);
    eq(f2.map(l => l.id_ligne).sort().join(','), f1.map(l => l.id_ligne).sort().join(',')); eq(new Set(f2.map(l => l.id_ligne)).size, f2.length);
    eq(db.prepare("SELECT COUNT(*) n FROM modelo_lignes WHERE mission = 'ACQ'").get().n, suiviesAvant); });
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/report/retour', { csv: M.enCsv(f2.map(l => ({ ...l, statut: 'reporté' }))) });
  t('le retour est compris, contact absent de l’appli compris', () => { eq(r.statut, 200); eq(r.corps.inconnus.length, 0); eq(r.corps.lignes.reportees, f2.length); eq(r.corps.echecs, 0); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  t('une fois reporté, plus aucune ligne ne repart', () => eq(I.lire(r.texte).lignes.length, 0));
  t('un doublon reporté ne compte toujours pas comme un appel', () => eq(appels(), appelsAvant));

  console.log('\nl’annulation après le report');
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/74/reintegrer', {});
  t('levé, et l’écran sait que Modelo a déjà reçu la note', () => { eq(r.corps.doublon_leve, true); eq(r.corps.doublon_deja_parti, true); });
  file = await dansLaFile();
  t('la fiche revient dans la file ; les autres doublons n’y reviennent pas', () => { eq(file.includes('74'), true); eq(file.includes('72'), false); eq(file.includes('75'), false); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/contacts');
  t('elle n’est plus listée comme doublon ; la trace reste', () => { eq(r.corps.contacts.find(c => c.id_contact === '74').doublon_motif, undefined);
    eq(db.prepare('SELECT COUNT(*) n FROM acq_doublons').get().n, 4); });
  r = await marquer('74', { id_contact_garde: '76', note: 'Retrouvé finalement.' });
  t('une fiche remise dans la file peut être marquée doublon de nouveau', () => eq(r.statut, 201));
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/76/reintegrer', {});
  t('remettre dans la file une fiche qui n’est pas un doublon : inchangé', () => { eq(r.statut, 200); eq(r.corps.doublon_leve, undefined); });

  // ----- Relecture du 09/12/2026 : les cas ci-dessous échouaient avant correction -----
  console.log('\nrelecture : recherche et refus');
  // 81 → 82 : nouveau projet saisi puis doublon. 83 → 84 : opposition puis doublon.
  // 85 : abandonné puis « non retrouvé ». 86 : numéros saisis. 87, 88 : contacts d'essai.
  // 89 : stop téléphone. 99999 : le contact gardé de 75, qui arrive par import après coup.
  I.importer([ENTETE, F('811', '81', 'AUBERT', 'Léa', '0600000081'), F('821', '82', 'BRUNEL', 'Léa', '0600000082'),
    F('831', '83', 'CARON', 'Hugo', '0600000083'), F('841', '84', 'DENIS', 'Hugo', '0600000084'),
    F('851', '85', 'EMERY', 'Jade', '0600000085'), F('852', '85', 'EMERY', 'Jade', '0600000085'),
    F('861', '86', 'FABRE', 'Lou', '0600000086'), F('871', '87', 'ZZTEST UN', 'Essai', '0600000087'), F('881', '88', 'zztest deux', 'Essai', '0600000088'),
    F('891', '89', 'GIRAUD', 'Max', '0600000089', { stop_tel: 'OUI' }), F('999991', '99999', 'GRANDJEAN', 'Noel', '0600000099')].join('\n'), { madameFichier: 'Lila Essai', simulation: false });
  r = await cherche('71', '..');
  t('8. ponctuation seule : aucun résultat', () => eq(r.resultats.length, 0));
  r = await cherche('71', '+-');
  t('8. … « +- » non plus', () => eq(r.resultats.length, 0));
  r = await cherche('71', 'zztest');
  t('9. les contacts d’essai ne sont pas proposés sur une vraie fiche', () => eq(r.resultats.length, 0));
  r = await cherche('87', 'zztest');
  t('9. … ils le sont entre eux', () => eq(ids(r.resultats), '88'));
  r = await marquer('73', { id_contact_garde: '87' });
  t('9. vraie fiche, doublon d’un contact d’essai : refusé', () => { eq(r.statut, 400); vrai(/essai/.test(r.corps.error)); });
  r = await marquer('87', { id_contact_garde: '71' });
  t('9. contact d’essai, doublon d’un vrai contact : refusé, message clair', () => { eq(r.statut, 400); vrai(/essai/.test(r.corps.error)); });
  r = await marquer('87', { numero: '55555' });
  t('9. contact d’essai, numéro saisi : refusé', () => { eq(r.statut, 400); vrai(/essai/.test(r.corps.error)); });
  r = await marquer('87', { id_contact_garde: '88' });
  t('9. deux contacts d’essai entre eux : accepté', () => eq(r.statut, 201));
  r = await marquer('86', { numero: '086' });
  t('5. son propre numéro avec un zéro devant : refusé', () => { eq(r.statut, 400); vrai(/elle-même/.test(r.corps.error)); });
  r = await marquer('86', { numero: '1234567890123' });
  t('5. plus de 12 chiffres : refusé', () => eq(r.statut, 400));
  r = await marquer('86', { numero: '000' });
  t('5. que des zéros : refusé', () => eq(r.statut, 400));
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/86/tentative', { issue: 'PAS_DE_REPONSE', cle: 't86' });
  eq(r.statut, 201, 'tentative 86');
  r = await marquer('86', { numero: '0099998', note: 'Vu dans Modelo.' });
  t('5. les zéros de tête sont retirés du numéro gardé', () => { eq(r.statut, 201); eq(r.corps.numero_saisi, '99998'); });
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/86/tentative', { issue: 'PAS_DE_REPONSE', cle: 't86' });
  t('15. une tentative déjà enregistrée, renvoyée après le doublon : reconnue, pas refusée', () => { eq(r.statut, 200); eq(r.corps.deja, true); });

  console.log('\nrelecture : ce que la fiche valait avant le doublon');
  const projet = { etat_projet: 'ACTIF', type_bien: 'Maison', budget_max: 250000, secteurs: ['Meylan'] };
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/81/cloture', { joint: true, statut_final: 'REQUALIFIE', cle: 'c81',
    fiches: { 811: { decision: 'GARDER', projet } }, nouvelles: [{ projet: { ...projet, type_bien: 'Appartement' } }] });
  eq(r.statut, 201, 'clôture 81'); eq(r.corps.nouveaux_projets.length, 1, 'nouveau projet 81');
  eq((await marquer('81', { id_contact_garde: '82' })).statut, 201, 'doublon 81');
  r = await marquer('82', { id_contact_garde: '84' });
  t('10. le contact gardé d’un doublon ne peut pas être marqué doublon à son tour', () => { eq(r.statut, 409); vrai(/remett/.test(r.corps.error) && /81/.test(r.corps.error)); });
  t('1. le projet à créer d’un doublon retrouvé n’attend plus sa création', () => eq(M.creationsEnAttente().filter(x => x.id_contact === '81').length, 0));
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/83/cloture', { statut_final: 'NE_PLUS_CONTACTER', cle: 'c83' });
  eq(r.statut, 201, 'opposition 83');
  db.prepare("UPDATE acq_contacts SET statut_le = '2026-11-02 09:30:00' WHERE id_contact = '83'").run();
  db.prepare("INSERT INTO courtage_fiches (nom, prenom, telephone, statut) VALUES ('CARON', 'Hugo', '06 00 00 00 83', 'en_relance')").run();
  eq((await marquer('83', { id_contact_garde: '84' })).statut, 201, 'doublon 83');
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/transmettre');
  t('2. l’opposition reste signalée pour les autres missions après le doublon', () => eq(r.corps.oppositions.map(x => x.id_contact).join(','), '83'));
  r = await req('l@t.fr', 'POST', '/acquereurs/contacts/85/cloture', { joint: true, statut_final: 'ABANDONNE', cle: 'c85',
    fiches: { 851: { decision: 'GARDER', projet }, 852: { decision: 'GARDER', projet } } });
  eq(r.statut, 201, 'clôture 85');
  eq((await marquer('85', { non_retrouve: true, note: 'Autre fiche évoquée.' })).statut, 201, 'doublon 85');
  eq((await marquer('89', { non_retrouve: true, note: 'Essai de levée.' })).statut, 201, 'doublon 89');
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/89/reintegrer', {});
  t('14a. doublon sur une fiche en stop téléphone : le doublon se lève, l’exclusion reste', () => { eq(r.corps.doublon_leve, true);
    const c = db.prepare("SELECT exclu, exclu_leve, statut FROM acq_contacts WHERE id_contact = '89'").get(); eq(c.exclu, 'STOP_TEL'); eq(c.exclu_leve, 0); eq(c.statut, null); });
  t('14b. … et la réponse dit qu’elle n’est pas revenue dans la file, et pourquoi', () => { eq(r.corps.dans_la_file, false); vrai(/stop/i.test(r.corps.reste)); });

  console.log('\nrelecture : le report');
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const fa = I.lire(r.texte).lignes;
  t('2. opposition puis doublon : le stop téléphone part quand même', () => { const l = de(fa, '83'); eq(l[0].stop_tel, 'OUI'); eq(l[0].archiver_fiche, 'oui'); });
  t('3. abandonné puis « non retrouvé » : les recherches restent archivées, alerte coupée', () => { const l = de(fa, '85'); eq(l.length, 2);
    eq(l.every(x => x.archiver_fiche === 'oui'), true); eq(l.every(x => x.alerte_mail === 'non'), true); eq(l.some(x => x.nego_contact_cible || x.nego_fiche_cible), false);
    vrai(/Doublon, contact non retrouvé\. Autre fiche évoquée\./.test(l[0].commentaire)); });
  t('1. nouveau projet puis doublon : aucune création demandée', () => eq(de(fa, '81').filter(x => x.creer_fiche).length, 0));
  t('6. le contact gardé arrivé par import après le report de sa note : la note ne repart pas', () => eq(de(fa, '99999').length, 0));
  t('le numéro saisi sans ses zéros a sa ligne', () => eq(de(fa, '99998').length, 1));
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/report/retour', { csv: M.enCsv(fa.map(l => l.id_contact === '99998'
    ? { ...l, statut: 'échec', motif_echec: 'contact introuvable dans Modelo' } : { ...l, statut: 'reporté' })) });
  t('13. l’échec d’une ligne d’un contact absent de l’appli est dans le résumé du retour', () => { eq(r.statut, 200); eq(r.corps.lignes.en_echec, 1); eq(r.corps.echecs, 1);
    eq(r.corps.motifs.map(m => `${m.id_contact}:${m.motif}`).join(','), '99998:contact introuvable dans Modelo'); });
  r = await req('adm@t.fr', 'GET', '/acquereurs/admin/report?format=csv');
  const fb = I.lire(r.texte).lignes;
  t('1. au fichier suivant non plus, la création ne repart pas', () => { eq(fb.filter(x => x.creer_fiche).length, 0); eq(de(fb, '81').length, 0);
    eq(M.aReporter().some(c => c.id_contact === '81'), false); });
  t('seule la ligne en échec repart', () => eq(fb.map(l => l.id_contact).join(','), '99998'));

  console.log('\nrelecture : l’annulation rend l’état d’avant');
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/83/reintegrer', {});
  t('14b. doublon levé sur une fiche qui s’était opposée : elle ne revient pas dans la file, et c’est dit', () => { eq(r.corps.doublon_leve, true); eq(r.corps.dans_la_file, false); vrai(/plus être contacté/.test(r.corps.reste)); });
  t('14c. le statut d’avant revient avec sa date d’origine', () => { const c = db.prepare("SELECT statut, statut_le FROM acq_contacts WHERE id_contact = '83'").get();
    eq(c.statut, 'NE_PLUS_CONTACTER'); eq(c.statut_le, '2026-11-02 09:30:00'); });
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/81/reintegrer', {});
  t('14b. doublon levé sur une fiche requalifiée : elle reste « requalifié », pas « remise dans la file »', () => { eq(r.corps.dans_la_file, false); vrai(/requalifi/.test(r.corps.reste)); });
  r = await req('adm@t.fr', 'POST', '/acquereurs/admin/contacts/86/reintegrer', {});
  t('14b. doublon levé sur une fiche encore à appeler : elle revient vraiment dans la file', () => { eq(r.corps.dans_la_file, true); eq(r.corps.reste, null); });
  // (86 a eu une tentative sans réponse : dans la file, mais en attente de son délai de relance.)
  const f86 = (await req('l@t.fr', 'GET', '/acquereurs/file')).corps;
  t('… vérifié : 86 est de nouveau comptée dans la file (en attente de relance), 83 et 81 non', () => { eq(db.prepare("SELECT statut FROM acq_contacts WHERE id_contact = '86'").get().statut, null);
    vrai(f86.groupes.en_attente >= 1); eq(f86.file.some(x => ['83', '81'].includes(x.id_contact)), false); });

  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
