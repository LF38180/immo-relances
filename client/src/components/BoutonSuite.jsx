import { useEffect, useState } from 'react'
import api from '../utils/api'

// Le retour à ImmoLaSuite, la page d'accueil commune à ImmoRelances et
// ImmoProspect (04/12/2026). Le serveur dit où elle se trouve ; s'il n'est pas
// relié à ImmoLaSuite, le bouton n'existe pas et rien ne change à l'écran.
let memo = null
const adresse = () => memo || (memo = api.get('/suite/config').then(r => r.data?.url || null).catch(() => null))

export default function BoutonSuite({ className = '', etiquette = false }) {
  const [url, setUrl] = useState(null)
  useEffect(() => { let vivant = true; adresse().then(u => { if (vivant) setUrl(u) }); return () => { vivant = false } }, [])
  if (!url) return null
  return (
    <a href={url} title="Revenir à ImmoLaSuite" aria-label="Revenir à ImmoLaSuite" data-bouton-suite className={className}>
      <span aria-hidden="true" className="w-6 h-6 shrink-0 rounded-[3px] bg-white text-[#080432] font-bold text-[11px] leading-none grid place-items-center">iS</span>
      {etiquette && <span>ImmoLaSuite</span>}
    </a>
  )
}
