import { useEffect, useState } from 'react'
import { adresseSuite } from '../utils/api'

// Le retour à ImmoLaSuite, la page d'accueil commune à ImmoRelances et
// ImmoProspect (04/12/2026). Le serveur dit où elle se trouve ; s'il n'est pas
// relié à ImmoLaSuite, le bouton n'existe pas et rien ne change à l'écran.
//
// Sur fond marine : une flèche et le logo d'ImmoLaSuite. `reduit` remplace le
// logo par le carré « iS » (menu replié) ; `reduitMobile` fait de même sur
// téléphone seulement, pour ne pas pousser les bandeaux. `clair` : la version
// pour fond blanc (barre du haut sur téléphone), où le logo clair ne se
// verrait pas.
const CARRE = 'w-6 h-6 shrink-0 rounded-[3px] font-bold text-[11px] leading-none place-items-center'

export default function BoutonSuite({ className = '', clair = false, reduit = false, reduitMobile = false }) {
  const [url, setUrl] = useState(null)
  useEffect(() => { let vivant = true; adresseSuite().then(u => { if (vivant) setUrl(u) }); return () => { vivant = false } }, [])
  if (!url) return null
  if (clair) return (
    <a href={url} title="Retour à ImmoLaSuite" aria-label="Retour à ImmoLaSuite" data-bouton-suite
      className={`inline-flex items-center justify-center gap-1.5 ${className}`}>
      <span aria-hidden="true" className="text-[17px] font-semibold leading-none text-quai-navy">←</span>
      <span aria-hidden="true" className={`${CARRE} grid bg-[#080432] text-white`}>iS</span>
    </a>
  )
  return (
    <a href={url} title="Retour à ImmoLaSuite" aria-label="Retour à ImmoLaSuite" data-bouton-suite
      className={`inline-flex items-center gap-2 h-10 ${reduit ? 'px-1.5' : 'px-2.5'} rounded-lg border border-white/35 hover:border-quai-gold shrink-0 ${className}`}>
      <span aria-hidden="true" className="text-[17px] font-semibold leading-none text-white">←</span>
      {!reduit && <img src="/marque/immolasuite-long-clair.png" alt="" className={`h-[22px] w-auto ${reduitMobile ? 'hidden sm:block' : ''}`} />}
      {(reduit || reduitMobile) && <span aria-hidden="true" className={`${CARRE} bg-white text-[#080432] ${reduit ? 'grid' : 'grid sm:hidden'}`}>iS</span>}
    </a>
  )
}
