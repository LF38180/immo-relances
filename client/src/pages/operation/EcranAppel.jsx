import { useState, useEffect } from 'react'
import api from '../../utils/api'
import toast from 'react-hot-toast'
import Icon from '../../components/ui/Icon'
import SaisieAdresse from '../../components/SaisieAdresse'
import { useAuth } from '../../hooks/useAuth'

// Un contact, plein écran. L'agent appelle, note, enregistre : le suivant
// s'affiche tout seul. Pas de retour à une liste entre deux appels.
//
// Les étapes du script sont des sections qu'on fait défiler, pas des onglets :
// sur un appel de trois minutes, chercher un onglet fait perdre le fil.

const ISSUES = [
  ['JOINT', 'Joint', 'emerald'],
  ['REPONDEUR', 'Répondeur', null],
  ['PAS_DE_REPONSE', 'Pas de réponse', null],
  ['A_RAPPELER', 'À rappeler', null],
  ['FAUX_NUMERO', 'Faux numéro', null],
  ['ERREUR_IDENTITE', 'Pas la bonne personne', null],
  ['DECEDE', 'Décédé', null],
  ['REFUS_FERME', 'Refus — ne plus appeler', 'red'],
  // En dernier, touche 9 : les huit premières touches ne bougent pas.
  ['SMS', 'SMS envoyé', null],
]

// Le dernier SMS que ce conseiller a noté, gardé sur son appareil : il envoie
// souvent le même à plusieurs personnes.
const CLE_DERNIER_SMS = 'op-dernier-sms'
const dernierSms = () => { try { return localStorage.getItem(CLE_DERNIER_SMS) || '' } catch { return '' } }

// Ce qu'il a fait avec nous. C'est la première chose à savoir avant de
// décrocher : les questions de la fiche n'ont pas le même sens pour quelqu'un
// qui a acheté (il habite peut-être encore le bien) et pour quelqu'un qui a
// vendu (il n'y est plus, par définition).
const ROLE_LIBELLE = { ACQUEREUR: 'A acheté avec nous', VENDEUR: 'A vendu avec nous' }

// Le bien, prononçable : « la maison à Meylan ». À défaut, le libellé Modelo
// sans sa référence de tête (« JB-4402 Appartement, 6 Chemin… »).
function bienCourt(c) {
  if (c.bien_type && c.bien_commune) return `${c.bien_type} à ${c.bien_commune}`
  return (c.bien_concerne || '').replace(/^[A-Z0-9-]+\s+/, '')
}

// Les résultats d'appel, en clair, pour le suivi en haut de la fiche.
const LIB_ISSUE_SUIVI = { JOINT: 'joint', REPONDEUR: 'répondeur', PAS_DE_REPONSE: 'pas de réponse', FAUX_NUMERO: 'faux numéro', A_RAPPELER: 'à rappeler',
  REFUS_FERME: 'refus ferme', ERREUR_IDENTITE: 'erreur d’identité', SUIVI_ANCIEN_CONSEILLER: 'suivi par son ancien conseiller', DECEDE: 'décédé' }

