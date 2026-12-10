// L'accord de l'administrateur sur les lignes sensibles (lot 3, 09/12/2026) :
// changement de consultant, création de recherche, « à proposer à Loïck ».
// La porte à clé en tient compte ; le suivi compte les lignes. Noms inventés.
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelo-accord-'));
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
  await clore('61'); await clore('62');
  db.prepare("INSERT INTO acq_appels (id_contact, madame_fichier, canal, issue) VALUES ('63', 'Lila Essai', 'APPEL', 'REPONDEUR')").run();
  let r = await appel(jeton('l@t.fr'), 'POST', '/api/acquereurs/contacts/64/cloture', { joint: true, statut_final: 'REQUALIFIE', cle: 'a64',
    fiches: { 641: { decision: 'GARDER', projet } }, nouvelles: [{ cle: 'NOUVEAU-1', projet: { etat_projet: 'ACTIF', type_bien: 'Appartement', budget_max: 250000, surface_min: 60, secteurs: ['Crolles'] } }] });
  if (r.statut !== 201) throw new Error('clôture 64 : ' + JSON.stringify(r.corps));
  fiche('P-1', 'SIERRA'); opAppel('P-1', 'REPONDEUR'); fiche('P-2', 'TANGO'); opAppel('P-2', 'FAUX_NUMERO');
  const adm = (methode, url, corps) => appel(jeton('adm@t.fr'), methode, '/api' + url, corps);
  const accord = (id, valeur, qui = 'adm@t.fr') => appel(jeton(qui), 'POST', `/api/acquereurs/admin/report/lignes/${id}/accord`, { accord: valeur });

  console.log('\nMission Acquéreurs');
  r = await adm('GET', '/acquereurs/admin/report/accords');
  t('avant toute sortie : rien à valider, compteurs à zéro', () => { eq(r.statut, 200); eq(r.corps.a_valider.length, 0); eq(r.corps.suivi.envoyees, 0); });
  r = await pont('GET', '/acquereurs/a-reporter');
  const s1 = r.corps, f1 = I.lire(s1.csv).lignes, de = (idc) => f1.filter(l => l.id_contact === idc);
  const creation = f1.find(l => l.creer_fiche), note63 = de('63')[0], l61 = de('61')[0], l62 = de('62')[0];
  t('premier fichier : requalifiés et création attendent Loïck, le répondeur non', () => { vrai(creation, 'ligne de création'); vrai(s1.attendent_loick.includes(l61.id_ligne)); vrai(s1.attendent_loick.includes(l62.id_ligne));
    vrai(s1.attendent_loick.includes(creation.id_ligne)); vrai(!s1.attendent_loick.includes(note63.id_ligne)); eq(s1.sans_partie_sensible.length, 0);
    eq(s1.colonnes_sensibles.join(','), 'nego_contact_cible,nego_fiche_cible,a_proposer_a_loick'); });
  r = await adm('GET', '/acquereurs/admin/report/accords');
  const vue = r.corps;
  t('l’écran liste les lignes à valider, avec la raison en clair', () => { eq(vue.a_valider.length, s1.attendent_loick.length); eq(vue.accordees.length, 0);
    const v = vue.a_valider.find(x => x.id_ligne === l61.id_ligne); eq(v.nom, 'ALPHA'); vrai(v.raisons.some(x => /passe à Lila Essai/.test(x)), v.raisons.join(' | '));
    const c = vue.a_valider.find(x => x.id_ligne === creation.id_ligne); eq(c.creation, true); vrai(c.raisons.some(x => /création/.test(x))); });
  t('le suivi compte les lignes sorties', () => { eq(vue.suivi.envoyees, f1.length); eq(vue.suivi.attendent_accord, s1.attendent_loick.length); eq(vue.suivi.reportees, 0); eq(vue.fichiers.length, 1); });
  r = await appel(jeton('l@t.fr'), 'GET', '/api/acquereurs/admin/report/accords');
  t('l’appelante ne voit pas cet écran', () => eq(r.statut, 403));
  r = await accord(l61.id_ligne, 'OUI', 'l@t.fr');
  t('ni ne donne d’accord', () => { eq(r.statut, 403); eq(db.prepare('SELECT accord FROM modelo_lignes WHERE id_ligne = ?').get(l61.id_ligne).accord, null); });
  r = await appel(`Pont ${CLE}`, 'POST', `/api/acquereurs/admin/report/lignes/${l61.id_ligne}/accord`, { accord: 'OUI' });
  t('la clé de la porte ne donne pas d’accord non plus', () => eq(r.statut, 401));
  r = await accord(note63.id_ligne, 'OUI');
  t('une ligne sans rien de sensible ne demande pas d’accord', () => eq(r.statut, 400));
  r = await accord(l61.id_ligne, 'peut-être');
  t('accord inconnu : refusé', () => eq(r.statut, 400));
  r = await accord(creation.id_ligne, 'SANS');
  t('une création ne s’applique pas « sans »', () => eq(r.statut, 400));
  r = await accord('A-999999', 'OUI');
  t('ligne inconnue : 404', () => eq(r.statut, 404));
  r = await accord(l61.id_ligne, 'OUI');
  t('oui sur le requalifié 61', () => { eq(r.statut, 200); eq(r.corps.accord, 'OUI'); });
  r = await accord(l62.id_ligne, 'SANS');
  t('« sans le changement » sur le 62', () => { eq(r.statut, 200); eq(r.corps.accord, 'SANS'); });
  r = await accord(creation.id_ligne, 'OUI');
  t('oui sur la création', () => eq(r.statut, 200));
  r = await pont('GET', '/acquereurs/a-reporter?apercu=1');
  const resteAcq = s1.attendent_loick.length - 3;
  t('aperçu : il n’attend plus que les lignes non tranchées', () => eq(r.corps.attendent_loick, resteAcq));
  r = await pont('GET', '/acquereurs/a-reporter');
  const s2 = r.corps, f2 = I.lire(s2.csv).lignes;
  t('fichier suivant : mêmes identifiants ; 61 et la création libres, 62 « sans partie sensible »', () => {
    eq(f2.map(l => l.id_ligne).sort().join(','), f1.map(l => l.id_ligne).sort().join(','));
    vrai(!s2.attendent_loick.includes(l61.id_ligne)); vrai(!s2.attendent_loick.includes(creation.id_ligne)); vrai(!s2.attendent_loick.includes(l62.id_ligne));
    eq(s2.sans_partie_sensible.join(','), l62.id_ligne); eq(s2.attendent_loick.length, resteAcq); });
  t('« sans » : le changement de consultant est retiré du fichier lui-même, le reste de la ligne y est', () => { const x = f2.find(l => l.id_ligne === l62.id_ligne);
    eq(x.nego_contact_cible, ''); eq(x.nego_fiche_cible, ''); eq(x.commentaire, l62.commentaire); vrai(l62.nego_contact_cible || l62.nego_fiche_cible, 'il y en avait un');
    eq(f2.find(l => l.id_ligne === l61.id_ligne).nego_contact_cible, l61.nego_contact_cible); });
  const pasAccordee = f2.find(l => s2.attendent_loick.includes(l.id_ligne));
  if (pasAccordee) { r = await pont('POST', '/acquereurs/retour', { csv: enCsv([{ ...pasAccordee, statut: 'reporté' }], I.lire(s2.csv).colonnes) });
    t('un retour qui marque « reportée » une ligne sans accord est refusé en entier', () => { eq(r.statut, 409); eq(r.corps.attendent_loick.join(','), pasAccordee.id_ligne);
      eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(pasAccordee.id_ligne).statut, 'EN_ATTENTE'); }); }
  else t('(pas de ligne sans accord dans ce scénario : refus essayé côté opération)', () => {});
  r = await adm('GET', '/acquereurs/admin/report/accords');
  t('l’écran montre ce qui est accordé, par qui', () => { eq(r.corps.accordees.length, 3); eq(r.corps.accordees.every(x => x.accord_par === 'Ada Admin'), true); eq(r.corps.a_valider.length, resteAcq); });
  r = await accord(l62.id_ligne, 'OUI');
  t('on peut changer d’avis tant que la ligne n’est pas passée', () => eq(r.corps.accord, 'OUI'));
  const cols = I.lire(s2.csv).colonnes;
  r = await pont('POST', '/acquereurs/retour', { csv: enCsv([{ ...f2.find(l => l.id_ligne === l61.id_ligne), statut: 'reporté' }], cols) });
  t('retour de la ligne accordée : reportée', () => { eq(r.statut, 200, JSON.stringify(r.corps)); eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(l61.id_ligne).statut, 'REPORTE'); });
  r = await accord(l61.id_ligne, 'SANS');
  t('une ligne passée n’attend plus d’accord', () => eq(r.statut, 400));
  r = await adm('GET', '/acquereurs/admin/report/accords');
  t('suivi : une reportée, une de moins en route', () => { eq(r.corps.suivi.reportees, 1); eq(r.corps.suivi.envoyees, f1.length - 1); eq(r.corps.retours.length, 1); });
  r = await adm('GET', '/acquereurs/admin/report?format=csv');
  t('le téléchargement à la main ne dépend pas des accords : toutes les lignes restantes y sont', () => eq(I.lire(r.texte).lignes.length, f1.length - 1));

  // Un appel de plus change le contenu de la création : son accord tombe.
  r = await appel(jeton('l@t.fr'), 'POST', '/api/acquereurs/contacts/64/cloture', { joint: true, statut_final: 'REQUALIFIE', cle: 'b64',
    fiches: { 641: { decision: 'GARDER', projet }, [creation.ref_creation]: { decision: 'GARDER', projet: { etat_projet: 'ACTIF', type_bien: 'Appartement', budget_max: 290000, surface_min: 60, secteurs: ['Crolles'] } } } });
  t('nouvel appel sur le projet à créer', () => eq(r.statut, 201, JSON.stringify(r.corps)));
  r = await pont('GET', '/acquereurs/a-reporter');
  t('la création a changé : même identifiant, mais elle attend de nouveau l’accord', () => { const c2 = I.lire(r.corps.csv).lignes.find(l => l.creer_fiche);
    eq(c2.id_ligne, creation.id_ligne); vrai(JSON.stringify(c2) !== JSON.stringify(f2.find(l => l.creer_fiche)), 'contenu changé'); vrai(r.corps.attendent_loick.includes(creation.id_ligne));
    eq(db.prepare('SELECT accord FROM modelo_lignes WHERE id_ligne = ?').get(creation.id_ligne).accord, null); });
  r = await adm('GET', '/acquereurs/admin/report/accords');
  t('l’écran ne liste que les lignes qui sortiront encore (pas les anciennes versions remplacées)', () => {
    const lignes64 = r.corps.a_valider.concat(r.corps.accordees).filter(x => x.id_contact === '64' && !x.creation); vrai(lignes64.length <= 1, `${lignes64.length} lignes ordinaires pour 64`); });

  console.log('\nopération anciens clients');
  r = await pont('GET', '/operation/a-reporter');
  const o1 = I.lire(r.corps.csv).lignes, p2 = o1.find(l => l.id_modelo === 'P-2'), p1 = o1.find(l => l.id_modelo === 'P-1');
  t('la note avec « à proposer » attend Loïck', () => { eq(r.corps.attendent_loick.join(','), p2.id_ligne); eq(r.corps.colonnes_sensibles.join(','), 'a_proposer_a_loick'); });
  r = await adm('GET', '/operation/modelo/accords');
  t('l’écran la liste, avec la proposition', () => { eq(r.corps.a_valider.length, 1); eq(r.corps.a_valider[0].nom, 'TANGO'); vrai(/à vous proposer/.test(r.corps.a_valider[0].raisons[0])); eq(r.corps.suivi.envoyees, 2); eq(r.corps.suivi.attendent_accord, 1); });
  r = await pont('POST', '/operation/retour', { csv: enCsv([{ id_modelo: 'P-2', statut: 'reporté', jusqu_a: p2.jusqu_a, id_ligne: p2.id_ligne }], ['id_modelo', 'statut', 'jusqu_a', 'id_ligne']) });
  t('opération : « reportée » sans accord, refusé', () => { eq(r.statut, 409); eq(db.prepare('SELECT statut FROM modelo_lignes WHERE id_ligne = ?').get(p2.id_ligne).statut, 'EN_ATTENTE'); });
  r = await adm('POST', `/operation/modelo/lignes/${p1.id_ligne}/accord`, { accord: 'OUI' });
  t('une note ordinaire ne demande pas d’accord', () => eq(r.statut, 400));
  r = await adm('POST', `/acquereurs/admin/report/lignes/${p2.id_ligne}/accord`, { accord: 'OUI' });
  t('une ligne de l’opération ne se valide pas par l’écran des Acquéreurs', () => eq(r.statut, 404));
  r = await adm('POST', `/operation/modelo/lignes/${p2.id_ligne}/accord`, { accord: 'SANS' });
  t('« sans la proposition »', () => eq(r.statut, 200));
  r = await pont('GET', '/operation/a-reporter');
  t('fichier suivant : plus rien n’attend, la note est « sans partie sensible », proposition retirée du fichier', () => { eq(r.corps.attendent_loick.length, 0); eq(r.corps.sans_partie_sensible.join(','), p2.id_ligne);
    const x = I.lire(r.corps.csv).lignes.find(l => l.id_ligne === p2.id_ligne); eq(x.a_proposer_a_loick, ''); vrai(p2.a_proposer_a_loick, 'il y en avait une'); eq(x.commentaire, p2.commentaire); });

  console.log('\njournal');
  const j = db.prepare("SELECT auteur, details FROM op_journal WHERE action = 'MODELO_LIGNE_ACCORD'").all();
  t('chaque accord est au journal, au nom de l’administrateur, sans nom de client', () => { vrai(j.length >= 5, String(j.length)); eq(j.every(x => x.auteur === 'Ada Admin'), true);
    for (const nom of ['ALPHA', 'BRAVO', 'DELTA', 'TANGO']) vrai(!j.map(x => x.details).join(' ').includes(nom), nom); });

  console.log(`\n${ok} OK, ${ko} KO`);
  process.exit(ko ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
