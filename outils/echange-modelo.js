#!/usr/bin/env node
// L'échange des reports Modelo entre ImmoRelances et le Mac de Loïck, par les
// deux portes à clé (lot 4 du chantier des reports automatiques, 09/12/2026).
// Ce programme ne lit ni n'écrit dans Modelo : il va chercher le fichier « à
// reporter », le pose dans le dossier d'échange, et renvoie le fichier de
// retour une fois la saisie faite. Sans Claude, sans compte, sans écran.
//
//   node outils/echange-modelo.js apercu
//   node outils/echange-modelo.js recuperer <acquereurs|operation> [--encore]
//   node outils/echange-modelo.js deposer   <acquereurs|operation> <fichier-de-retour.csv>
//   (option pour les essais : --url http://localhost:PORT)
//
// - apercu : combien de lignes sortiraient, par mission. N'écrit rien nulle part.
// - recuperer : rien à reporter = rien n'est fait. Sinon le fichier est posé dans
//   ~/LeQuai-echanges/a-reporter/, avec à côté un fichier « consignes » : les
//   identifiants des lignes qui attendent l'accord de Loïck (à ne pas saisir, à
//   ne pas rendre) et de celles à saisir sans leur partie sensible. Refusé tant
//   qu'un fichier de la même mission attend son retour, sauf --encore.
// - deposer : envoie le retour. Pris : le fichier de retour et le fichier « à
//   reporter » de la mission sont effacés du dossier d'échange. Refusé : rien
//   n'est effacé.
//
// LA CLÉ : en production elle vient du trousseau du Mac (élément
// « immorelances-pont-modelo »), jamais d'un argument, jamais affichée, jamais
// écrite dans un fichier. Vers un serveur d'essai de ce poste (localhost), seule
// la clé d'essai de la variable PONT_MODELO_CLE_ESSAI sert : la clé du trousseau
// ne part jamais vers une adresse locale, ni la clé d'essai vers la production.
// Toute autre adresse est refusée avant toute lecture de clé ; aucune
// redirection n'est suivie.
// LES FICHIERS contiennent des clients : ils restent dans le dossier d'échange
// (hors de tout dépôt Git, lisible par le seul utilisateur du Mac). Ce que le
// programme affiche ne contient que des nombres, des chemins et des
// identifiants de ligne : aucun nom.
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const PROD = 'https://immo-relances-production.up.railway.app', TROUSSEAU = 'immorelances-pont-modelo';
const MISSIONS = ['acquereurs', 'operation'];
const USAGE = 'Usage : node outils/echange-modelo.js apercu | recuperer <acquereurs|operation> [--encore] | deposer <acquereurs|operation> <fichier-de-retour.csv>';
// Écriture directe, puis sortie : rien n'est perdu si la sortie est redirigée vers un fichier ou un autre programme.
const finir = (code, texte) => { try { fs.writeSync(code ? 2 : 1, texte + '\n'); } catch { /* sortie fermée */ } process.exit(code); };
const n = (v) => Number.isFinite(Number(v)) ? Number(v) : 0;
const pl = (k) => (k > 1 ? 's' : '');
const estId = (v) => typeof v === 'string' && /^[AO]-\d{6,}$/.test(v);

const args = process.argv.slice(2); let url = PROD, encore = false; const reste = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--url') url = args[++i] || '';
  else if (args[i] === '--encore') encore = true;
  else if (args[i].startsWith('--')) finir(2, USAGE);
  else reste.push(args[i]);
}
const [commande, mission, fichier] = reste;
if (!['apercu', 'recuperer', 'deposer'].includes(commande)) finir(2, USAGE);
if (commande !== 'apercu' && !MISSIONS.includes(mission)) finir(2, USAGE);
if ((commande === 'deposer') !== !!fichier || (commande === 'apercu' && mission)) finir(2, USAGE);

let cible; try { cible = new URL(url); } catch { finir(2, 'Adresse illisible.'); }
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(cible.hostname) && ['http:', 'https:'].includes(cible.protocol);
if (!(local || cible.origin === PROD) || cible.username || cible.password || cible.search || cible.hash || !['', '/'].includes(cible.pathname))
  finir(2, 'Adresse refusée : seules l’adresse de production et une adresse de ce poste (localhost, 127.0.0.1) sont permises. Rien n’a été lu ni envoyé.');

// Le dossier d'échange. Pour les essais sur ce poste seulement, un autre dossier peut être donné.
const DOSSIER = local && process.env.LEQUAI_ECHANGES_ESSAI ? path.resolve(process.env.LEQUAI_ECHANGES_ESSAI) : path.join(os.homedir(), 'LeQuai-echanges');
const A_REPORTER = path.join(DOSSIER, 'a-reporter'), RETOURS = path.join(DOSSIER, 'retours');
// Jamais dans un dépôt Git : on remonte les dossiers à la recherche d'un « .git ».
const dansUnDepot = (d) => { for (let x = d; ; x = path.dirname(x)) { if (fs.existsSync(path.join(x, '.git'))) return true; if (x === path.dirname(x)) return false; } };
function preparerDossier() {
  if (dansUnDepot(DOSSIER)) finir(2, 'Le dossier d’échange est dans un dépôt Git : refusé. Rien n’a été fait.');
  for (const d of [DOSSIER, A_REPORTER, RETOURS]) { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); fs.chmodSync(d, 0o700); }
}
const enAttente = (m) => fs.existsSync(A_REPORTER) ? fs.readdirSync(A_REPORTER).filter(f => f.startsWith(m + '__')) : [];