export default function EcranAppel({ contact: c, onEnregistre, onPasser, horsFile, origine, demo, libelleRetour }) {
  const { user } = useAuth()
  // Durée de l'appel, mesurée depuis l'ouverture de la fiche. Le manager s'en
  // sert comme signal : un appel qui passe de six minutes à quatre-vingt-dix
  // secondes, c'est quelqu'un qui expédie.
  const [ouvertA] = useState(() => Date.now())
  const [issue, setIssue] = useState('')
  const [rappelLe, setRappelLe] = useState('')
  const [notes, setNotes] = useState('')
  const [smsTexte, setSmsTexte] = useState('')
  const [res, setRes] = useState({})
  const [envoi, setEnvoi] = useState(false)
  // L'invitation à la soirée déjà partie (mail, SMS, téléphone), en lecture seule.
  // Avec elle, tout le suivi de la fiche : chaque appel et chaque SMS, daté,
  // avec sa note. Tant qu'il n'est pas chargé, l'ancien encart reste affiché.
  const [invitation, setInvitation] = useState(null)
  const [suivi, setSuivi] = useState(null)
  // Ce que la personne a répondu par mail : toutes ses réponses, sans en cacher.
  const [reponsesMail, setReponsesMail] = useState([])
  const [suiviEntier, setSuiviEntier] = useState(false)
  useEffect(() => {
    if (demo || !c?.id_modelo) return
    let vivant = true
    api.get(`/operation/contacts/${c.id_modelo}/suivi`)
      .then(r => { if (vivant) { setInvitation(r.data.invitation); setReponsesMail(r.data.reponses || []); setSuivi(r.data.appels || []) } }).catch(() => {})
    return () => { vivant = false }
  }, [c?.id_modelo, demo])
  const texteInvitation = invitation && (invitation.etat === 'ERREUR'
    ? 'E-mail d’invitation revenu en erreur : invitez-la de vive voix, et demandez sa nouvelle adresse e-mail.'
    : `Invitation ${invitation.canal === 'MAIL' ? 'envoyée par mail' : invitation.canal === 'SMS' ? 'envoyée par SMS' : 'faite par téléphone'} le ${String(invitation.envoye_le || '').slice(0, 10).split('-').reverse().join('/')}`
      + (invitation.etat === 'BOITE_PLEINE' ? '. Sa boîte était pleine : parlez-en.' : '.'))
  const jourFr = (j) => String(j || '').slice(0, 10).split('-').reverse().join('/')
  const texteReponse = (r) => r.reponse === 'OUI' ? `A confirmé sa présence par mail le ${jourFr(r.recue_le)}${r.participants ? ` (${r.participants} personne${r.participants > 1 ? 's' : ''})` : ''}.`
    : r.reponse === 'NON' ? `A répondu non par mail le ${jourFr(r.recue_le)} : ne pas réinviter.`
    : `S’est désinscrit de nos listes le ${jourFr(r.recue_le)} : ne veut plus recevoir nos mails ni être appelé.`
  // La relance par mail, envoyée à ceux qui n'avaient pas répondu.
  const texteRelance = invitation?.relance_le ? `Relance par mail le ${String(invitation.relance_le).slice(0, 10).split('-').reverse().join('/')} : pas encore de réponse à ce moment-là.` : null
  // Une clé par fiche ouverte : si la réponse du serveur se perd et que
  // l'agent réessaie, le serveur reconnaît la clé et ne crée pas de doublon.
  const [cle] = useState(() => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`))
  const [scriptOuvert, setScriptOuvert] = useState(false)

  // Raccourcis : l'agent est au casque, une main sur le clavier. Chaque aller
  // à la souris lui fait quitter la conversation, et ça s'entend.
  useEffect(() => {
    const touche = (ev) => {
      const dansUnChamp = /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)
      if (ev.key === 'Escape' && scriptOuvert) { setScriptOuvert(false); return }
      if (dansUnChamp) return
      // 1 à 9 : les issues, dans l'ordre affiché.
      if (/^[1-9]$/.test(ev.key)) {
        const choix = ISSUES[Number(ev.key) - 1]
        if (choix) { setIssue(choix[0]); ev.preventDefault() }
      }
    }
    window.addEventListener('keydown', touche)
    return () => window.removeEventListener('keydown', touche)
  }, [scriptOuvert])

  // Le serveur calcule l'avertissement ; on récupère le domaine pour le dire
  // à l'agent.
  const avMail = (c.avertissements_mail || []).find(a => a.code === 'MAIL_AGENT')
  const mailAgent = avMail
    ? { domaine: (avMail.texte.match(/\(([^)]+)\)/) || [, 'professionnel'])[1] }
    : null

  const e = c.entete || {}
  const tel = c.tel_portable || c.tel_fixe
  const champ = (k, v) => setRes(r => ({ ...r, [k]: v }))

  const enregistrer = async () => {
    if (!issue) return toast.error('Indiquez comment s’est terminé l’appel')
    if (issue === 'A_RAPPELER' && !rappelLe) return toast.error('Précisez quand rappeler')
    // Une fiche remplie (situation, projet, propositions…) avec « Répondeur »
    // ou « Pas de réponse » : presque toujours un mauvais bouton. Premier
    // jour : une fiche détaillée classée « pas de réponse », reportée telle
    // quelle dans Modelo. On demande, on n'interdit pas.
    const conversation = ['situations', 'statut_actuel', 'projet_type', 'projet', 'actualisation',
      'toujours_proprietaire', 'investissement_locatif', 'recommandation_nom', 'fiche_confirmee', 'adresse_maj']
      .some(k => res[k] != null && res[k] !== '' && res[k] !== 0)
    if (['REPONDEUR', 'PAS_DE_REPONSE', 'SMS'].includes(issue) && conversation
      && !window.confirm('Vous avez rempli la fiche comme après une conversation, mais l’issue est « ' +
        (issue === 'REPONDEUR' ? 'Répondeur' : issue === 'SMS' ? 'SMS envoyé' : 'Pas de réponse') + ' ». Enregistrer quand même ?')) return
    setEnvoi(true)

    // En démonstration, rien ne part : l'écran se comporte exactement comme en
    // vrai, mais la fiche est fictive et la saisie n'est pas enregistrée. On
    // peut donc la dérouler deux fois de suite devant la salle.
    if (demo) {
      toast.success('Démonstration — rien n’a été enregistré')
      // Rendre la main : sur la dernière fiche de démonstration, le composant
      // n'est pas remonté, et le bouton restait figé sur « Enregistrement… »
      // devant toute la salle.
      setEnvoi(false)
      onEnregistre({ issue, rdv: res.actualisation === 'ACCEPTEE', fiche: false })
      return
    }

    try {
      // L'appel et la saisie partent ensemble, en une seule requête : le
      // serveur les écrit dans la même transaction.
      //
      // Avant, c'étaient deux requêtes. Si la seconde échouait — une seconde
      // de réseau perdue en mobilité suffit — l'appel était enregistré, la
      // saisie de l'agent était perdue, et le message disait « Enregistrement
      // impossible ». L'agent recommençait, et créait un deuxième appel sur
      // la même fiche.
      //
      // Ce que l'agent a saisi est enregistré quelle que soit l'issue : un
      // client qui dit « rappelez-moi jeudi, mais notez ma nouvelle adresse »
      // ne doit pas voir son adresse jetée.
      const aSaisi = Object.keys(res).length > 0
      const { data } = await api.post(`/operation/contacts/${c.id_modelo}/appel`,
        { issue, rappel_le: rappelLe || null, notes: notes.trim() || null,
          duree_sec: Math.round((Date.now() - ouvertA) / 1000),
          sms_texte: issue === 'SMS' ? (smsTexte.trim() || null) : undefined,
          resultat: aSaisi ? res : undefined, cle })
      if (issue === 'SMS' && smsTexte.trim()) { try { localStorage.setItem(CLE_DERNIER_SMS, smsTexte.trim()) } catch { /* stockage indisponible */ } }

      // Le message dit ce qui est parti, pour que l'agent n'ait pas à le croire.
      const parti = []
      if (res.adresse_maj) parti.push('adresse')
      if (res.actualisation === 'ACCEPTEE') parti.push('estimation calée')
      if (res.soiree === 1) parti.push('soirée')
      if (res.panneau === 1) parti.push('panneau')
      if (res.recommandation_nom) parti.push('recommandation')
      if (res.consentement_tel != null) parti.push('consentement')
      if (res.fiche_confirmee === 1) parti.push('fiche confirmée')
      toast.success(data.deja
        ? 'Déjà enregistré — rien n’a été dupliqué'
        : (parti.length ? 'Enregistré — ' + parti.join(', ') : 'Enregistré')
          + (data.hors_cadre ? ' (hors cadre, tracé)' : ''))

      onEnregistre({
        issue,
        rdv: res.actualisation === 'ACCEPTEE',
        // La fiche compte comme mise à jour dès qu'on a recueilli quelque chose
        // de durable — c'est le quatrième objectif, au même rang que les trois
        // propositions.
        fiche: aSaisi && !!(res.adresse_maj || res.statut_actuel || res.projet || res.tel_portable_maj || res.tel_fixe_maj
          || res.situations || res.projet_type || res.investissement_locatif != null
          || res.toujours_proprietaire != null || res.fiche_confirmee === 1),
      })
    } catch (err) {
      toast.error(err.messageLisible || err.response?.data?.error || 'Enregistrement impossible', { duration: 6000 })
      setEnvoi(false)
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-quai-light">
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto p-3 md:p-4 space-y-3 pb-4">

          {/* Qui j'appelle, et avec quoi. */}
          <div className="bg-quai-navy text-white rounded-xl p-4">
            {horsFile && (
              <div className="text-[11px] text-quai-goldlt mb-1.5 inline-flex items-center gap-1">
                <Icon name="phone-call" size="sm" />
                {origine === 'ouverte'
                  ? ' Fiche ouverte depuis le suivi'
                  : origine === 'contacts'
                    ? ' Fiche ouverte depuis vos contacts'
                    : ' Hors de votre liste — rappel entrant'}
              </div>
            )}
            <div className="flex items-center gap-2 flex-wrap mb-1.5">
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-quai-gold text-quai-navy font-bold">
                SCRIPT {c.script}
              </span>
              {/* Le vocabulaire de la feuille imprimée : ce dont l'agent a
                  besoin avant de décrocher, c'est de savoir quel script il
                  prend — pas un objectif inventé pour l'écran. */}
              {/* Le NPAI remplace « courrier non envoyé » : un pli revenu a bien
                  été envoyé, et afficher les deux brouillerait le message. */}
              {c.npai === 1 ? (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-400 text-quai-navy font-bold">
                  courrier revenu
                </span>
              ) : c.courrier_etat !== 'ENVOYE' && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/20 font-medium">
                  courrier non envoyé
                </span>
              )}
              {c.stop_telephone === 1 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500 font-medium">Stop téléphone</span>
              )}
            </div>

            <h2 className="font-display text-xl font-bold leading-tight">
              {c.civilite} {c.prenom} {c.nom}
            </h2>

            {/* Acheté ou vendu, et quoi. C'était dans une carte repliée en bas
                de l'écran : personne ne l'ouvrait, et l'agent déroulait les
                mêmes questions à un vendeur qu'à un acquéreur. */}
            <div className="text-sm mt-1">
              <b className={c.role in ROLE_LIBELLE ? 'text-white' : 'text-amber-200'}>
                {ROLE_LIBELLE[c.role] || 'Acheteur ou vendeur : non précisé'}
              </b>
              {bienCourt(c) && <span className="text-white/60"> · {bienCourt(c)}</span>}
            </div>

            {/* Le prénom de l'ancien conseiller : la première phrase du script
                3 ou 4 en dépend. Le nom complet suit, en retrait : on prononce
                le prénom, mais si le client demande « Charlotte comment ? »,
                l'agent doit avoir la réponse sous les yeux. */}
            {e.prenom_a_dire && (
              <div className="text-sm text-quai-goldlt mt-1">
                Dossier suivi avant par <b>{e.prenom_a_dire}</b>
                {e.ancien_conseiller
                  && e.ancien_conseiller.toLowerCase() !== e.prenom_a_dire.toLowerCase() && (
                  <span className="text-white/60"> — {e.ancien_conseiller}</span>
                )}
              </div>
            )}

            {/* L'encart NPAI ci-dessous dit la même chose en plus clair :
                afficher les deux fait lire deux fois la même phrase. */}
            {c.npai !== 1 && (
              <div className="text-[11px] text-white/70 mt-2 leading-snug">{e.contexte}</div>
            )}

            {/* Le pli est revenu : l'agent doit le savoir avant de décrocher,
                parce que le client va dire « je n'ai rien reçu » et que la
                réponse n'est pas « si, on vous l'a envoyé ». Encart plein et
                non une ligne grise : c'est la seule chose qui change dans son
                appel par rapport aux autres fiches du même script. */}
            {c.npai === 1 && (
              <div className="mt-2 rounded-lg bg-amber-400/15 border border-amber-300/40 p-2.5">
                <div className="text-[11px] font-semibold text-amber-200 mb-0.5">
                  Son courrier nous est revenu
                </div>
                <p className="text-[11px] text-white/80 leading-snug">
                  Il n'a rien reçu, et ce n'est pas de sa faute : l'adresse que nous avons est
                  fausse. Ne lui dites pas qu'il a reçu la lettre — dites-lui qu'elle vous est
                  revenue, et profitez-en pour lui demander sa bonne adresse.
                </p>
              </div>
            )}

            <div className="flex gap-2 mt-3 md:max-w-md">
              {tel ? (
                <a href={`tel:${tel}`}
                  className="flex-1 bg-white text-quai-navy rounded-lg py-3 font-semibold text-center
                             inline-flex items-center justify-center gap-2 md:text-lg">
                  <Icon name="phone" size="sm" /> {tel}
                </a>
              ) : (
                <div className="flex-1 bg-white/10 rounded-lg py-3 text-center text-sm text-white/60">
                  Aucun numéro
                </div>
              )}
              <button onClick={() => setScriptOuvert(true)}
                className="px-4 rounded-lg bg-white/15 text-white text-sm inline-flex items-center gap-1.5">
                <Icon name="file-text" size="sm" /> Script
              </button>
            </div>

            {/* Tous les avertissements, pas seulement les graves : « hors
                plage » était filtré et n'atteignait jamais l'agent, alors que
                la page d'accueil lui promet d'être prévenu. */}
            {(c.avertissements || []).map(a => (
              <div key={a.code} className={`text-[11px] rounded px-2 py-1.5 mt-2 leading-snug ${
                a.niveau === 'grave' ? 'bg-red-500/20 text-red-100' : 'bg-amber-400/20 text-amber-100'}`}>
                <Icon name="alert-triangle" size="sm" className="inline mr-1" />{a.texte}
              </div>
            ))}

            {/* Ce qui demande un arbitrage avant de parler. Stocké depuis le
                début, affiché jusqu'ici seulement sur l'écran de répartition. */}
            {c.point_attention && (
              <div className="text-[11px] bg-amber-400/25 text-amber-50 rounded px-2 py-1.5 mt-2 leading-snug">
                <Icon name="alert-triangle" size="sm" className="inline mr-1" />{c.point_attention}
              </div>
            )}

            {/* Un dossier frais : la fiche vient d'arriver dans sa file. La
                date suffit ; qui l'a répartie regarde le pilotage. */}
            {c.attribuee_le && (
              <div className="text-[11px] text-white/60 mt-2">
                Fiche reçue dans votre file le {new Date(c.attribuee_le.replace(' ', 'T') + 'Z')
                  .toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}
              </div>
            )}

            {c.modelo_reporte_le && (
              <div className="text-[11px] text-white/60 mt-1">
                Mise à jour Modelo faite le {new Date(c.modelo_reporte_le.replace(' ', 'T') + 'Z')
                  .toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}
              </div>
            )}

            {/* L'historique : « on m'a déjà appelé la semaine dernière » ne doit
                pas prendre l'agent au dépourvu. */}
            {suivi && (suivi.length > 0 || invitation || reponsesMail.length > 0) && (
              <div className="text-[11px] text-white/80 bg-white/10 rounded px-2 py-1.5 mt-2 leading-snug" data-suivi>
                <div className="text-[10px] uppercase tracking-wider text-quai-gold font-semibold">
                  Suivi{suivi.length > 0 && <> · {suivi.length} appel{suivi.length > 1 ? 's' : ''} ou SMS déjà passé{suivi.length > 1 ? 's' : ''}</>}
                </div>
                {invitation && (
                  <div className={`mt-1 flex gap-1.5 ${invitation.etat === 'ENVOYEE' ? 'text-white' : 'text-amber-200 font-semibold'}`} data-suivi-invitation>
                    <Icon name="mail" size="sm" className="shrink-0 mt-px" /><span>Soirée du 3 décembre : {texteInvitation}</span>
                  </div>
                )}
                {texteRelance && <div className="mt-0.5 pl-[1.35rem] text-amber-200" data-suivi-relance>{texteRelance}</div>}
                {reponsesMail.map((r, i) => (
                  <div key={i} className={`mt-1 flex gap-1.5 font-semibold ${r.reponse === 'OUI' ? 'text-emerald-300' : r.reponse === 'NON' ? 'text-amber-200' : 'text-red-300'}`} data-suivi-reponse>
                    <Icon name="mail" size="sm" className="shrink-0 mt-px" /><span>{invitation ? '' : 'Soirée du 3 décembre : '}{texteReponse(r)}</span>
                  </div>
                ))}
                {suivi[0]?.issue === 'A_RAPPELER' && suivi[0].rappel_le && (
                  <div className="mt-1 font-semibold text-amber-200">
                    Rappel convenu : {new Date(suivi[0].rappel_le).toLocaleString('fr-FR',
                      { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}
                  </div>
                )}
                {(suiviEntier ? suivi : suivi.slice(0, 3)).map(a => (
                  <div key={a.id} className="mt-1.5 pt-1.5 border-t border-white/10" data-suivi-appel>
                    <span className="font-semibold text-white">{new Date(String(a.horodatage).replace(' ', 'T') + 'Z')
                      .toLocaleString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    {a.conseiller && <> · {a.conseiller}</>}
                    {' · '}{a.canal === 'SMS' ? 'SMS envoyé' : LIB_ISSUE_SUIVI[a.issue] || String(a.issue || '').replace(/_/g, ' ').toLowerCase()}
                    {a.canal === 'SMS' && a.sms_texte && <div className="italic mt-0.5 whitespace-pre-line">SMS : « {a.sms_texte} »</div>}
                    {a.notes && <div className="italic mt-0.5 whitespace-pre-line">« {a.notes} »</div>}
                  </div>
                ))}
                {suivi.length > 3 && (
                  <button type="button" onClick={() => setSuiviEntier(v => !v)} className="mt-1.5 underline text-white/80 hover:text-white">
                    {suiviEntier ? 'Replier' : `Voir les ${suivi.length - 3} précédent${suivi.length - 3 > 1 ? 's' : ''}`}
                  </button>
                )}
              </div>
            )}
            {!suivi && c.appels_total > 0 && (
              <div className="text-[11px] text-white/70 bg-white/10 rounded px-2 py-1.5 mt-2 leading-snug">
                {c.appels_total} appel{c.appels_total > 1 ? 's' : ''} déjà passé{c.appels_total > 1 ? 's' : ''}
                {c.dernier_appel_le && <> · dernier le {new Date(c.dernier_appel_le.replace(' ', 'T') + 'Z')
                  .toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</>}
                {c.dernier_par && <> par {c.dernier_par}</>}
                {c.derniere_issue && <> ({c.dernier_canal === 'SMS' ? 'sms envoyé' : c.derniere_issue.replace(/_/g, ' ').toLowerCase()})</>}
                {/* Le rappel convenu : sans l'heure, une fiche « à rappeler
                    jeudi 15h » resservie mardi se rappelait à contretemps. */}
                {c.derniere_issue === 'A_RAPPELER' && c.rappel_le && (
                  <div className="mt-0.5 font-semibold text-amber-200">
                    Rappel convenu : {new Date(c.rappel_le).toLocaleString('fr-FR',
                      { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}
                  </div>
                )}
                {c.derniere_note && <div className="italic mt-0.5">« {c.derniere_note} »</div>}
              </div>
            )}
          </div>

          {/* Ce qu'il faut savoir avant de décrocher. */}
          <Carte titre="À avoir en tête">
            {c.bien_concerne && <Ligne label="Bien" valeur={c.bien_concerne} />}
            {/* Fiche gardée malgré un registre qui désigne quelqu'un d'autre :
                afficher ce nom-là ferait prononcer le mauvais. */}
            {c.partie_au_registre && c.verifie !== 'GARDEE' && <Ligne label="Au registre" valeur={c.partie_au_registre} />}
            {c.commune && <Ligne label="Commune" valeur={c.commune} />}
          </Carte>

          {/* L'issue en premier : c'est la seule chose obligatoire, et c'est la
              première chose que l'agent sait (répondeur, pas de réponse) —
              avant de dérouler la fiche, qui ne se remplit que si la
              conversation a lieu. Les touches 1 à 8 restent valables. */}
          <Carte titre="Issue de l’appel" aide="Le seul champ obligatoire. Le reste se remplit si la conversation a lieu." ouverte>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-1.5">
              {ISSUES.map(([v, l, teinte], i) => (
                <button key={v} onClick={() => setIssue(v)} title={`Touche ${i + 1}`}
                  className={`px-2.5 py-2.5 rounded-lg border text-xs font-medium transition-colors min-h-[3rem] ${
                    issue === v
                      ? teinte === 'red' ? 'bg-red-600 text-white border-red-600'
                        : teinte === 'emerald' ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-quai-navy text-white border-quai-navy'
                      : 'border-quai-border text-quai-navy hover:border-quai-gold bg-white'}`}>
                  <span className="opacity-40 mr-1">{i + 1}</span>{l}
                </button>
              ))}
            </div>

            {issue === 'A_RAPPELER' && (
              <Saisie label="Rappeler le" type="datetime-local" value={rappelLe} onChange={setRappelLe} />
            )}

            {/* Le message à laisser, sous les yeux au moment de le dire :
                37 % des appels du premier jour sont tombés sur un répondeur,
                et la phrase vivait dans l'aide. On ne parle du courrier que
                s'il est parti et n'est pas revenu. */}
            {issue === 'REPONDEUR' && (
              <blockquote className="text-[13px] text-quai-navy bg-quai-gold/10 border-l-2 border-quai-gold pl-2.5 py-1.5 leading-snug italic">
                « Bonjour, {user?.prenom || '[votre prénom]'} du Quai de l’Immobilier.
                {c.courrier_etat === 'ENVOYE' && c.npai !== 1
                  ? ' Vous avez reçu le courrier de notre président — je voulais prendre de vos nouvelles et vous parler d’une soirée le 3 décembre.'
                  : ' Je voulais prendre de vos nouvelles et vous parler d’une soirée le 3 décembre.'}
                {' '}Je vous rappelle dans les prochains jours. »
              </blockquote>
            )}

            {/* SMS : le conseiller l'écrit et l'envoie lui-même, depuis son
                téléphone. Ici il note ce qu'il a envoyé, s'il le veut. */}
            {issue === 'SMS' && (
              <div>
                <span className="text-[11px] text-quai-muted">Texte du SMS que vous avez envoyé (facultatif)</span>
                <textarea value={smsTexte} onChange={ev => setSmsTexte(ev.target.value)} rows={3} maxLength={1000}
                  className="w-full mt-0.5 px-2.5 py-2 text-sm rounded-lg border border-quai-border
                             focus:outline-none focus:ring-2 focus:ring-quai-navy/30" />
                <div className="flex flex-wrap gap-2 mt-1">
                  <button type="button" disabled={!smsTexte.trim()}
                    onClick={async () => {
                      try { await navigator.clipboard.writeText(smsTexte); toast.success('Texte copié') }
                      catch { toast.error('Copie impossible : sélectionnez le texte à la main') }
                    }}
                    className="text-xs px-3 py-2 rounded-lg border border-quai-border bg-white text-quai-navy
                               hover:border-quai-gold min-h-[2.75rem] disabled:opacity-40">
                    Copier le texte
                  </button>
                  {dernierSms() && dernierSms() !== smsTexte.trim() && (
                    <button type="button" onClick={() => setSmsTexte(dernierSms())}
                      className="text-xs px-3 py-2 rounded-lg border border-quai-border bg-white text-quai-navy
                                 hover:border-quai-gold min-h-[2.75rem]">
                      Reprendre mon dernier SMS
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-quai-muted leading-snug mt-1">
                  La fiche reviendra dans votre liste comme après un appel sans réponse : 48 h après un premier essai, 7 jours ensuite.
                </p>
              </div>
            )}

            {issue === 'REFUS_FERME' && (
              <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1.5 leading-snug">
                Retrait définitif, ici et sur les opérations suivantes. Horodaté, conservé trois ans.
              </p>
            )}

            {issue === 'JOINT' && (
              <Boutons label="Peut-on le rappeler à l’avenir ?" valeur={res.consentement_tel}
                options={[[1, 'Oui'], [0, 'Non']]} onChange={v => champ('consentement_tel', v)} />
            )}

            <div>
              <span className="text-[11px] text-quai-muted">Notes</span>
              <textarea value={notes} onChange={ev => setNotes(ev.target.value)} rows={2}
                className="w-full mt-0.5 px-2.5 py-2 text-sm rounded-lg border border-quai-border
                           focus:outline-none focus:ring-2 focus:ring-quai-navy/30" />
            </div>
          </Carte>

          {/* Quatrième objectif : la fiche à jour. Il ne se propose pas au
              client, il se recueille — et il concerne les 1 088, pas seulement
              les fiches sans adresse valide. */}
          <Carte titre="Mise à jour de la fiche" ouverte>
            <div className="bg-quai-light rounded p-2">
              <div className="text-[11px] text-quai-muted leading-snug">
                Au dossier : {[c.adresse, c.code_postal, c.commune].filter(Boolean).join(', ') || 'rien'}
              </div>
              {/* « Rien n'a changé » est une information, pas une absence
                  d'information : sans ce bouton, un agent qui vérifie et trouve
                  tout bon ne laisse aucune trace, et la fiche n'est pas comptée
                  comme à jour. */}
              <button type="button"
                onClick={() => champ('fiche_confirmee', res.fiche_confirmee === 1 ? null : 1)}
                className={`mt-2 w-full text-xs px-3 py-2 rounded-lg border transition-colors min-h-[2.75rem] ${
                  res.fiche_confirmee === 1
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white border-quai-border text-quai-navy hover:border-quai-gold'}`}>
                {res.fiche_confirmee === 1
                  ? '✓ Vérifié avec lui — rien n’a changé'
                  : 'Tout est déjà bon'}
              </button>
            </div>
            {/* Information, pas consigne. */}
            {/* Pour un NPAI, l'encart en tête l'a déjà dit. Cette phrase sert
                aux fiches dont l'adresse était douteuse dès l'import. */}
            {c.adresse_fiable === 0 && c.npai !== 1 && (
              <p className="text-[11px] text-quai-muted leading-snug">
                Sa fiche porte l'adresse du bien qu'il a vendu — il n'y habite plus.
              </p>
            )}
            {/* Les propositions remplissent code postal et commune d'un coup :
                deux champs de moins à saisir, et plus de commune mal
                orthographiée recueillie à l'oral. */}
            <SaisieAdresse
              valeur={res.adresse_maj}
              onSaisir={v => champ('adresse_maj', v)}
              onChoisir={a => setRes(r => ({ ...r,
                adresse_maj: a.adresse, code_postal_maj: a.code_postal, commune_maj: a.commune }))}
            />
            <div className="grid grid-cols-3 gap-2">
              <Saisie label="Code postal" value={res.code_postal_maj || ''} onChange={v => champ('code_postal_maj', v)} />
              <div className="col-span-2">
                <Saisie label="Commune" value={res.commune_maj || ''} onChange={v => champ('commune_maj', v)} />
              </div>
            </div>
            {/* Un autre numéro : dans un champ, pas dans les notes, pour que
                Modelo le reçoive dans le bon champ. */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Saisie label={`Nouveau portable${c.tel_portable ? ` (actuel : ${c.tel_portable})` : ''}`} type="tel"
                value={res.tel_portable_maj || ''} onChange={v => champ('tel_portable_maj', v)} />
              <Saisie label={`Nouveau fixe${c.tel_fixe ? ` (actuel : ${c.tel_fixe})` : ''}`} type="tel"
                value={res.tel_fixe_maj || ''} onChange={v => champ('tel_fixe_maj', v)} />
            </div>
            {/* Un vendeur n'est plus propriétaire du bien, par définition : la
                question ne se pose qu'à un acquéreur (ou quand on ne sait pas). */}
            {c.role !== 'VENDEUR' && (
              <Boutons label={c.role === 'ACQUEREUR' ? 'Toujours propriétaire du bien acheté ?' : 'Toujours propriétaire du bien ?'}
                valeur={res.toujours_proprietaire}
                options={[[1, 'Oui'], [0, 'Non']]} onChange={v => champ('toujours_proprietaire', v)} />
            )}
            {c.role !== 'VENDEUR' && res.toujours_proprietaire === 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Saisie label="Revendu quand ?" value={res.revendu_quand || ''} onChange={v => champ('revendu_quand', v)} />
                <Saisie label="Par quelle agence ?" value={res.revendu_par_qui || ''} onChange={v => champ('revendu_par_qui', v)} />
              </div>
            )}
            {/* Un achat pour y vivre ou pour louer : ce n'est pas le même
                client, ni le même projet à venir. */}
            {c.role === 'ACQUEREUR' && (
              <Boutons label="Était-ce un investissement locatif ?" valeur={res.investissement_locatif}
                options={[[1, 'Oui'], [0, 'Non']]} onChange={v => champ('investissement_locatif', v)} />
            )}
            {/* Plusieurs réponses possibles : propriétaire de son logement et
                bailleur d'un autre, c'est courant. */}
            <BoutonsMulti label={c.role === 'VENDEUR' ? 'Aujourd\'hui, depuis la vente (plusieurs possibles)' : 'Aujourd\'hui (plusieurs possibles)'}
              valeur={res.situations}
              options={[['PROPRIETAIRE', 'Propriétaire'], ['LOCATAIRE', 'Locataire'], ['HEBERGE', 'Hébergé'], ['BAILLEUR', 'Bailleur'], ['AUTRE', 'Autre']]}
              onChange={v => champ('situations', v)} />
            {(res.situations || '').split(',').includes('AUTRE') && (
              <Saisie label="Précisez sa situation" value={res.situation_autre || ''} onChange={v => champ('situation_autre', v)} />
            )}
            <Boutons label="Un projet ?" valeur={res.projet_type}
              options={[['VENTE', 'Vente'], ['ACHAT', 'Achat'], ['INVESTISSEMENT', 'Investissement'], ['MISE_EN_LOCATION', 'Mise en location'], ['AUTRE', 'Autre'], ['AUCUN', 'Aucun']]}
              onChange={v => champ('projet_type', v)} />
            {res.projet_type === 'AUTRE' && (
              <Saisie label="Précisez le projet" value={res.projet_autre || ''} onChange={v => champ('projet_autre', v)} />
            )}
            {res.projet_type && res.projet_type !== 'AUCUN' && (
              <Saisie label="D'ici combien de mois ?" type="number" value={res.projet_echeance || ''}
                onChange={v => champ('projet_echeance', v)} />
            )}
          </Carte>

          {/* Les trois propositions, dans l'ordre. Le panneau en dernier. */}
          <Carte titre="Les trois propositions" ouverte>
            <Boutons label="1 · Actualisation de la valeur — offerte, sans engagement"
              valeur={res.actualisation}
              options={[['ACCEPTEE', 'Acceptée'], ['A_REPROPOSER', 'À reproposer'], ['REFUSEE', 'Refusée']]}
              onChange={v => champ('actualisation', v)} />
            {res.actualisation === 'ACCEPTEE' && (
              <Saisie label="Rendez-vous le" type="date" value={res.date_rdv || ''} onChange={v => champ('date_rdv', v)} />
            )}
            <Boutons label="2 · Soirée du 3 décembre" valeur={res.soiree}
              options={[[1, 'Oui'], [0, 'Non']]} onChange={v => champ('soiree', v)} />
            {invitation && (
              <p className={`text-[13px] -mt-1 ${invitation.etat === 'ENVOYEE' ? 'text-quai-muted' : 'text-amber-800'}`} data-invitation-soiree>
                {texteInvitation}{texteRelance ? ' ' + texteRelance : ''}
              </p>
            )}
            {reponsesMail.map((r, i) => <p key={i} className="text-[13px] -mt-1 font-semibold text-quai-navy" data-reponse-soiree>{texteReponse(r)}</p>)}
            {/* Le panneau se pose chez lui, sur un bien vendu par Le Quai : un
                vendeur n'y habite plus. On ne cache pas la proposition (il a pu
                racheter avec nous), on le dit. */}
            <Boutons label={c.role === 'VENDEUR'
                ? '3 · Panneau « Vendu par Le Quai » — il a vendu ce bien : seulement s\'il a racheté par Le Quai'
                : '3 · Panneau « Vendu par Le Quai »'} valeur={res.panneau}
              options={[[1, 'Oui'], [0, 'Non']]} onChange={v => champ('panneau', v)} />
          </Carte>

          {/* Tous scripts confondus. Les champs sont visibles d'emblée : repliés
              derrière la saisie d'un nom, l'agent ne savait pas qu'on attendait
              aussi un numéro et un motif — et un nom seul ne se rappelle pas. */}
          {/* Ouverte d'office : repliée, elle n'a produit aucune
              recommandation sur 74 clients joints le premier jour. */}
          <Carte titre="Une personne à contacter ?" ouverte
            aide="Un ancien client satisfait en connaît souvent. Sans numéro ni motif, la recommandation reste lettre morte.">
            <Saisie label="Nom" value={res.recommandation_nom || ''}
              onChange={v => champ('recommandation_nom', v)} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Saisie label="Téléphone" type="tel" value={res.recommandation_tel || ''}
                onChange={v => champ('recommandation_tel', v)} />
              <Saisie label="E-mail" type="email" value={res.recommandation_email || ''}
                onChange={v => champ('recommandation_email', v)} />
            </div>
            <Saisie label="Pourquoi — ce qu'elle cherche, son projet"
              value={res.recommandation_motif || ''} onChange={v => champ('recommandation_motif', v)} />
            <Boutons label="Qui fait le lien ?" valeur={res.recommandation_mode}
              options={[['JE_LAPPELLE', 'Je l\u2019appelle'], ['IL_FAIT_LE_LIEN', 'Il fait le lien']]}
              onChange={v => champ('recommandation_mode', v)} />
          </Carte>

          {c.email && (
            <Carte titre="Le courrier du président"
              aide={c.stop_mail
                ? 'Cette personne s’est opposée aux envois par mail.'
                : 'À envoyer depuis votre boîte @lequai-immobilier.com, avec le courrier en pièce jointe.'}>
              {/* Pas d'envoi depuis la fiche : un lien mailto ne peut pas
                  porter de pièce jointe, et le mail doit partir de la boîte du
                  conseiller. On donne donc l'adresse et le fichier. */}

              {/* Certaines fiches portent l'adresse d'un conseiller plutôt que
                  celle du client : l'envoyer reviendrait à s'écrire à soi-même.
                  On alerte sans rien effacer — l'adresse aide à retrouver la
                  bonne dans Modelo. */}
              {mailAgent && (
                <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 leading-snug">
                  <div className="text-[13px] font-semibold text-red-800">
                    <Icon name="alert-triangle" size="sm" className="inline mr-1" />
                    Ce n’est pas l’adresse du client
                  </div>
                  <p className="text-[12px] text-red-700 mt-1 mb-0">
                    C’est celle d’un professionnel ({mailAgent.domaine}). Ne lui envoyez pas de mail
                    avant d’avoir la bonne adresse. Demandez-la au téléphone et notez-la ci-dessous.
                  </p>
                </div>
              )}

              <div>
                <span className="text-[11px] text-quai-muted">
                  {mailAgent ? 'Adresse enregistrée — à ne pas utiliser' : 'Son adresse mail'}
                </span>
                <div className="flex items-center gap-2 mt-0.5">
                  <code className={`flex-1 text-[13px] rounded px-2.5 py-2 select-all break-all leading-snug ${
                    mailAgent ? 'text-red-800 bg-red-50 line-through' : 'text-quai-navy bg-quai-light'}`}>
                    {c.email}
                  </code>
                  {!mailAgent && (
                    <button onClick={() => { navigator.clipboard?.writeText(c.email); toast.success('Adresse copiée') }}
                      className="px-3 py-2 rounded-lg border border-quai-border text-quai-muted
                                 hover:border-quai-gold hover:text-quai-navy text-xs min-h-[2.75rem] shrink-0">
                      Copier
                    </button>
                  )}
                </div>
              </div>

              {/* Quand l'adresse est fausse, c'est celle du client qu'on vient
                  chercher — au même endroit que le reste de la mise à jour. */}
              {mailAgent && (
                <Saisie label="Sa vraie adresse mail" type="email"
                  value={res.email_maj || ''} onChange={v => champ('email_maj', v)} />
              )}
              <a href="/operation/courrier-president.pdf" download
                className="btn-secondary w-full min-h-[2.75rem] inline-flex items-center justify-center gap-1.5 text-sm">
                <Icon name="download" size="sm" /> Télécharger le courrier
              </a>
              <Boutons label="Courrier envoyé ?" valeur={res.courrier_renvoye}
                options={[[1, 'Oui'], [0, 'Non']]} onChange={v => champ('courrier_renvoye', v)} />
            </Carte>
          )}
        </div>
      </div>

      {/* Barre d'action fixe : le geste qui enchaîne. Le padding-bottom suit
          l'indicateur home des iPhone en PWA plein écran : sans lui, la moitié
          basse du bouton tombait dans la zone du geste système. */}
      <div className="border-t border-quai-border bg-white p-3 shrink-0"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        <div className="max-w-3xl mx-auto flex gap-2">
          <button onClick={onPasser}
            className="px-4 rounded-lg border border-quai-border text-quai-muted text-sm min-h-[3rem] whitespace-nowrap">
            {horsFile ? (libelleRetour || 'Revenir à ma liste') : 'Passer'}
          </button>
          <button onClick={enregistrer} disabled={envoi || !issue}
            className="btn-primary flex-1 min-h-[3rem] inline-flex items-center justify-center gap-2 disabled:opacity-40">
            {envoi ? 'Enregistrement…' : <>Enregistrer et suivant <Icon name="arrow-right" size="sm" /></>}
          </button>
        </div>
      </div>

      {scriptOuvert && (
        <div className="fixed inset-0 z-[1400] bg-black/80 flex flex-col">
          <div className="p-2 flex justify-between items-center text-white text-sm">
            <span>Script {c.script} — {e.titre}</span>
            <button onClick={() => setScriptOuvert(false)} className="px-3 py-2">Fermer</button>
          </div>
          <iframe src={e.pdf} title={`Script ${c.script}`} className="flex-1 bg-white" />
        </div>
      )}
    </div>
  )
}

// Les sections sont repliées par défaut, sauf celle qui porte l'objectif de
// l'appel : l'écran reste court, et ce qui compte est déjà ouvert.
function Carte({ titre, aide, children, ouverte = false }) {
  const [open, setOpen] = useState(ouverte)
  return (
    <div className="bg-white border border-quai-border rounded-xl overflow-hidden">
      <button onClick={() => setOpen(o => !o)}
        className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left">
        <span className="text-sm font-semibold text-quai-navy">{titre}</span>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size="sm" className="text-quai-muted shrink-0" />
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-2">
          {aide && <p className="text-[11px] text-quai-muted leading-snug -mt-1">{aide}</p>}
          {children}
        </div>
      )}
    </div>
  )
}

