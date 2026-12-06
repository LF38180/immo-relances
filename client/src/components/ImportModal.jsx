import { useState, useRef, useEffect } from 'react'
import Papa from 'papaparse'
import api from '../utils/api'
import toast from 'react-hot-toast'
import { CATEGORIES } from '../utils/constants'
import Modal from './ui/Modal'
import Icon from './ui/Icon'
import { detecterFormat, bienVersContact, categorieModelo, nettoyerNomContact, extraireCivilite } from '../utils/modelo-import'
import { useAuth } from '../hooks/useAuth'

const FIELD_MAP = {
  nom: ['nom', 'name', 'last_name', 'lastname', 'surname'],
  prenom: ['prenom', 'prénom', 'first_name', 'firstname'],
  telephone: ['telephone', 'téléphone', 'tel', 'phone', 'mobile', 'portable', 'tél. port.', 'tel. port.', 'tél port'],
  telephone2: ['telephone2', 'tel2', 'mobile2', 'tél. fixe', 'tel. fixe', 'tél fixe', 'fixe'],
  email: ['email', 'e-mail', 'mail', 'courriel'],
  adresse: ['adresse', 'address', 'rue', 'street'],
  code_postal: ['code_postal', 'cp', 'zip', 'postal_code', 'code postal'],
  ville: ['ville', 'city', 'localite', 'commune'],
  categorie: ['categorie', 'catégorie', 'category', 'type'],
  notes: ['notes', 'note', 'commentaire', 'remarque', 'observation', 'observations'],
  potentiel: ['potentiel', 'score', 'note_contact'],
  source: ['source', 'origine', 'provenance'],
  conseiller: ['conseiller', 'agent', 'négociateur', 'negociateur', 'responsable', 'assigné', 'assigne', 'suivi par'],
  date_estimation: ['date estimation', 'date création', 'date creation', 'date', 'créé le', 'cree le', 'création', 'creation'],
  photo_url: ['photo', 'image', 'url photo', 'lien photo', 'photo_url', 'photo principale'],
  civilite: ['civilite', 'civilité', 'titre', 'qualite', 'qualité'],
}

const FIELD_LABELS = {
  nom: 'Nom', prenom: 'Prénom', telephone: 'Téléphone', telephone2: 'Téléphone 2',
  email: 'E-mail', adresse: 'Adresse', code_postal: 'Code postal', ville: 'Ville',
  categorie: 'Catégorie', notes: 'Notes', potentiel: 'Potentiel',
  source: 'Source', conseiller: 'Conseiller en charge', date_estimation: "Date d'estimation",
  photo_url: 'Photo (URL)', civilite: 'Civilité',
}

function guessMapping(headers) {
  const map = {}
  headers.forEach(h => {
    const hl = h.toLowerCase().trim()
    Object.entries(FIELD_MAP).forEach(([field, aliases]) => {
      if (!map[field] && aliases.some(a => hl === a)) map[field] = h
    })
  })
  headers.forEach(h => {
    const hl = h.toLowerCase().trim()
    Object.entries(FIELD_MAP).forEach(([field, aliases]) => {
      if (!map[field] && aliases.some(a => hl.includes(a))) map[field] = h
    })
  })
  return map
}

