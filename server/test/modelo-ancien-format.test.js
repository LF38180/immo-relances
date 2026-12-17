// Non-régression de l'ANCIEN format des retours Modelo (sans `id_ligne`) : le
// même scénario est joué sur le code du dépôt et sur le code d'avant le suivi
// ligne par ligne (extrait par `git archive` dans un dossier temporaire hors
// dépôt), et tout est comparé : les fichiers de report (à la colonne `id_ligne`
// près), chaque réponse du serveur, l'état du report, l'accueil (administrateur
// et appelante), et l'état des tables hors `modelo_lignes`.
// Scénario : fixtures/scenario-ancien-format.js.
//
// Le code d'avant : le parent du commit qui a ajouté modeloLignes.js ; tant que
// ce fichier n'est pas commité, c'est HEAD. Sans référence (copie sans Git,
// préparation impossible), l'essai ÉCHOUE : il ne prouverait rien. Pour le
// sauter en connaissance de cause : ESSAI_SANS_REFERENCE=1.
//
// ÉCARTS ATTENDUS avec le code d'avant, pour un retour à l'ancien format :
// 1. Recherche créée, numéro rendu, zones non (ou mal) enregistrées : avant, le
//    numéro était perdu et la création redemandée au fichier suivant (risque
//    de recherche en double dans Modelo). Maintenant le numéro est rangé, et
//    la recherche repart sous son numéro avec ses zones. Vérifié à part, en
//    bas de ce fichier, sur un scénario séparé : il ne masque rien d'autre.
// 2. Au téléchargement du fichier, le serveur ne rend la main qu'une fois la
//    seconde du fichier passée (aucun appel ne peut plus tomber entre deux
//    fichiers). Rien ne change dans les réponses : cet écart ne se voit pas
//    ici, il est essayé dans modelo-lignes.test.js.
// 3. Le suivi des acquéreurs (17/12/2026) rend deux chiffres de plus,
//    `marine_accords` et `marine_envoyes`. Eux seuls sont retirés avant de
//    comparer ; ils sont essayés dans acq-courtage.test.js.
// Tout le reste doit être identique, vues de la conseillère et du manager comprises.
const path = require('path'), fs = require('fs'), os = require('os');
const { execFileSync } = require('child_process');
const SERVEUR = path.join(__dirname, '..'), DEPOT = path.join(SERVEUR, '..');
const SCENARIO = path.join(__dirname, 'fixtures', 'scenario-ancien-format.js');
let ok = 0, ko = 0;
const t = (n, f) => { try { f(); console.log('  ok  ', n); ok++; }
  catch (e) { console.log('  KO  ', n, '→', e.message); ko++; } };