function lireCle() {
  if (local) return String(process.env.PONT_MODELO_CLE_ESSAI || '').trim();
  try { return execFileSync('/usr/bin/security', ['find-generic-password', '-s', TROUSSEAU, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}
let cle = null;
async function appeler(methode, chemin, corps, { siSilence } = {}) {
  if (cle == null) { cle = lireCle();
    if (!cle) finir(2, local ? 'Adresse de ce poste : il faut la clé d’essai dans la variable PONT_MODELO_CLE_ESSAI (le trousseau ne sert pas ici). Rien n’a été envoyé.'
      : `Aucune clé dans le trousseau (élément « ${TROUSSEAU} »). Rien n’a été envoyé.`); }
  let r; try { r = await fetch(cible.origin + '/api/pont/modelo' + chemin, { method: methode, redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: { Authorization: 'Pont ' + cle, ...(corps ? { 'Content-Type': 'application/json' } : {}) }, body: corps ? JSON.stringify(corps) : undefined }); }
  catch { finir(1, siSilence || 'Le site ne répond pas. Rien n’a été fait, ou la demande n’a pas abouti : relancez « apercu » avant de recommencer.'); }
  if (r.status === 404) finir(1, 'La porte n’existe pas à cette adresse (clé non posée côté serveur, ou mauvaise adresse).');
  if (r.status === 401) finir(1, 'Clé refusée.');
  if (r.status === 429) finir(1, 'Trop d’essais. Réessayez dans un quart d’heure.');
  return { statut: r.status, d: await r.json().catch(() => ({})) };
}

(async () => {
  if (commande === 'apercu') {
    for (const m of MISSIONS) { const { statut, d } = await appeler('GET', `/${m}/a-reporter?apercu=1`);
      if (statut !== 200) finir(1, `${m} : réponse ${statut}.`);
      const attente = enAttente(m).filter(f => f.endsWith('.csv')).length;
      console.log(`${m} : ${n(d.lignes)} ligne${pl(n(d.lignes))} à reporter, dont ${n(d.attendent_loick)} en attente de l’accord de Loïck.` + (attente ? ` (${attente} fichier${pl(attente)} déjà récupéré${pl(attente)}, retour pas encore déposé)` : '')); }
    return finir(0, 'Rien n’a été écrit.');
  }

  if (commande === 'recuperer') {
    preparerDossier();
    const deja = enAttente(mission).filter(f => f.endsWith('.csv'));
    if (deja.length && !encore) finir(1, `Un fichier de cette mission attend déjà son retour dans ${A_REPORTER} (${deja.length}). Déposez d’abord son retour, ou relancez avec --encore. Rien n’a été fait.`);
    const avant = await appeler('GET', `/${mission}/a-reporter?apercu=1`);
    if (avant.statut !== 200) finir(1, `Réponse ${avant.statut}. Rien n’a été fait.`);
    if (!n(avant.d.lignes)) finir(0, 'Rien à reporter : rien n’a été récupéré, rien n’est à lancer.');
    const { statut, d } = await appeler('GET', `/${mission}/a-reporter`);
    if (statut !== 200 || typeof d.csv !== 'string') finir(1, `Réponse ${statut}. Vérifiez avec « apercu » : le fichier est peut-être sorti côté appli sans arriver ici (il ressortira à l’identique, mêmes identifiants).`);
    if (!d.sorti || !n(d.lignes)) finir(0, 'Rien à reporter : rien n’a été récupéré.');
    // Le nom vient du serveur : on n'en garde que des caractères sûrs, et il ne sort jamais du dossier.
    const sur = String(d.nom_fichier || 'report.csv').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'report.csv';
    const base = (x) => path.join(A_REPORTER, x), aCote = (x) => base(x).replace(/\.csv$/i, '') + '.consignes.txt';
    let nom = `${mission}__${sur}`; for (let k = 2; fs.existsSync(base(nom)) || fs.existsSync(aCote(nom)); k++) nom = `${mission}__${k}_${sur}`;
    const chemin = base(nom);
    const attendent = (Array.isArray(d.attendent_loick) ? d.attendent_loick : []).filter(estId), sans = (Array.isArray(d.sans_partie_sensible) ? d.sans_partie_sensible : []).filter(estId);
    const colonnes = (Array.isArray(d.colonnes_sensibles) ? d.colonnes_sensibles : []).filter(c => /^[a-z_]+$/.test(c));
    const consignes = aCote(nom);
    // Le fichier est déjà sorti côté appli : si l'écriture échoue ici, on ne laisse
    // pas un morceau de fichier derrière soi, et on le dit. Les lignes ressortiront
    // au prochain « recuperer », sous les mêmes identifiants.
    try { fs.writeFileSync(chemin, d.csv, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.writeFileSync(consignes, [
      `Fichier : ${nom}`, `Mission : ${mission}`, `Lignes : ${n(d.lignes)}`, '',
      'NE PAS SAISIR ET NE PAS RENDRE dans le retour (attendent l’accord de Loïck) :', ...(attendent.length ? attendent : ['(aucune)']), '',
      `SAISIR SANS LA PARTIE SENSIBLE (colonnes déjà vides dans le fichier : ${colonnes.join(', ') || '—'}), puis rendre « reporté » :`, ...(sans.length ? sans : ['(aucune)']), '',
      'Toutes les autres lignes : saisir, puis rendre « reporté » ou « échec » avec son motif.',
      'Recopier la colonne id_ligne telle quelle. Écrire le retour dans : ' + RETOURS, ''].join('\n'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch { for (const f of [chemin, consignes]) { try { fs.unlinkSync(f); } catch { /* pas écrit */ } }
      finir(1, 'Le fichier n’a pas pu être écrit dans le dossier d’échange (place, droits). Il est sorti côté appli mais n’est pas ici : relancez « recuperer » une fois le problème réglé, les lignes ressortiront sous les mêmes identifiants.'); }
    return finir(0, [`Fichier récupéré : ${chemin}`, `Consignes : ${consignes}`,
      `${n(d.lignes)} ligne${pl(n(d.lignes))}, dont ${attendent.length} en attente de l’accord de Loïck et ${sans.length} à saisir sans la partie sensible.`,
      `Retour attendu dans : ${RETOURS}`].join('\n'));
  }

  // deposer
  let contenu; try { contenu = fs.readFileSync(fichier); } catch { finir(2, 'Fichier de retour introuvable ou illisible.'); }
  if (!contenu.length) finir(2, 'Le fichier de retour est vide.');
  if (contenu.length > 20 * 1024 * 1024) finir(2, 'Fichier trop lourd (20 Mo au plus).');
  const { statut, d } = await appeler('POST', `/${mission}/retour`, { csv: contenu.toString('utf8') },
    { siSilence: 'Pas de réponse du site : on ne sait pas si le retour a été pris. Rien n’a été effacé. Relancez la même commande : s’il a été pris, elle le dira et videra le dossier.' });
  // Le dossier d'échange est vidé pour cette mission : le retour, puis les fichiers « à reporter » et leurs
  // consignes (tous ceux de la mission : une ligne pas encore rendue ressort au prochain « recuperer »).
  const effaces = []; const effacer = (f) => { try { fs.unlinkSync(f); effaces.push(f); } catch { /* déjà parti */ } };
  const vider = () => { const reel = fs.realpathSync(fichier);
    if (reel.startsWith(fs.existsSync(DOSSIER) ? fs.realpathSync(DOSSIER) + path.sep : '\0')) effacer(reel);
    for (const f of enAttente(mission)) effacer(path.join(A_REPORTER, f));
    return `${effaces.length} fichier${pl(effaces.length)} effacé${pl(effaces.length)} du dossier d’échange.`; };
  if (statut === 409 && Array.isArray(d.attendent_loick)) finir(1, `Retour refusé : ${d.attendent_loick.filter(estId).length} ligne(s) marquée(s) « reporté » attendent l’accord de Loïck (${d.attendent_loick.filter(estId).join(', ')}). Rien n’a été modifié, rien n’a été effacé.`);
  // Déjà chargé (une première tentative restée sans réponse, ou chargé à l'écran) : il est pris, on range.
  if (statut === 409) finir(0, 'Ce retour avait déjà été pris par l’appli : rien n’a été modifié cette fois. ' + vider());
  if (statut === 400) finir(1, 'Retour refusé : fichier vide ou colonnes attendues absentes. Rien n’a été modifié, rien n’a été effacé.');
  if (statut !== 200 || !d.ok) finir(1, `Réponse inattendue (${statut}) : on ne sait pas si le retour a été pris. Rien n’a été effacé. Relancez la même commande.`);
  // Le compte rendu : des nombres seulement.
  const reportes = n(d.reportes ?? d.reportees), echecs = n(d.echecs), arretees = Array.isArray(d.arretees) ? d.arretees.length : 0;
  const cote = ['inconnus', 'inconnues', 'lignes_inconnues', 'sans_id', 'incomplets'].reduce((t, k) => t + (Array.isArray(d[k]) ? d[k].length : 0), 0);
  const rangement = vider();
  return finir(0, [`Retour pris : ${reportes} reporté${pl(reportes)}, ${echecs} en échec` + (arretees ? `, dont ${arretees} arrêté${pl(arretees)} au deuxième échec (décision de Loïck à l’écran)` : '') + '.',
    cote ? `${cote} ligne${pl(cote)} ou personne${pl(cote)} laissée${pl(cote)} de côté : détail à l’écran, « Report dans Modelo ».` : '',
    rangement].filter(Boolean).join('\n'));
})();