export default function ImportModal({ onClose, onImported }) {
  const { user } = useAuth()
  const [step, setStep] = useState(1)
  const [rows, setRows] = useState([])
  const [headers, setHeaders] = useState([])
  const [mapping, setMapping] = useState({})
  const [defaultCategorie, setDefaultCategorie] = useState('prospect_froid')
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState(null)
  const [formatDetecte, setFormatDetecte] = useState('contact')
  const [users, setUsers] = useState([])
  const [assigneA, setAssigneA] = useState('')
  const fileRef = useRef()

  useEffect(() => {
    if (user && (user.role === 'manager' || user.role === 'admin')) {
      api.get('/admin/agents').then(r => { setUsers(r.data); setAssigneA(String(user.id)) }).catch(() => {})
    }
  }, [])

  const appliquerDonnees = (hdrs, data) => {
    const format = detecterFormat(hdrs)
    if (format === 'bien') {
      const contacts = data.map(bienVersContact)
      setRows(contacts)
      setHeaders(Object.keys(contacts[0] || {}))
      const idMap = {}
      Object.keys(contacts[0] || {}).forEach(k => { idMap[k] = k })
      setMapping(idMap)
      setFormatDetecte('bien')
    } else {
      setHeaders(hdrs)
      setRows(data)
      setMapping(guessMapping(hdrs))
      setFormatDetecte('contact')
    }
    setStep(2)
  }

  // Parse UN fichier -> renvoie un tableau de lignes (objets). Lit toutes les feuilles d'un Excel.
  const parseFichier = (file) => new Promise((resolve, reject) => {
    const ext = file.name.split('.').pop().toLowerCase()
    if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
      Papa.parse(file, {
        header: true, skipEmptyLines: true, encoding: 'UTF-8',
        delimitersToGuess: [';', ',', '\t', '|'],
        complete: (res) => resolve(res.data || []),
        error: () => reject(new Error('CSV illisible : ' + file.name)),
      })
    } else if (['xlsx', 'xls', 'ods', 'numbers'].includes(ext)) {
      const reader = new FileReader()
      reader.onload = async (e) => {
        try {
          const XLSX = await import('xlsx')
          const workbook = XLSX.read(e.target.result, { type: 'array' })
          const data = []
          for (const sheetName of workbook.SheetNames) {
            data.push(...XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' }))
          }
          resolve(data)
        } catch { reject(new Error('Tableur illisible : ' + file.name)) }
      }
      reader.onerror = () => reject(new Error('Lecture impossible : ' + file.name))
      reader.readAsArrayBuffer(file)
    } else {
      reject(new Error('Format non supporté : ' + file.name))
    }
  })

  // Gère un OU plusieurs fichiers : concatène toutes leurs lignes en un seul import.
  const handleFiles = async (fileList) => {
    const files = Array.from(fileList || [])
    if (files.length === 0) return
    try {
      const toutes = []
      for (const f of files) {
        const lignes = await parseFichier(f)
        toutes.push(...lignes)
      }
      if (toutes.length === 0) { toast.error('Aucune donnée dans le(s) fichier(s)'); return }
      const hdrSet = new Set()
      toutes.forEach(r => Object.keys(r).forEach(k => hdrSet.add(k)))
      if (files.length > 1) toast.success(`${files.length} fichiers lus — ${toutes.length} lignes`)
      appliquerDonnees([...hdrSet], toutes)
    } catch (err) {
      toast.error(err.message || 'Erreur de lecture')
    }
  }

  const doImport = async () => {
    setImporting(true)
    const contacts = rows.map(row => {
      const c = { categorie: defaultCategorie }
      Object.entries(mapping).forEach(([field, col]) => {
        if (col) c[field] = row[col]
      })
      if (c.categorie && formatDetecte === 'contact' && c.categorie !== defaultCategorie) {
        c.categorie = categorieModelo(c.categorie)
      }
      // Nettoie les titres parasites en tête de nom ("et Mme. GRIS" -> "GRIS"), couples Modelo
      if (formatDetecte === 'contact' && c.nom) {
        if (!c.civilite) {
          const civ = extraireCivilite(c.nom)
          if (civ) c.civilite = civ
        }
        c.nom = nettoyerNomContact(c.nom)
      }
      return c
    })
    try {
      const payload = { contacts }
      if ((user?.role === 'manager' || user?.role === 'admin') && assigneA) payload.assigned_to = assigneA
      // Deux minutes : un gros fichier dépassait les 15 s par défaut, l'écran
      // annonçait une erreur alors que l'import aboutissait, et le relancer
      // doublait les lignes sans téléphone ni email.
      const r = await api.post('/contacts/import', payload, { timeout: 120000 })
      setResult(r.data)
      setStep(3)
      toast.success(`${r.data.importes} contacts importés`)
    } catch (err) {
      toast.error(err.messageLisible || 'Erreur lors de l\'import')
    } finally {
      setImporting(false)
    }
  }

  const footer = (
    <>
      <button onClick={onClose} className="btn-secondary">Fermer</button>
      {step === 2 && (
        <button onClick={doImport} disabled={importing} className="btn-primary">
          {importing ? 'Import en cours…' : `Importer ${rows.length.toLocaleString('fr')} contacts`}
        </button>
      )}
      {step === 3 && <button onClick={onImported} className="btn-primary">Terminer</button>}
    </>
  )

  return (
    <Modal title="Import de contacts" onClose={onClose} footer={footer}>
      {step === 1 && (
        <div className="text-center py-8">
          <Icon name="file-up" size="xl" className="text-quai-navy mx-auto mb-4" />
          <h3 className="text-lg font-display font-medium text-quai-navy mb-2">Sélectionnez vos fichiers</h3>
          <p className="text-sm text-quai-muted mb-2">Formats acceptés :</p>
          <div className="flex flex-wrap gap-2 justify-center mb-4">
            {['.xlsx', '.xls', '.csv', '.ods', '.tsv'].map(f => (
              <span key={f} className="badge bg-quai-navy/10 text-quai-navy border border-quai-navy/20 text-xs font-mono">{f}</span>
            ))}
          </div>
          <p className="text-xs text-quai-muted mb-4">Vous pouvez sélectionner plusieurs fichiers d'un coup (ils seront regroupés). Toutes les feuilles d'un Excel sont importées.</p>
          <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.ods" className="hidden" multiple
            onChange={e => e.target.files.length && handleFiles(e.target.files)} />
          <button onClick={() => fileRef.current.click()} className="btn-primary">Choisir un ou plusieurs fichiers</button>
        </div>
      )}

      {step === 2 && (
        <div>
          <div className="mb-3 text-xs inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-quai-navy/5 text-quai-navy">
            <Icon name="file-check" size="sm" /> Format détecté : {formatDetecte === 'bien' ? 'Export biens Modelo (propriétaires)' : 'Export contacts'}
          </div>
          <div className="mb-4 p-3 bg-quai-navy/5 rounded-lg text-sm text-quai-navy inline-flex items-center gap-2">
            <Icon name="table" size="sm" /> {rows.length.toLocaleString('fr')} lignes détectées. Vérifiez le mapping des colonnes.
          </div>
          <div className="mb-4">
            <label className="block text-sm font-medium text-quai-text mb-1">Catégorie par défaut</label>
            <select className="input w-auto" value={defaultCategorie} onChange={e => setDefaultCategorie(e.target.value)}>
              {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          {(user?.role === 'manager' || user?.role === 'admin') && (
            <div className="mb-4">
              <label className="block text-sm font-medium text-quai-text mb-1">Attribuer les contacts à</label>
              <select className="input w-auto" value={assigneA} onChange={e => setAssigneA(e.target.value)}>
                {users.map(u => <option key={u.id} value={u.id}>{u.prenom} {u.nom}{u.id === user.id ? ' (moi)' : ''}</option>)}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {Object.keys(FIELD_MAP).map(field => (
              <div key={field}>
                <label className="block text-xs font-medium text-quai-muted mb-1">{FIELD_LABELS[field] || field}</label>
                <select className="input" value={mapping[field] || ''} onChange={e => setMapping(m => ({ ...m, [field]: e.target.value || null }))}>
                  <option value="">— Ignorer —</option>
                  {headers.map(h => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
            ))}
          </div>
          {rows.length > 0 && (
            <div className="mt-4">
              <div className="text-xs font-medium text-quai-muted mb-2">Aperçu (3 premières lignes)</div>
              <div className="overflow-x-auto">
                <table className="text-xs border-collapse w-full">
                  <thead>
                    <tr className="bg-quai-light">
                      {Object.entries(mapping).filter(([,v]) => v).map(([f]) => (
                        <th key={f} className="border border-quai-border px-2 py-1 text-left">{FIELD_LABELS[f] || f}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 3).map((row, i) => (
                      <tr key={i}>
                        {Object.entries(mapping).filter(([,v]) => v).map(([f, col]) => (
                          <td key={f} className="border border-quai-border px-2 py-1 max-w-32 truncate">{row[col]}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 3 && result && (
        <div className="text-center py-8">
          <Icon name="check-circle-2" size="xl" className="text-emerald-600 mx-auto mb-4" />
          <h3 className="text-xl font-display font-bold text-quai-navy mb-2">Import terminé</h3>
          <div className="grid grid-cols-2 gap-4 my-4 max-w-xs mx-auto">
            <div className="card text-center">
              <div className="text-2xl font-bold text-emerald-600">{result.importes}</div>
              <div className="text-xs text-quai-muted">Importés</div>
            </div>
            <div className="card text-center">
              <div className="text-2xl font-bold text-red-600">{result.erreurs}</div>
              <div className="text-xs text-quai-muted">Erreurs</div>
            </div>
          </div>
          {result.dans_autre_fichier > 0 && (
            <div className="text-sm text-quai-navy mb-2 font-medium">
              {result.dans_autre_fichier} personne(s) déjà présente(s) dans un autre fichier. La liste est dans Administration › Fichiers.
            </div>
          )}
          {result.fusionnes > 0 && (
            <div className="text-sm text-quai-navy mb-2">{result.fusionnes} contact(s) déjà existant(s) — complété(s) / bien(s) cumulé(s).</div>
          )}
          {result.dates_ignorees > 0 && (
            <div className="text-xs text-quai-muted mt-2 space-y-1">
              <div>{result.dates_ignorees} date(s) d'estimation illisible(s) — ignorée(s).</div>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