const git = (...a) => execFileSync('git', ['-C', DEPOT, ...a], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

let racineAvant, AVANT;
try {
  const ajout = git('log', '--diff-filter=A', '--format=%H', '--', 'server/src/utils/modeloLignes.js').split('\n').filter(Boolean).pop();
  AVANT = git('rev-parse', '--short', ajout ? `${ajout}^` : 'HEAD');
  if (git('ls-tree', '-r', '--name-only', AVANT, 'server/src/utils/').split('\n').includes('server/src/utils/modeloLignes.js'))
    throw new Error(`le commit ${AVANT} contient déjà modeloLignes.js`);
  racineAvant = fs.mkdtempSync(path.join(os.tmpdir(), 'serveur-avant-'));
  const archive = path.join(racineAvant, 'src.tar');
  git('archive', '-o', archive, AVANT, 'server/src');
  execFileSync('tar', ['-xf', archive, '-C', racineAvant]);
  fs.symlinkSync(path.join(SERVEUR, 'node_modules'), path.join(racineAvant, 'server', 'node_modules'));
  // Certaines dépendances sont installées à la racine du dépôt.
  if (fs.existsSync(path.join(DEPOT, 'node_modules'))) fs.symlinkSync(path.join(DEPOT, 'node_modules'), path.join(racineAvant, 'node_modules'));
} catch (e) {
  const pourquoi = String(e.message || e).split('\n')[0];
  if (process.env.ESSAI_SANS_REFERENCE === '1') { console.log(`  SAUTÉ (ESSAI_SANS_REFERENCE=1) : pas de code d’avant à comparer (${pourquoi}). Rien n’a été comparé.`); process.exit(0); }
  console.log(`  KO   pas de code d’avant à comparer : ${pourquoi}\n       Cet essai a besoin de l’historique Git du dépôt. Pour le sauter exprès : ESSAI_SANS_REFERENCE=1.`);
  process.exit(1);
}
const jouer = (racine, ...mode) => { const s = execFileSync('node', [SCENARIO, racine, ...mode], { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, cwd: DEPOT });
  return JSON.parse(s.trim().split('\n').pop()); };
const avant = jouer(path.join(racineAvant, 'server')), apres = jouer(SERVEUR);
const zonesAvant = jouer(path.join(racineAvant, 'server'), 'zones'), zonesApres = jouer(SERVEUR, 'zones');
fs.rmSync(racineAvant, { recursive: true, force: true });

console.log(`\nancien format : le dépôt comparé au code d’avant (${AVANT})`);
t('le scénario a bien tourné sur le code d’avant (pas de table modelo_lignes là-bas)', () => { if (avant.etapes.length < 30) throw new Error(`${avant.etapes.length} étapes seulement`); });
t('autant d’étapes des deux côtés', () => { if (avant.etapes.length !== apres.etapes.length) throw new Error(`${avant.etapes.length} avant, ${apres.etapes.length} après`); });
// L'état du report et l'accueil ont des rubriques de plus dans le nouveau code
// (lignes suivies, décisions à prendre) : tout ce qui existait avant est comparé.
const commun = (ancien, nouveau) => (/^(état du report|accueil)/.test(ancien[0]) && nouveau && typeof nouveau === 'object'
  ? Object.fromEntries(Object.keys(ancien[1]).map(k => [k, nouveau[k]]))
  : / \/acquereurs\/suivi /.test(ancien[0]) && nouveau?.corps ? { ...nouveau, corps: sansAjouts(nouveau.corps) } : nouveau);
const sansAjouts = ({ marine_accords, marine_envoyes, ...reste }) => reste;
avant.etapes.forEach(([nom, valeur], i) => t(nom, () => {
  const a = JSON.stringify(valeur), b = JSON.stringify(commun([nom, valeur], (apres.etapes[i] || [])[1]));
  if ((apres.etapes[i] || [])[0] !== nom) throw new Error(`étape différente : ${(apres.etapes[i] || [])[0]}`);
  if (a !== b) throw new Error(`\n      avant : ${a.slice(0, 600)}\n      après : ${b.slice(0, 600)}`);
}));
for (const groupe of ['tables', 'tables_operation']) for (const table of Object.keys(avant[groupe])) t(`table ${table} : même contenu`, () => {
  const a = JSON.stringify(avant[groupe][table]), b = JSON.stringify(apres[groupe][table]);
  if (a !== b) throw new Error(`\n      avant : ${a.slice(0, 900)}\n      après : ${b.slice(0, 900)}`);
});

console.log('\nécart attendu n° 1 : recherche créée, numéro rendu, zones non enregistrées');
const egal = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} : attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };
t('avant : le numéro était perdu, et la création redemandée', () => { egal(zonesAvant.creations, [], 'créations'); egal(zonesAvant.numero_sur_le_projet, null, 'numéro');
  egal(zonesAvant.fichier_suivant.some(l => l.ref_creation === 'N-70-1' && l.creer_fiche === 'oui'), true, 'création redemandée'); });
t('maintenant : le numéro est rangé, la création n’est plus demandée', () => { egal(zonesApres.creations.map(c => c.numero), ['17070'], 'créations'); egal(zonesApres.numero_sur_le_projet, '17070', 'numéro');
  egal(zonesApres.fichier_suivant.some(l => l.ref_creation || l.creer_fiche), false, 'création redemandée'); });
t('la recherche repart sous son numéro, avec ses zones ; le contact reste en échec comme avant, avec un motif qui le dit', () => {
  egal(zonesApres.fichier_suivant.some(l => l.id_fiche === '17070' && l.zones), true, 'ligne 17070'); egal(zonesApres.echecs, zonesAvant.echecs, 'échecs');
  egal(/^recherche créée sous le n° 17070, mais les zones ne sont pas enregistrées/.test(zonesApres.motif), true, 'motif ' + zonesApres.motif); egal(/^zones : /.test(zonesAvant.motif), true, 'motif d’avant'); });

console.log(`\n${ok} OK, ${ko} KO`);
process.exit(ko ? 1 : 0);
