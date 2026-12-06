// La porte d'entrée d'ImmoLaSuite dans cette appli (04/12/2026).
//
// ImmoLaSuite est la page de connexion commune à ImmoRelances et ImmoProspect.
// Cette appli garde sa base, ses comptes et ses rôles : ImmoLaSuite ne fait que
// reconnaître la personne. Trois échanges, tous signés du secret partagé
// SUITE_SECRET :
//   - /verifier : ImmoLaSuite demande si un mot de passe est le bon (première
//     connexion : le mot de passe d'ici devient celui d'ImmoLaSuite) ;
//   - /compte   : la personne a-t-elle un compte actif ici ? (carte de l'accueil) ;
//   - /entrer   : la personne arrive avec un laissez-passer d'une minute, à usage
//     unique ; on lui ouvre la même session que la page de connexion d'ici.
//
// Sans SUITE_SECRET, rien de tout cela ne répond : l'appli se comporte comme
// avant. La page de connexion d'ici reste en service.
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db } = require('../database');
const { signToken } = require('../auth');
const { journaliser } = require('../utils/journal');

const router = express.Router();
const MODULE = 'relances';
const NOM = 'ImmoRelances';
const secret = () => process.env.SUITE_SECRET || null;
const adresseSuite = () => String(process.env.SUITE_URL || '').trim().replace(/\/+$/, '') || null;

// Les laissez-passer déjà présentés : un laissez-passer ne sert qu'une fois.
db.exec('CREATE TABLE IF NOT EXISTS suite_passes (jti TEXT PRIMARY KEY, expire INTEGER NOT NULL)');

// Public : l'écran demande où est ImmoLaSuite pour afficher son bouton de retour.
router.get('/config', (req, res) => res.json({ url: secret() ? adresseSuite() : null }));

router.use((req, res, next) => secret() ? next() : res.status(404).json({ error: 'ImmoLaSuite n’est pas reliée à cette appli' }));

// Une demande d'ImmoLaSuite, de serveur à serveur.
const serveur = (req, res, next) => {
  const m = /^Suite (.+)$/.exec(req.headers.authorization || '');
  try { const j = jwt.verify(m ? m[1] : '', secret(), { audience: MODULE, algorithms: ['HS256'] }); if (j.typ !== 'serveur') throw new Error('type'); }
  catch { return res.status(401).json({ error: 'Demande non reconnue' }); }
  next();
};
const compte = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').toLowerCase().trim());

router.post('/verifier', serveur, (req, res) => {
  const u = compte(req.body?.email);
  // Même règle que la page de connexion : compte actif, espaces en bout ignorés.
  if (!u || !u.actif || !bcrypt.compareSync(String(req.body?.password ?? '').trim(), u.password)) return res.json({ ok: false });
  res.json({ ok: true, prenom: u.prenom, nom: u.nom });
});

router.post('/compte', serveur, (req, res) => {
  const u = compte(req.body?.email);
  res.json({ existe: !!u, actif: !!(u && u.actif) });
});

const page = (titre, corps) => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${titre}</title>
<style>body{font-family:Montserrat,system-ui,sans-serif;background:#0D0D2B;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}
a{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 18px;border:1px solid rgba(255,255,255,.35);border-radius:8px;color:#fff;text-decoration:none}p{max-width:26rem;line-height:1.5}</style></head><body>${corps}</body></html>`;
const refus = (res, statut, message) => { const s = adresseSuite();
  res.status(statut).set('Cache-Control', 'no-store').send(page(NOM, `<div><p>${message}</p><p>${s ? `<a href="${s}">Retour à ImmoLaSuite</a>` : ''}</p></div>`)); };

// L'arrivée depuis ImmoLaSuite. Le laissez-passer vient dans le corps d'un
// formulaire, jamais dans l'adresse.
router.post('/entrer', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
  let p;
  try { p = jwt.verify(String(req.body?.passe || ''), secret(), { audience: MODULE, algorithms: ['HS256'] }); if (p.typ !== 'passe' || !p.jti || !p.email) throw new Error('type'); }
  catch { return refus(res, 401, 'Ce passage depuis ImmoLaSuite a expiré. Revenez à l’accueil et recliquez sur la carte.'); }
  const maintenant = Math.floor(Date.now() / 1000);
  db.prepare('DELETE FROM suite_passes WHERE expire < ?').run(maintenant);
  if (db.prepare('INSERT OR IGNORE INTO suite_passes (jti, expire) VALUES (?, ?)').run(p.jti, p.exp || maintenant + 60).changes === 0)
    return refus(res, 401, 'Ce passage a déjà servi. Revenez à l’accueil et recliquez sur la carte.');
  const u = compte(p.email);
  if (!u || !u.actif) return refus(res, 403, `Vous n’avez pas encore de compte dans ${NOM}. Demandez à votre responsable de vous l’ouvrir.`);

  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(new Date().toISOString(), u.id);
  journaliser(u, 'CONNEXION', { details: { role: u.role, par: 'ImmoLaSuite' } });
  // Exactement ce que renvoie la page de connexion d'ici, rangé au même endroit.
  const session = { token: signToken(u), user: { id: u.id, nom: u.nom, prenom: u.prenom, email: u.email, role: u.role, must_change_password: u.must_change_password } };
  const donnees = JSON.stringify(session).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, '');
  res.set('Cache-Control', 'no-store').send(page(NOM, `<p>Ouverture d’${NOM}…</p>
<script>try{var s=${donnees};localStorage.setItem('token',s.token);localStorage.setItem('user',JSON.stringify(s.user));localStorage.setItem('par-suite','1');location.replace('/')}catch(e){document.body.textContent='Ouverture impossible : le navigateur refuse d’enregistrer la session.'}</script>`));
});

module.exports = router;
