// Alerte par mail à Marine quand un client lui est transmis (décision de
// Loïck, 04/12/2026).
//
//  - Le mail part de l'adresse Google de Loïck, par un mot de passe
//    d'application posé dans les variables de Railway. Aucun secret dans le code.
//  - L'adresse de Marine est un réglage (« Paramètres courtage »), modifiable
//    sans redéploiement ; vide, aucune alerte ne part.
//  - Le mail ne porte ni le nom ni le téléphone du client : Marine les trouve
//    dans l'appli, en tête de sa liste.
//  - Le mail est un plus, jamais une condition : un envoi en échec n'empêche ni
//    la fiche d'arriver chez Marine, ni l'appel d'être enregistré. Il est noté
//    dans courtage_alertes, et le contrôle de santé le montre.
const { db } = require('../database');

const URL_APPLI = (process.env.APP_URL || 'https://immo-relances-production.up.railway.app').replace(/\/+$/, '');
const param = (cle) => { const r = db.prepare('SELECT valeur FROM parametres WHERE cle = ?').get(cle); return r ? String(r.valeur || '').trim() : ''; };
const emailOk = (e) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(String(e || '').trim());

function reglages() {
  const expediteur = String(process.env.ALERTE_MAIL_EXPEDITEUR || '').trim();
  const motDePasse = String(process.env.ALERTE_MAIL_MOT_DE_PASSE || '').replace(/\s+/g, '');
  const active = process.env.ALERTE_MAIL_ACTIVE === '1';
  const destinataire = param('courtage_mail_alerte');
  const manque = [!active && 'alertes désactivées (ALERTE_MAIL_ACTIVE)', !emailOk(expediteur) && 'adresse d’envoi absente (ALERTE_MAIL_EXPEDITEUR)',
    !motDePasse && 'mot de passe d’application absent (ALERTE_MAIL_MOT_DE_PASSE)', !emailOk(destinataire) && 'adresse d’alerte de Marine non renseignée dans les paramètres courtage'].filter(Boolean);
  return { expediteur, motDePasse, destinataire, pret: manque.length === 0, manque };
}

// Le transport d'envoi. Remplaçable dans les tests : aucun mail réel n'y part.
let transportDeTest = null;
function transport(r) {
  if (transportDeTest) return transportDeTest;
  return require('nodemailer').createTransport({ host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: r.expediteur, pass: r.motDePasse }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 });
}

const echapper = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const noter = (o) => { try { db.prepare(`INSERT INTO courtage_alertes (fiche_id, type, destinataire, statut, erreur, par) VALUES (?, ?, ?, ?, ?, ?)`)
  .run(o.fiche_id || null, o.type, o.destinataire || null, o.statut, o.erreur ? String(o.erreur).slice(0, 300) : null, o.par || null); } catch (e) { console.error('[alerte mail] journal :', e.message); } };

async function envoyer({ objet, lignes, type, fiche_id = null, par = null }) {
  const r = reglages();
  if (!r.pret) { noter({ fiche_id, type, destinataire: r.destinataire, statut: 'NON_CONFIGURE', erreur: r.manque.join(' ; '), par }); return { ok: false, motif: r.manque.join(' ; ') }; }
  const texte = [...lignes.map(l => l.texte), '', `Ouvrir l’appli : ${URL_APPLI}`, '', 'Ce message est envoyé automatiquement par ImmoRelances.'].join('\n');
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1b2340;max-width:560px">
${lignes.map(l => `<p style="margin:0 0 12px">${l.html || echapper(l.texte)}</p>`).join('\n')}
<p style="margin:18px 0"><a href="${URL_APPLI}" style="background:#0d0d2b;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;display:inline-block">Ouvrir l’appli</a></p>
<p style="margin:18px 0 0;font-size:12px;color:#6b7280">Ce message est envoyé automatiquement par ImmoRelances.</p></div>`;
  try {
    await transport(r).sendMail({ from: `"ImmoRelances" <${r.expediteur}>`, to: r.destinataire, subject: objet, text: texte, html });
    noter({ fiche_id, type, destinataire: r.destinataire, statut: 'ENVOYE', par });
    return { ok: true, destinataire: r.destinataire };
  } catch (e) {
    // Le message de Google peut citer l'adresse : on garde le code et le début, jamais le mot de passe.
    const motif = `${e.code || e.responseCode || 'erreur'} : ${String(e.message || '').split('\n')[0].slice(0, 200)}`;
    console.error('[alerte mail] envoi impossible :', motif);
    noter({ fiche_id, type, destinataire: r.destinataire, statut: 'ECHEC', erreur: motif, par });
    return { ok: false, motif };
  }
}

// Un client vient d'être transmis à Marine. Ne lève jamais d'erreur.
// `existait` : la personne avait déjà une fiche chez elle, remontée en tête.
function prevenirTransmission({ fiche_id, par, mission = 'Mission Acquéreurs', projets = [], note = null, existait = false }) {
  const qui = String(par || 'Un conseiller').trim().split(/\s+/)[0];
  const lignes = [
    { texte: 'Bonjour Marine,' },
    { texte: `${qui} vient de vous transmettre un client de la ${mission}. Il est d’accord pour être rappelé.` },
    ...(existait ? [{ texte: 'Ce client avait déjà une fiche chez vous : elle est remontée en tête de votre liste.' }] : []),
    ...(projets.length ? [{ texte: `Projet : ${projets.join(' ; ')}.`, html: `<b>Projet :</b> ${echapper(projets.join(' ; '))}.` }] : []),
    ...(note ? [{ texte: `Note de ${qui} : ${note}`, html: `<b>Note de ${echapper(qui)} :</b> ${echapper(note)}` }] : []),
    { texte: 'Vous le trouvez en haut de votre écran, dans « Transmis par Lilas - Mission Acquéreurs ».' },
  ];
  return envoyer({ objet: '[Appli] Nouveau client à rappeler pour une simulation', lignes, type: 'TRANSMISSION', fiche_id, par })
    .catch((e) => { console.error('[alerte mail]', e.message); return { ok: false, motif: e.message }; });
}

// Le bouton « Envoyer un mail d'essai » des paramètres.
function essai(par) {
  return envoyer({ objet: '[Appli] Mail d’essai des alertes courtage', type: 'ESSAI', par, lignes: [{ texte: 'Bonjour Marine,' },
    { texte: 'Ceci est un essai. Quand un conseiller vous transmettra un client pour une simulation, vous recevrez un mail comme celui-ci, avec le projet du client.' },
    { texte: 'Vous n’avez rien à faire de ce message.' }] });
}

// Pour le contrôle de santé : prêt ou non, et le dernier envoi. Jamais le mot de passe ni l'adresse.
function etat() {
  const r = reglages();
  const dernier = (statut) => db.prepare('SELECT le, erreur FROM courtage_alertes WHERE statut = ? ORDER BY id DESC LIMIT 1').get(statut) || null;
  const n = (statut) => db.prepare('SELECT COUNT(*) n FROM courtage_alertes WHERE statut = ?').get(statut).n;
  return { pret: r.pret, manque: r.manque, envoyes: n('ENVOYE'), echecs: n('ECHEC'), non_configures: n('NON_CONFIGURE'),
    dernier_envoi: dernier('ENVOYE')?.le || null, dernier_echec: dernier('ECHEC') };
}

module.exports = { prevenirTransmission, essai, etat, reglages, _test: (t) => { transportDeTest = t; } };
