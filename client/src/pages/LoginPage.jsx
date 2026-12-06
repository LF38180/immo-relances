import { useState, useEffect } from 'react'
import { useAuth } from '../hooks/useAuth'
import { adresseSuite } from '../utils/api'
import ChampMotDePasse from '../components/ui/ChampMotDePasse'

export default function LoginPage() {
  const { login } = useAuth()
  const [form, setForm] = useState({ email: '', password: '' })
  const [loading, setLoading] = useState(false)
  const [erreur, setErreur] = useState('')
  // ImmoLaSuite, la porte d'entrée commune : proposée si l'appli y est reliée.
  const [suite, setSuite] = useState(null)
  useEffect(() => { let vivant = true; adresseSuite().then(u => { if (vivant) setSuite(u) }); return () => { vivant = false } }, [])

  const handleSubmit = async e => {
    e.preventDefault()
    setLoading(true)
    setErreur('')
    try {
      await login(form.email, form.password)
    } catch (err) {
      if (err.response) {
        // Le serveur a répondu (ex. 401) : identifiants invalides
        setErreur(err.response.data?.error || 'Adresse e-mail ou mot de passe incorrect')
      } else {
        // Pas de réponse : serveur injoignable (souvent le backend non démarré)
        setErreur('Pas de réseau, ou serveur indisponible. Réessayez dans un instant.')
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      {/* Panneau identité agence — colonne gauche en desktop, bandeau haut en mobile */}
      <div className="bg-quai-navy flex flex-col items-center justify-center px-6 py-10 lg:py-12 lg:p-12 lg:w-1/2 relative overflow-hidden">
        {/* Motif décoratif */}
        <div className="absolute inset-0 opacity-5 pointer-events-none">
          <div className="absolute -top-6 -left-6 w-48 h-48 rounded-full border border-white" />
          <div className="absolute bottom-0 right-0 w-72 h-72 rounded-full border border-white" />
        </div>

        <div className="relative z-10 text-center">
          {/* Le logo de l'appli porte déjà son nom et « Le Quai de l'Immobilier ». */}
          <img src="/marque/immorelances-long-clair.png" alt="ImmoRelances — Le Quai de l'Immobilier"
            className="h-16 lg:h-20 w-auto max-w-full object-contain mx-auto" />
          <h1 className="sr-only">ImmoRelances</h1>
          <p className="text-white/70 text-sm italic max-w-xs mx-auto leading-relaxed mt-5">
            "Le symbole d'un départ, d'une rencontre, d'une destination"
          </p>
          <div className="mt-6 lg:mt-8 w-12 h-0.5 bg-quai-gold mx-auto" />
          <p className="text-quai-gold text-xs mt-4 tracking-widest uppercase">
            Gestion des relances
          </p>
        </div>
      </div>

      {/* Panneau formulaire */}
      <div className="flex-1 flex items-center justify-center p-8 bg-quai-light">
        <div className="w-full max-w-sm">
          <div className="mb-8">
            <h2 className="text-2xl font-display font-semibold text-quai-navy">Connexion</h2>
            <div className="mt-2 w-10 h-0.5 bg-quai-gold" />
            <p className="text-quai-muted text-sm mt-3">Accédez à votre espace de relances</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className="block text-xs font-semibold text-quai-navy uppercase tracking-wider mb-1.5">
                Adresse e-mail
              </label>
              <input
                type="email" required autoFocus
                className="input min-h-[44px] border-[#8F8A82]"
                value={form.email}
                onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                placeholder="prenom.nom@lequai-immobilier.com"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-quai-navy uppercase tracking-wider mb-1.5">
                Mot de passe
              </label>
              <ChampMotDePasse
                className="input min-h-[44px] border-[#8F8A82]"
                required autoComplete="current-password"
                value={form.password}
                onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                placeholder="••••••••"
              />
            </div>
            {erreur && (
              <p role="alert" className="bg-[#fdecec] border border-[#f0c9c9] text-[#7f1d1d] rounded-[10px] px-3.5 py-[11px] text-sm">
                {erreur}
              </p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="btn-primary w-full btn-lg mt-2 tracking-wide"
            >
              {loading ? 'Connexion…' : 'Se connecter'}
            </button>
          </form>

          {suite && (
            <p className="mt-4 text-sm text-center">
              <a href={suite} className="text-quai-navy underline underline-offset-2 hover:text-quai-gold">Se connecter par ImmoLaSuite</a>
            </p>
          )}

          {/* Les identifiants de démonstration ne sont plus affichés : ils
              donnaient à quiconque ouvrait la page un accès administrateur à
              l'application, donc aux coordonnées de tous les contacts. */}
          <p className="mt-8 text-xs text-quai-muted text-center">
            Mot de passe oublié ? Demandez-le à votre responsable.
          </p>
        </div>
      </div>
    </div>
  )
}
