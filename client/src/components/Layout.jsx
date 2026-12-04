import { useState, useEffect } from 'react'
import BoutonSuite from './BoutonSuite'
import api from '../utils/api'
import { blocCourant, choisirBloc } from '../utils/blocCourant'
import { useAuth } from '../hooks/useAuth'
import Icon from './ui/Icon'
import BottomTabBar from './BottomTabBar'
import Marque from './ui/Marque'
import { Personne } from './EnTeteMission'

const NAV_ITEMS = [
  { id: 'dashboard',  label: 'Tableau de bord', icon: 'layout-dashboard', roles: ['agent', 'manager', 'admin'] },
  { id: 'session',    label: 'Session relance', icon: 'phone',            roles: ['agent', 'manager', 'admin'] },
  { id: 'contacts',   label: 'Contacts',        icon: 'users',            roles: ['agent', 'manager', 'admin'] },
  { id: 'scripts',    label: "Scripts d'appel", icon: 'file-text',        roles: ['agent', 'manager', 'admin'] },
  { id: 'supervision',label: 'Supervision',     icon: 'eye',              roles: ['manager', 'admin'] },
  { id: 'admin',      label: 'Administration',  icon: 'settings',         roles: ['admin'] },
]

export default function Layout({ page, onNavigate, children, extraNav = [], nav = null, navMobile = null, titre = null }) {
  const { user, logout } = useAuth()
  const [collapsed, setCollapsed] = useState(false)
  // Les fichiers ouverts à la personne. Avec un seul (le cas de toujours), rien ne
  // s'affiche et rien ne change. Avec plusieurs, un sélecteur dit sur lequel on
  // travaille : la file d'appels, les contacts, l'import et le suivi le suivent.
  const [blocs, setBlocs] = useState([])
  const [bloc, setBloc] = useState(blocCourant())
  useEffect(() => {
    api.get('/contacts/blocs').then(r => {
      setBlocs(r.data)
      // Un choix resté d'une autre session, sur un fichier qui n'est plus ouvert : on l'oublie.
      if (bloc && !r.data.some(b => b.id === bloc)) { choisirBloc(null); setBloc(null) }
    }).catch(() => { setBlocs([]); choisirBloc(null); setBloc(null) })   // pas de liste, pas de filtre caché
  }, [])
  const changerBloc = (v) => {
    // Changer de fichier recharge l'écran : en pleine session d'appels, la note en
    // cours de saisie serait perdue. On prévient.
    if (page === 'session' && !window.confirm("Changer de fichier recharge la session d'appels. Une note en cours de saisie serait perdue. Continuer ?")) return
    const id = v ? Number(v) : null; choisirBloc(id); setBloc(id)
  }

  // `extraNav` : entrées ajoutées selon les missions du compte (Fichier
  // Acquéreurs). Vide pour tous les autres : leur menu ne change pas.
  // `nav` : un menu complet fourni de l'extérieur (l'espace de l'admin, rangé
  // par mission). Une entrée { section: 'MISSIONS' } y pose un intertitre.
  // Sans lui — Chrystelle, les managers — le menu est celui de toujours.
  const menu = nav || [...NAV_ITEMS.filter(n => n.roles.includes(user?.role)), ...extraNav]
  const visibleNav = menu.filter(n => !n.section)

  return (
    <div className="espace-agence flex h-ecran bg-quai-light overflow-hidden">
      {/* Sidebar */}
      <aside className={`${collapsed ? 'w-16' : 'w-60'} hidden md:flex flex-shrink-0 bg-quai-navy flex-col transition-all duration-200`}>

        {/* Logo */}
        <div className={`flex items-center justify-between border-b border-white/10 ${collapsed ? 'p-3' : 'p-4'}`}>
          {/* Le logo de l'appli (novembre 2026), détouré pour se poser sur le
              marine du menu. Replié : son pictogramme seul. */}
          {!collapsed
            ? <img src="/marque/immorelances-long-clair.png" alt="ImmoRelances — Le Quai de l'Immobilier" className="h-9 w-auto object-contain" />
            : <Marque lettre="iR" taille={32} clair />}
          <button
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? 'Déplier le menu' : 'Replier le menu'}
            className="text-white/60 hover:text-white p-1 rounded transition-colors ml-auto focus-visible:outline-2 focus-visible:outline-white"
          >
            <Icon name={collapsed ? 'chevron-right' : 'chevron-left'} size="sm" />
          </button>
        </div>

        {/* Utilisateur */}
        {!collapsed && (
          <div className="px-4 py-3 border-b border-white/10">
            <div className="text-white/50 text-xs uppercase tracking-wider mb-1">Connecté en tant que</div>
            <div className="text-white font-semibold text-sm">{user?.prenom} {user?.nom}</div>
            <div className="text-quai-gold text-xs capitalize">{user?.role}</div>
          </div>
        )}

        {/* Navigation */}
        <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto">
          {menu.map(item => item.section ? (
            !collapsed && <div key={item.section} className="px-3 pt-4 pb-1 text-[10px] uppercase tracking-wider text-white/60">{item.section}</div>
          ) : (
            /* Une entrée avec `logo` (les missions) montre son logo en long à
               la place du texte ; l'entrée active est encadrée plutôt que
               remplie d'or, pour que le logo reste lisible. */
            item.logo ? (
              <button key={item.id} onClick={() => onNavigate(item.id)} title={item.label} aria-label={item.label}
                aria-current={page === item.id ? 'page' : undefined}
                className={`w-full flex items-center px-3 py-2 rounded-lg transition-all border-l-[3px] focus-clair ${
                  page === item.id ? 'bg-white/10 border-quai-gold' : 'border-transparent opacity-80 hover:opacity-100 hover:bg-white/5'}`}>
                {collapsed ? <Marque lettre={item.lettre} taille={22} clair /> : <img src={item.logo} alt="" className="h-7 w-auto" />}
              </button>
            ) : (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              title={collapsed ? item.label : ''}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all focus-clair ${
                page === item.id
                  ? 'bg-quai-gold text-quai-navy shadow-sm'
                  : 'text-white/70 hover:bg-white/10 hover:text-white'
              }`}
            >
              {item.lettre ? <Marque lettre={item.lettre} taille={22} clair={page !== item.id} /> : <Icon name={item.icon} size="md" className="flex-shrink-0" />}
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
            )
          ))}
        </nav>

        {/* Déconnexion */}
        <div className="p-2 border-t border-white/10">
          <BoutonSuite etiquette className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-white/60 hover:text-white hover:bg-white/10 transition-colors" />
          <button
            onClick={logout}
            aria-label="Déconnexion"
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-white/60 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-2 focus-visible:outline-white"
          >
            <Icon name="log-out" size="md" />
            {!collapsed && <span>Déconnexion</span>}
          </button>
        </div>
      </aside>

      {/* Contenu principal */}
      <main className="flex-1 overflow-hidden flex flex-col">
        {/* Topbar */}
        <div className="bg-white border-b border-quai-border px-4 md:px-6 py-3 flex items-center justify-between flex-shrink-0">
          <h1 className="font-display text-lg font-semibold text-quai-navy truncate min-w-0">
            {titre || NAV_ITEMS.find(n => n.id === page)?.label || 'ImmoRelances'}
          </h1>
          <div className="flex items-center gap-3 flex-shrink-0">
            {blocs.length > 1 && (
              <select value={bloc || ''} onChange={e => changerBloc(e.target.value)} aria-label="Fichier de travail"
                className="input w-auto text-sm max-w-[9rem] md:max-w-none">
                <option value="">Tous mes fichiers</option>
                {blocs.map(b => <option key={b.id} value={b.id}>{b.libelle}</option>)}
              </select>
            )}
            {/* La personne connectée, à droite, comme dans les espaces de mission. */}
            <Personne user={user} sombre className={`hidden ${blocs.length > 1 ? 'lg:inline-flex' : 'md:inline-flex'}`} />
            <BoutonSuite className="md:hidden min-w-[2.75rem] min-h-[2.75rem] grid place-items-center [&>span]:border [&>span]:border-quai-border" />
            <button onClick={logout} aria-label="Déconnexion"
              className="md:hidden text-quai-muted hover:text-quai-navy min-w-[2.75rem] min-h-[2.75rem] grid place-items-center">
              <Icon name="log-out" size="md" />
            </button>
          </div>
        </div>
        {/* Changer de fichier recharge l'écran courant sur le nouveau fichier. */}
        <div key={bloc || 'tous'} className="contents">{children}</div>

        {/* Barre d'onglets basse défilable : MOBILE uniquement */}
        {/* `navMobile` : une barre plus courte sur téléphone (l'admin a huit
            entrées : quatre, puis « Plus »). */}
        <BottomTabBar items={navMobile || visibleNav} etale={!!navMobile} active={navMobile && !navMobile.some(n => n.id === page) ? 'plus' : page} onSelect={onNavigate} />
      </main>
    </div>
  )
}