function Ligne({ label, valeur }) {
  return (
    <div className="flex gap-2 text-sm">
      <span className="text-quai-muted text-[11px] w-24 shrink-0 pt-0.5">{label}</span>
      <span className="text-quai-navy text-[13px] leading-snug">{valeur}</span>
    </div>
  )
}

function Saisie({ label, value, onChange, type = 'text' }) {
  return (
    <label className="block">
      <span className="text-[11px] text-quai-muted">{label}</span>
      <input type={type} value={value} onChange={ev => onChange(ev.target.value)}
        className="w-full mt-0.5 px-2.5 py-2 text-sm rounded-lg border border-quai-border
                   min-h-[2.75rem] md:min-h-0 focus:outline-none focus:ring-2 focus:ring-quai-navy/30" />
    </label>
  )
}

// Même allure que Boutons, mais plusieurs choix : la valeur est une liste
// 'A,B' (ce que la base stocke), vide = null.
function BoutonsMulti({ label, valeur, options, onChange }) {
  const choisis = (valeur || '').split(',').filter(Boolean)
  const basculer = (v) => {
    const suite = choisis.includes(v) ? choisis.filter(x => x !== v) : [...choisis, v]
    onChange(suite.length ? suite.join(',') : null)
  }
  return (
    <div>
      {label && <span className="text-[11px] text-quai-muted">{label}</span>}
      <div className="flex flex-wrap gap-1.5 mt-1">
        {options.map(([v, l]) => (
          <button key={v} onClick={() => basculer(v)}
            className={`text-xs px-3 py-2 rounded-lg border transition-colors min-h-[2.75rem] ${
              choisis.includes(v) ? 'bg-quai-navy text-white border-quai-navy'
                                  : 'border-quai-border text-quai-muted hover:border-quai-gold'}`}>
            {l}
          </button>
        ))}
      </div>
    </div>
  )
}

function Boutons({ label, valeur, options, onChange }) {
  return (
    <div>
      {label && <span className="text-[11px] text-quai-muted">{label}</span>}
      <div className="flex flex-wrap gap-1.5 mt-1">
        {options.map(([v, l]) => (
          <button key={String(v)} onClick={() => onChange(valeur === v ? null : v)}
            className={`text-xs px-3 py-2 rounded-lg border transition-colors min-h-[2.75rem] ${
              valeur === v ? 'bg-quai-navy text-white border-quai-navy'
                           : 'border-quai-border text-quai-muted hover:border-quai-gold'}`}>
            {l}
          </button>
        ))}
      </div>
    </div>
  )
}
