import { createContext, useContext, useState, useEffect } from 'react'
import api, { adresseSuite } from '../utils/api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem('user')) } catch { return null }
  })
  const [loading, setLoading] = useState(false)

  const login = async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password })
    try { sessionStorage.removeItem('bloc-courant') } catch { /* rien */ }
    // Connexion directe, par la page d'ici : on n'est pas entré par ImmoLaSuite.
    try { localStorage.removeItem('par-suite') } catch { /* rien */ }
    localStorage.setItem('token', data.token)
    localStorage.setItem('user', JSON.stringify(data.user))
    setUser(data.user)
    return data.user
  }

  const logout = () => {
    try { sessionStorage.removeItem('bloc-courant') } catch { /* rien */ }
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    setUser(null)
    // Entré par ImmoLaSuite : se déconnecter d'ici ferme aussi ImmoLaSuite.
    let parSuite = false
    try { parSuite = localStorage.getItem('par-suite') === '1' } catch { /* rien */ }
    if (parSuite) adresseSuite().then(u => {
      if (!u) return
      try { localStorage.removeItem('par-suite') } catch { /* rien */ }
      window.location.assign(u + '/?sortir=1')
    })
  }

  // Met à jour le user courant (état + localStorage) — ex. après changement de mot de passe.
  const updateUser = (patch) => {
    setUser(prev => {
      const next = { ...prev, ...patch }
      localStorage.setItem('user', JSON.stringify(next))
      return next
    })
  }

  return (
    <AuthContext.Provider value={{ user, login, logout, updateUser, loading }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
