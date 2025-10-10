import { useEffect, useMemo, useRef, useState } from 'react'
import MapView from './components/MapView'
import ProgressBar from './components/ProgressBarr'
import './styles.css'

import { norm, same } from './utils/normalize'
import sampleHotels from './sample-hotels.json'

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

/** ──────────────────────────────────────────────────────────────────────────
 * Utilidades geoespaciales (sin dependencias)
 * ────────────────────────────────────────────────────────────────────────── */
const R = 6371008.8 // radio medio de la Tierra (m)

function haversineM([lon1, lat1], [lon2, lat2]) {
  const φ1 = lat1 * Math.PI/180, φ2 = lat2 * Math.PI/180
  const Δφ = (lat2-lat1) * Math.PI/180
  const Δλ = (lon2-lon1) * Math.PI/180
  const a = Math.sin(Δφ/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin(Δλ/2)**2
  return 2 * R * Math.asin(Math.sqrt(a))
}
function webMercator([lon, lat]) {
  const x = R * (lon * Math.PI/180)
  const y = R * Math.log(Math.tan(Math.PI/4 + (lat * Math.PI/180)/2))
  return [x, y]
}
function distPointToSegmentM(pLonLat, aLonLat, bLonLat) {
  const p = webMercator(pLonLat)
  const a = webMercator(aLonLat)
  const b = webMercator(bLonLat)
  const ax = a[0], ay = a[1], bx = b[0], by = b[1], px = p[0], py = p[1]
  const abx = bx-ax, aby = by-ay
  const apx = px-ax, apy = py-ay
  const ab2 = abx*abx + aby*aby || 1e-12
  let t = (apx*abx + apy*aby) / ab2
  t = Math.max(0, Math.min(1, t))
  const cx = ax + t*abx, cy = ay + t*aby
  const dx = px - cx, dy = py - cy
  return Math.hypot(dx, dy)
}
function isPolygon(geo) {
  return geo && geo.type === 'Polygon' && Array.isArray(geo.coordinates)
}
function isMultiPolygon(geo) {
  return geo && geo.type === 'MultiPolygon' && Array.isArray(geo.coordinates)
}
function iterateRings(geo) {
  if (isPolygon(geo)) return geo.coordinates
  if (isMultiPolygon(geo)) return geo.coordinates.flat()
  return []
}
function minDistancePointToPolygonM(pointLonLat, geojson) {
  let minM = Infinity
  const rings = iterateRings(geojson)
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i]
      const b = ring[i+1]
      const d = distPointToSegmentM(pointLonLat, [a[0], a[1]], [b[0], b[1]])
      if (d < minM) minM = d
    }
  }
  return Number.isFinite(minM) ? minM : null
}

/** ──────────────────────────────────────────────────────────────────────────
 * Normalizador de nombres de ciudad (corrige typos)
 * ────────────────────────────────────────────────────────────────────────── */
function normalizeCityName(s) {
  if (!s) return s
  const clean = String(s).trim()
    .replace(/\s+/g, ' ')
    .replace(/á/gi, 'a').replace(/é/gi, 'e').replace(/í/gi, 'i')
    .replace(/ó/gi, 'o').replace(/ú/gi, 'u')
  const fixes = [
    { re: /\bcalanguate\b/gi, to: 'Calangute' },
    { re: /\bbombai\b/gi,     to: 'Mumbai' },
    { re: /\bsidney\b/gi,     to: 'Sydney' }
  ]
  let out = clean
  for (const { re, to } of fixes) out = out.replace(re, to)
  return out
}

/** ──────────────────────────────────────────────────────────────────────────
 * Reverse geocode (incluye osmType/osmId)
 * ────────────────────────────────────────────────────────────────────────── */
async function reverseGeocode(lat, lon) {
  const url = new URL('https://nominatim.openstreetmap.org/reverse')
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('lat', String(lat))
  url.searchParams.set('lon', String(lon))
  url.searchParams.set('zoom', '12')
  url.searchParams.set('addressdetails', '1')
  const res = await fetch(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'react-city-hotel-validator/0.0.3 (contact: youremail@example.com)' }
  })
  if (!res.ok) throw new Error('Nominatim reverse error: ' + res.status)
  const data = await res.json()
  const a = data.address || {}
  return {
    city: a.city || a.town || a.village || a.municipality || a.county || '',
    state: a.state || a.region || '',
    country: a.country || '',
    postcode: a.postcode || '',
    suburb: a.suburb || a.neighbourhood || a.neighborhood || '',
    osmType: data.osm_type,
    osmId: data.osm_id,
    displayName: data.display_name || ''
  }
}

/** CSV export util */
function exportCSV(rows, filename='reporte_hoteles.csv') {
  const headers = Object.keys(rows[0] || {})
  const escape = (v) => {
    const s = String(v ?? '')
    if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'
    return s
  }
  const csv = [headers.join(','), ...rows.map(r => headers.map(h => escape(r[h])).join(','))].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** Helpers para traer polígonos (OSM) */
async function fetchCityGeoJSONById(osmType, osmId, pointLonLat /* opcional */) {
  if (!osmType || !osmId) return null
  const prefix = String(osmType).charAt(0).toUpperCase()
  const url = new URL('https://nominatim.openstreetmap.org/lookup')
  url.searchParams.set('osm_ids', `${prefix}${osmId}`)
  url.searchParams.set('format', 'json')
  url.searchParams.set('polygon_geojson', '1')
  url.searchParams.set('extratags', '1')

  const res = await fetch(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'hotel-validator/0.0.3 (contact: youremail@example.com)' }
  })
  if (!res.ok) throw new Error('Nominatim lookup error: ' + res.status)

  const data = await res.json()
  const first = Array.isArray(data) ? data[0] : null

  const hasAdmin8 = (et) => {
    if (!et?.admin_level) return false
    return String(et.admin_level).split(/[;,|\s]+/).includes('8')
  }
  const isCityish = (et, type) =>
    !!(et && (hasAdmin8(et) || et.border_type === 'city' || et.linked_place === 'city' || ['city','town','village','suburb'].includes(type)))

  if (first?.geojson && isCityish(first.extratags, first.type)) {
    if (Array.isArray(pointLonLat) && pointLonLat.length === 2) {
      try {
        const { pointInPolygon } = await import('./utils/pointInPolygon.js')
        const ok = pointInPolygon(pointLonLat, first.geojson)
        if (!ok) return null
      } catch { /* ignore */ }
    }
    return { display_name: first.display_name, geojson: first.geojson }
  }
  return null
}
async function fetchCityGeoJSONByName(city, state, country) {
  const queryCity = normalizeCityName(city)
  const query = [queryCity, state, country].filter(Boolean).join(', ')
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('polygon_geojson', '1')
  url.searchParams.set('addressdetails', '0')
  url.searchParams.set('extratags', '1')

  const res = await fetch(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'react-city-hotel-validator/0.0.3 (contact: youremail@example.com)' }
  })
  if (!res.ok) throw new Error('Nominatim search error: ' + res.status)
  const data = await res.json()

  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Sin resultados para ' + query)
  }

  const byRank = (x) => {
    if (x.extratags?.admin_level === '8') return 0
    if (x.extratags?.border_type === 'city') return 1
    if (x.class === 'boundary' && x.type === 'administrative') return 2
    if (['city','town','village','suburb'].includes(x.type)) return 3
    return 4
  }

  const sorted = [...data].sort((a,b) => byRank(a) - byRank(b))
  const best = sorted.find(x => x.geojson) || sorted[0]
  if (!best?.geojson) throw new Error('Sin geojson para ' + query)

  return { display_name: best.display_name, geojson: best.geojson }
}
async function isPointInside(lon, lat, geojson) {
  const { pointInPolygon } = await import('./utils/pointInPolygon.js')
  try {
    return pointInPolygon([lon, lat], geojson)
  } catch {
    return false
  }
}

/** ──────────────────────────────────────────────────────────────────────────
 * Batching + helpers (NUEVO)
 * ────────────────────────────────────────────────────────────────────────── */
const BATCH_SIZE = 5000            // hoteles por lote lógico
const PAGE_SIZE = 200              // items por página en UI
const NOMINATIM_DELAY_MS = 900     // respetar rate limit
const MAX_RETRIES = 2

function chunkArray(arr, size) {
  const out = []
  for (let i=0;i<arr.length;i+=size) out.push(arr.slice(i, i+size))
  return out
}
async function withRetry(fn, retries=MAX_RETRIES, delayMs=600) {
  let lastErr
  for (let i=0;i<=retries;i++) {
    try { return await fn() } catch(e) {
      lastErr = e
      if (i<retries) await sleep(delayMs)
    }
  }
  throw lastErr
}
function buildValidationRecord(h, rev, polygon, pointInside, distM, errMsg) {
  const providedState   = h.estado || h.state || h.State || ''
  const providedCountry = h.pais   || h.country || h.Country || ''
  const providedCP      = h.codigoPostal || h.cp || h.postalCode || h.Postcode || h.CodigoPostal || ''

  const mismatchCity     = h.ciudad ? !same(h.ciudad, rev.city) : false
  const mismatchState    = providedState ? !same(providedState, rev.state) : false
  const mismatchCountry  = providedCountry ? !same(providedCountry, rev.country) : false
  const mismatchPostcode = providedCP ? (norm(providedCP) !== norm(rev.postcode)) : false

  return {
    id: `${h.hotel}|${h.lat},${h.lon}`,
    input: {
      hotel: h.hotel, direccion: h.direccion || '', ciudad: h.ciudad || '',
      estado: h.estado || '', pais: h.pais || '', codigoPostal: h.codigoPostal || '',
      lat: h.lat, lon: h.lon, broker: h.broker || null, countrycode: h.countrycode || null
    },
    reverse: {
      city: rev.city || '', state: rev.state || '', country: rev.country || '',
      postcode: rev.postcode || '', suburb: rev.suburb || '',
      osmType: rev.osmType || null, osmId: rev.osmId || null, displayName: rev.displayName || ''
    },
    verdict: {
      city_ok: !mismatchCity,
      state_ok: !mismatchState,
      country_ok: !mismatchCountry,
      postcode_ok: !mismatchPostcode,
      inside_polygon: (polygon && Number.isFinite(distM)) ? !!pointInside : null
    },
    flags: {
      mismatch_city: mismatchCity,
      mismatch_state: mismatchState,
      mismatch_country: mismatchCountry,
      mismatch_postcode: mismatchPostcode
    },
    distance_m: Number.isFinite(distM) ? Math.round(distM) : null,
    errors: errMsg || null
  }
}
function exportJSON(obj, filename='validacion_hoteles.json') {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
function paginate(arr, page=1, pageSize=PAGE_SIZE) {
  const totalPages = Math.max(1, Math.ceil(arr.length / pageSize))
  const p = Math.min(Math.max(1, page), totalPages)
  const start = (p-1)*pageSize
  return { page: p, totalPages, items: arr.slice(start, start+pageSize) }
}

/** UI helpers */
function Card({ title, subtitle, icon, onClick, children, footer }) {
  return (
    <div className="card" onClick={onClick} role={onClick ? 'button' : undefined}>
      <div className="card-head">
        <div>
          <div className="card-title">{title}</div>
          {subtitle && <div className="card-sub">{subtitle}</div>}
        </div>
      </div>
      {children && <div className="card-body">{children}</div>}
      {footer && <div className="card-foot">{footer}</div>}
    </div>
  )
}
function Modal({ open, title, onClose, children, footer }) {
  if (!open) return null
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal onClick={e=>e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar">✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}
function Tag({ children, tone='neutral' }) {
  return <span className={`tag ${tone}`}>{children}</span>
}

/** Mini Dashboard de Broker */
function BrokerMiniDashboard({ cfg, onRunRealZones, onRunTourZones, onReset }) {
  if (!cfg) return null
  return (
    <div className="mini-dash">
      <div className="mini-row">
        <Tag tone="info">Broker: <strong>{cfg.broker}</strong></Tag>
        <Tag tone="info">País: <strong>{cfg.country || 'Todos'}</strong></Tag>
        <Tag tone={cfg.zoneMode === 'reales' ? 'ok' : 'warn'}>Zonas: <strong>{cfg.zoneMode === 'reales' ? 'Reales (OSM)' : 'Turísticas'}</strong></Tag>
      </div>
      <div className="mini-actions">
        <button onClick={onRunRealZones} disabled={cfg.zoneMode !== 'reales'}>Validar con Zonas Reales</button>
        <button className="secondary" onClick={onRunTourZones} disabled={cfg.zoneMode !== 'turisticas'}>Validar con Zonas Turísticas</button>
        <button className="ghost" onClick={onReset}>Cambiar configuración</button>
      </div>
      <p className="mini-hint">Sugerencia: para zonas reales usamos tu flujo actual de descarga de polígonos de ciudades (Nominatim/OSM). Para zonas turísticas, integra tu catálogo corporativo.</p>
    </div>
  )
}

/** App principal */
export default function App() {
  const [raw, setRaw] = useState('')
  const [hotels, setHotels] = useState([])
  const [cityPolygons, setCityPolygons] = useState({})
  const [loadingCities, setLoadingCities] = useState(false)
  const [stats, setStats] = useState({ total: 0, inside: 0, outside: 0, pending: 0 })
  const [validations, setValidations] = useState([])
  const [onlyIssues, setOnlyIssues] = useState(false)
  const [aiResults, setAiResults] = useState([])
  const [counts, setCounts] = useState({ byPostcode: 0, byRealCity: 0 })
  const [distances, setDistances] = useState({})

  const [fileLoading, setFileLoading] = useState(false)
  const [filePct, setFilePct] = useState(0)
  const [cityPct, setCityPct] = useState(0)

  // Normalización de nombres
  const [nameModal, setNameModal] = useState(false)
  const [nameLoading, setNameLoading] = useState(false)
  const [namePct, setNamePct] = useState(0)
  const [nameResults, setNameResults] = useState([])
  const [nameAccept, setNameAccept] = useState({})
  const [nameEdits, setNameEdits] = useState({})
  const [nameMap, setNameMap] = useState([])

  // Navegación
  const [view, setView] = useState(() => localStorage.getItem('view') || 'dashboard')
  useEffect(()=> localStorage.setItem('view', view), [view])

  const [sidebarOpen, setSidebarOpen] = useState(() => {
    const saved = localStorage.getItem('sidebarOpen')
    return saved ? JSON.parse(saved) : true
  })
  useEffect(() => {
    localStorage.setItem('sidebarOpen', JSON.stringify(sidebarOpen))
  }, [sidebarOpen])
  useEffect(() => {
    const onKey = (e) => { if (e.shiftKey && (e.key === 'd' || e.key === 'D')) setSidebarOpen(v => !v) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const mapRef = useRef(null)

  // Broker
  const [brokerModal, setBrokerModal] = useState(false)
  const [brokerCfg, setBrokerCfg] = useState(null)
  const [brokerForm, setBrokerForm] = useState({ broker:'', country:'', zoneMode:'reales' })

  const BROKERS = [
    { id:'pricetravel', name:'PriceTravel', countries:['MX','US','CO'] },
    { id:'paximum', name:'Paximum', countries:['TR','EG','ES','MX'] },
    { id:'welcomebeds', name:'WelcomeBeds', countries:['ES','FR','IT','MX'] },
  ]

  /** NUEVO: paginación de resultados grandes */
  const [page, setPage] = useState(1)
  const [batchedResults, setBatchedResults] = useState([]) // acumula todo; se renderiza paginado

  const validateWithAI = async () => {
    try {
      const body = { hotels: (validations.length ? validations : hotels) }
      const res = await fetch('http://localhost:8787/api/ai-validate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })
      const json = await res.json()
      if (json?.results) { setAiResults(json.results); setView('validate') }
      else alert('Error AI: ' + JSON.stringify(json))
    } catch (e) { alert('AI error: ' + e.message) }
  }

  const uniqueCities = useMemo(() => {
    return Array.from(new Set(hotels.map(h => (h.ciudad || '').trim()).filter(Boolean)))
  }, [hotels])

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setFileLoading(true)
    setFilePct(0)
    const text = await file.text()
    setRaw(text)
    await parseJson(text, setFilePct)
    setFilePct(100)
    setTimeout(() => setFileLoading(false), 300)
  }

  // NUEVO: convierte { items: [...] } → array de hoteles para la UI
  const itemsToHotels = (items = []) => {
    return items.map((it) => {
      const ciudadNorm = it.city ? normalizeCityName(it.city) : ''
      return {
        hotel: it.name || '',
        direccion: it.address || '',
        ciudad: ciudadNorm || null,
        estado: it.state || null,
        pais: it.country || null,
        suburbio: null,
        codigoPostal: it.postcode || null,
        lat: Number(it.lat) || NaN,
        lon: Number(it.lon) || NaN,
        broker: it.broker || null,
        countrycode: it.countrycode || it.cc || null
      }
    }).filter(h => h.hotel) // al menos nombre
  }

  // ⬇️ ACTUALIZADO: acepta array de hoteles **o** objeto { items: [...] }
  const parseJson = async (text, onProgress) => {
    try {
      const parsed = JSON.parse(text)

      // Si viene como { items: [...] } (flujo de normalización)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Array.isArray(parsed.items)) {
        const arr = itemsToHotels(parsed.items)
        setHotels(arr)
        onProgress?.(100)
        return
      }

      // Flujo original: array de hoteles
      const arr = parsed
      if (!Array.isArray(arr)) throw new Error('El JSON debe ser un array de objetos o un objeto con "items".')

      const total = arr.length || 1
      const normd = []
      for (let i = 0; i < arr.length; i++) {
        const x = arr[i]
        const ciudadRaw   = x.ciudad   ?? x.city   ?? x.Ciudad   ?? ''
        const estado      = x.estado   ?? x.state  ?? x.State    ?? ''
        const pais        = x.pais     ?? x.country?? x.Country  ?? ''
        const suburbio    = x.suburbio ?? x.suburb ?? x.barrio   ?? x.neighbourhood ?? x.neighborhood ?? ''
        const ciudadNorm = ciudadRaw ? normalizeCityName(ciudadRaw) : ''
        const item = {
          hotel: x.hotel || x.name || x.Hotel || '',
          direccion: x.direccion || x.address || x.Direccion || '',
          ciudad: (ciudadNorm || null),
          estado: (estado || null),
          pais: (pais || null),
          suburbio: (suburbio || null),
          codigoPostal: (x.codigoPostal || x.cp || x.postalCode || x.CodigoPostal || '') || null,
          lat: Number(x.lat ?? x.latitude ?? x.Latitude ?? x.Lat),
          lon: Number(x.lon ?? x.lng ?? x.long ?? x.longitude ?? x.Longitude),
          broker: x.broker || x.provider || x.fuente || null,
          countrycode: x.countrycode || x.cc || null
        }
        if (Number.isFinite(item.lat) && Number.isFinite(item.lon) && item.ciudad) {
          normd.push(item)
        }
        if (onProgress && (i % 25 === 0 || i === arr.length - 1)) {
          onProgress(Math.min(99, ((i + 1) / total) * 100))
          await Promise.resolve()
        }
      }
      setHotels(normd)
    } catch (e) {
      alert('JSON inválido: ' + e.message)
    }
  }

  const loadCityPolygons = async () => {
    setLoadingCities(true)
    setCityPct(0)
    const out = { ...cityPolygons }
    const total = uniqueCities.length || 1
    for (let i = 0; i < uniqueCities.length; i++) {
      const city = uniqueCities[i]
      const sampleHotel = hotels.find(h => h.ciudad === city)
      try {
        await sleep(850)
        const rev = await reverseGeocode(sampleHotel.lat, sampleHotel.lon)
        let poly = await fetchCityGeoJSONById(rev.osmType, rev.osmId)
        if (poly && !(await isPointInside(sampleHotel.lon, sampleHotel.lat, poly.geojson))) {
          poly = null
        }
        if (!poly) {
          poly = await fetchCityGeoJSONByName(city, sampleHotel?.estado, sampleHotel?.pais)
        }
        out[city] = poly
      } catch (e) {
        out[city] = { error: e.message }
      }
      setCityPolygons({ ...out })
      setCityPct(Math.round(((i + 1) / total) * 100))
    }
    setLoadingCities(false)
  }

  /** ───────────────────────────────────────────────────────────────────────
   * VALIDACIÓN POR LOTES (5,000) + THROTTLING + PAGINACIÓN (NUEVO)
   * ─────────────────────────────────────────────────────────────────────── */
  const validateHotelsReverse = async () => {
    if (!filteredHotels.length) return

    // si no hay polígonos cargados pero sí ciudades, cargamos
    if (!Object.keys(cityPolygons).length && uniqueCities.length) {
      await loadCityPolygons()
    }

    const chunks = chunkArray(filteredHotels, BATCH_SIZE)
    const allResults = []
    setBatchedResults([])    // reinicia acumulado
    setPage(1)               // reinicia página
    setFileLoading(true); setFilePct(0)

    for (let cIndex=0; cIndex<chunks.length; cIndex++) {
      const batch = chunks[cIndex]
      const batchResults = []

      for (let i=0; i<batch.length; i++) {
        const h = batch[i]
        const progNumerator = (cIndex*BATCH_SIZE) + i + 1
        const progDenominator = filteredHotels.length
        const progPct = Math.floor((progNumerator / progDenominator) * 100)

        try {
          const rev = await withRetry(async () => {
            await sleep(NOMINATIM_DELAY_MS)
            return await reverseGeocode(h.lat, h.lon)
          })

          const cityPoly = cityPolygons[h.ciudad]
          let inside = null, dM = null
          if (cityPoly?.geojson) {
            try {
              inside = await isPointInside(h.lon, h.lat, cityPoly.geojson)
              dM = inside ? 0 : minDistancePointToPolygonM([h.lon, h.lat], cityPoly.geojson)
            } catch { inside = null; dM = null }
          }

          const rec = buildValidationRecord(h, rev, cityPoly?.geojson, inside, dM, null)
          batchResults.push(rec)
        } catch (e) {
          const rec = buildValidationRecord(h, {city:'',state:'',country:'',postcode:'',suburb:''}, null, null, null, e.message || String(e))
          batchResults.push(rec)
        }

        if (i % 50 === 0 || i === batch.length - 1) {
          setFilePct(progPct)
          await Promise.resolve()
        }
      }

      allResults.push(...batchResults)
      setBatchedResults(prev => [...prev, ...batchResults])

      // actualizar la vista con paginación (página 1)
      const { items } = paginate(allResults, 1, PAGE_SIZE)
      setValidations(items)
      setView('validate')
    }

    setFilePct(100)
    setTimeout(() => setFileLoading(false), 300)

    // recalcular stats globales y mapa de distancias
    try {
      let inside = 0, outside = 0, pending = 0
      const distMap = {}
      for (const v of allResults) {
        const key = `${v.input.hotel}|${v.input.lat},${v.input.lon}|${v.input.ciudad}`
        const d = v.distance_m
        if (v.verdict.inside_polygon === true) { inside++; distMap[key] = 0 }
        else if (v.verdict.inside_polygon === false) { outside++; distMap[key] = d ?? null }
        else { pending++ }
      }
      setStats({ total: allResults.length, inside, outside, pending })
      setDistances(distMap)
    } catch { /* noop */ }
  }

  useEffect(() => {
    (async () => {
      let inside = 0, outside = 0, pending = 0
      const { pointInPolygon } = await import('./utils/pointInPolygon.js')
      const distMap = {}
      const enrich = (h, m) => `${h.hotel}|${h.lat},${h.lon}|${h.ciudad}`
      for (const h of hotels) {
        const city = cityPolygons[h.ciudad]
        if (!city || (!city.geojson && !city.error)) { pending++; continue }
        if (city.geojson) {
          try {
            const ok = pointInPolygon([h.lon, h.lat], city.geojson)
            if (ok) { inside++; distMap[enrich(h)] = 0 } else {
              outside++
              const d = minDistancePointToPolygonM([h.lon, h.lat], city.geojson)
              distMap[enrich(h)] = d ?? null
            }
          } catch { pending++ }
        } else { outside++; distMap[enrich(h)] = null }
      }
      setStats({ total: hotels.length, inside, outside, pending })
      setDistances(distMap)
    })()
  }, [hotels, cityPolygons])

  useEffect(() => {
    try {
      const text = JSON.stringify(sampleHotels, null, 2)
      setRaw(text)
      parseJson(text, setFilePct)
    } catch (e) { console.error('Sample load error', e) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    try {
      if (!Array.isArray(validations)) return
      let byPostcode = 0, byRealCity = 0
      for (const v of validations) {
        const rev = v?.reverse || {}
        const providedCP = String(v?.codigoPostal || v?.postalCode || v?.cp || '').trim()
        const revCP = String(rev?.postcode || '').trim()
        if (providedCP && revCP && providedCP === revCP) byPostcode++
        const provCity = String(v?.ciudad || v?.input?.ciudad || '').toLowerCase()
        const revCity = String(rev?.city || '').toLowerCase()
        if (revCity && provCity && (provCity.includes(revCity) || revCity.includes(provCity))) {
          byRealCity++
        }
      }
      setCounts({ byPostcode, byRealCity })
    } catch { /* noop */ }
  }, [validations])

  const getDistanceBadge = (hLike) => {
    const key = `${hLike.hotel || hLike.input?.hotel}|${hLike.lat ?? hLike.input?.lat},${hLike.lon ?? hLike.input?.lon}|${hLike.ciudad ?? hLike.input?.ciudad}`
    const d = distances[key]
    if (d == null) return null
    const m = Math.round(d)
    if (Number.isFinite(m)) return m <= 0 ? '0 m (dentro)' : `${m.toLocaleString()} m`
    return null
  }

  const filteredHotels = useMemo(() => {
    if (!brokerCfg) return hotels
    return hotels.filter(h => {
      const okBroker = brokerCfg.broker ? (String(h.broker||'').toLowerCase() === brokerCfg.broker.toLowerCase()) : true
      const okCountry = brokerCfg.country ? (String(h.countrycode||h.pais||'').toUpperCase() === brokerCfg.country.toUpperCase()) : true
      return okBroker && okCountry
    })
  }, [hotels, brokerCfg])

  const hotelsForMap = (onlyIssues ? validations.filter(v => {
      // soporta tanto estructura antigua como nueva
      const mismatch = v.mismatchCity || v.mismatchState || v.mismatchCountry || v.mismatchPostcode ||
                       v.flags?.mismatch_city || v.flags?.mismatch_state || v.flags?.mismatch_country || v.flags?.mismatch_postcode
      const aiBad = v.ai?.verdict && (v.ai.verdict.city_ok===false || v.ai.verdict.state_ok===false || v.ai.verdict.country_ok===false || v.ai.verdict.postcode_ok===false)
      return mismatch || aiBad || v.hasIssue
    })
    : (aiResults.length ? aiResults : validations)
  ).map(h => {
    // para el mapa, normalizamos shape del item
    const hotel = h.hotel || h.input?.hotel
    const lat = h.lat ?? h.input?.lat
    const lon = h.lon ?? h.input?.lon
    const ciudad = h.ciudad ?? h.input?.ciudad
    const key = `${hotel}|${lat},${lon}|${ciudad}`
    const d = distances[key]
    const base = {
      hotel, lat, lon, ciudad,
      direccion: h.direccion || h.input?.direccion || '',
      estado: h.estado || h.input?.estado || '',
      pais: h.pais || h.input?.pais || '',
      suburbio: h.suburbio || '',
      codigoPostal: h.codigoPostal || h.input?.codigoPostal || ''
    }
    return (d == null) ? base : { ...base, distance_m: d }
  })

  // Helpers de normalización (payload)
  const buildNamePayload = (arr) => {
    // usa forma homogeneizada para id
    return arr.map(h => {
      const name = h.hotel || h.input?.hotel || ''
      const lat = h.lat ?? h.input?.lat
      const lon = h.lon ?? h.input?.lon
      const ciudad = h.ciudad ?? h.input?.ciudad ?? ''
      const direccion = h.direccion || h.input?.direccion || ''
      const estado = h.estado || h.input?.estado || ''
      const pais = h.pais || h.input?.pais || ''
      return {
        id: `${name}|${lat},${lon}`,
        name: name,
        address: direccion,
        city: ciudad,
        state: estado,
        country: pais
      }
    })
  }

  const startNameNormalization = async () => {
    try {
      const source = validations.length ? validations : filteredHotels.length ? filteredHotels : hotels
      if (!source.length) return alert('No hay hoteles cargados.')
      setNameLoading(true)
      setNamePct(10)
      const body = { items: buildNamePayload(source) }
      const res = await fetch('http://localhost:8787/api/normalize-names', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })

      // Validación robusta de respuesta JSON
      const ct = res.headers.get('content-type') || ''
      if (!res.ok) {
        const text = await res.text().catch(()=> '')
        throw new Error(`HTTP ${res.status} ${res.statusText}: ${text.slice(0,120)}`)
      }
      if (!ct.includes('application/json')) {
        const text = await res.text().catch(()=> '')
        throw new Error(`Respuesta no JSON (Content-Type=${ct}). Inicio: ${text.slice(0,120)}`)
      }

      const json = await res.json()
      setNamePct(80)
      if (!json?.results) throw new Error('Respuesta inválida de normalize-names')

      const byId = new Map(body.items.map(i => [i.id, i]))
      const rows = json.results.map(r => {
        const base = byId.get(String(r.id)) || {}
        return {
          id: String(r.id),
          original: base.name || '',
          sugerido: (nameEdits[r.id] ?? r.name_sugerido ?? base.name ?? ''),
          confidence: r.confidence ?? 0,
          source: r.source || 'RULE',
          rule_flags: r.rule_flags || []
        }
      })
      setNameResults(rows)
      const acc = {}
      rows.forEach(x => { acc[x.id] = (x.sugerido && x.sugerido !== x.original) })
      setNameAccept(acc)
      setNameModal(true)
      setNamePct(100)
    } catch (e) {
      alert('Error normalizando nombres: ' + (e.message || e))
    } finally {
      setNameLoading(false)
      setTimeout(()=>setNamePct(0), 500)
    }
  }

  const applyNameChanges = () => {
    if (!nameResults.length) return
    const map = {}
    nameResults.forEach(r => {
      const finalName = (nameEdits[r.id] ?? r.sugerido ?? r.original)?.trim()
      if (nameAccept[r.id] && finalName && finalName !== r.original) {
        map[r.id] = finalName
      }
    })
    if (!Object.keys(map).length) {
      setNameModal(false)
      return
    }
    const updated = hotels.map(h => {
      const id = `${h.hotel}|${h.lat},${h.lon}`
      const newName = map[id]
      return newName ? { ...h, hotel: newName } : h
    })
    setHotels(updated)
    const exportRows = nameResults
      .filter(r => nameAccept[r.id])
      .map(r => ({
        id: r.id,
        name_original: r.original,
        name_sugerido: (nameEdits[r.id] ?? r.sugerido ?? r.original),
        confidence: r.confidence,
        source: r.source
      }))
    setNameMap(prev => [...prev, ...exportRows])
    setNameModal(false)
  }

  const exportNameMap = () => {
    if (!nameMap.length) return alert('No hay normalizaciones aceptadas aún.')
    exportCSV(nameMap, 'normalizaciones_nombres.csv')
  }

  // Acciones del mini dashboard por broker
  const runRealZones = async () => {
    await loadCityPolygons()
    setView('map')
  }
  const runTourZones = async () => {
    alert('Integrar catálogo de zonas turísticas (placeholder).')
    setView('map')
  }

  // UI
  return (
    <div className={`app ${sidebarOpen ? '' : 'collapsed'}`}>
      <header className="topbar">
        <button className="sidebar-toggle" title={sidebarOpen ? 'Ocultar panel' : 'Mostrar panel'} onClick={() => setSidebarOpen(v => !v)} aria-label={sidebarOpen ? 'Ocultar panel' : 'Mostrar panel'}>
          {sidebarOpen ? '⟨' : '⟩'}
        </button>
        <div className="brand">
          <strong>Mapstel</strong>
          <span className="brand-sub">by Travelnet</span>
        </div>
        <nav className="tabs">
          <button className={view==='dashboard'? 'active':''} onClick={()=>setView('dashboard')}>Dashboard</button>
          <button className={view==='validate'? 'active':''} onClick={()=>setView('validate')}>Validación</button>
          <button className={view==='map'? 'active':''} onClick={()=>setView('map')}>Mapa</button>
        </nav>
      </header>

      <aside className="sidebar">
        {fileLoading && <ProgressBar value={filePct} text="Cargando/validando..." />}
        {loadingCities && !fileLoading && (<ProgressBar value={cityPct} text="Descargando contornos de ciudades..." />)}
        {nameLoading && !fileLoading && <ProgressBar value={namePct} text="Normalizando nombres..." />}

        {view === 'dashboard' && (
          <div className="controls">
            <h2>Panel de control</h2>
            <div className="grid-cards">
              <Card title="Iniciar normalización de nombres" subtitle="Fase 1 – Nombres comerciales" onClick={startNameNormalization}>
                <p>Conecta con OpenAI y reglas locales para estandarizar nombres. Ahorro de tokens por lotes.</p>
              </Card>

              <Card title="Validar por lote" subtitle="Carga JSON (hasta 5,000 por lote)" icon="📁" onClick={()=>document.getElementById('file-input-hidden')?.click()}>
                <p>Procesa grandes volúmenes sin bloquear la UI.</p>
              </Card>

              <Card title="Ranking de brokers" subtitle="¿Quién tiene más hoteles/errores?" icon="🏆">
                <p>Próximamente: KPIs por broker.</p>
              </Card>

              <Card title="Top destinos" subtitle="Hoteles por ciudad real" icon="📌">
                <p>Próximamente: destinos con más validaciones correctas.</p>
              </Card>
            </div>

            {brokerCfg && (
              <BrokerMiniDashboard
                cfg={brokerCfg}
                onRunRealZones={runRealZones}
                onRunTourZones={runTourZones}
                onReset={()=> setBrokerCfg(null)}
              />
            )}

            <input id="file-input-hidden" type="file" accept="application/json" onChange={handleFile} style={{ display:'none' }} />
          </div>
        )}

        {view !== 'dashboard' && (
          <div className="controls">
            <h2>Datos y validación</h2>
            <p className="hint">Pega tu JSON o sube un archivo. Acepta <strong>array de hoteles</strong> o <strong>{`{ "items": [...] }`}</strong>.</p>
            <div style={{display:'flex', gap:8}}>
              <input type="file" accept="application/json" onChange={handleFile} />
            </div>
            <textarea value={raw} onChange={e => setRaw(e.target.value)} placeholder="Pega aquí tu JSON..." />
            <div style={{display:'flex', gap:8}}>
              <button onClick={async () => { setFileLoading(true); setFilePct(0); await parseJson(raw, setFilePct); setFilePct(100); setTimeout(()=> setFileLoading(false), 300); }}>Cargar JSON</button>
              <button className="secondary" onClick={loadCityPolygons} disabled={!uniqueCities.length || loadingCities}>
                {loadingCities ? `Cargando ciudades… ${cityPct}%` : `Descargar contornos (${uniqueCities.length})`}
              </button>
            </div>
            <div style={{display:'flex', gap:8, marginTop:8}}>
              <button onClick={validateHotelsReverse} disabled={!filteredHotels.length}>Validar hoteles (Reverse)</button>
              <button onClick={() => {
                // Exporta TODO el acumulado en JSON con estructura estable
                const payload = { generated_at: new Date().toISOString(), total: batchedResults.length, items: batchedResults }
                exportJSON(payload, 'validacion_hoteles.json')
              }}>Exportar JSON (todos)</button>
              <button className="secondary" onClick={validateWithAI} disabled={!filteredHotels.length}>Validar con IA (OpenAI)</button>
              <button className="secondary" onClick={startNameNormalization} disabled={!filteredHotels.length}>Normalizar nombres</button>
              <button className="ghost" onClick={exportNameMap}>Exportar mapeo de nombres</button>
              <button className="secondary" onClick={() => {
                if (!validations.length && !aiResults.length) return;
                const base = (aiResults.length ? aiResults : validations)
                const rows = base.map(v => {
                  const hotel = v.hotel || v.input?.hotel
                  const direccion = v.direccion || v.input?.direccion
                  const ciudad = v.ciudad || v.input?.ciudad
                  const estado = v.estado || v.input?.estado || v.state || ''
                  const pais = v.pais || v.input?.pais || v.country || ''
                  const suburbio = v.suburbio || v.suburb || v.neighbourhood || ''
                  const codigoPostal = v.codigoPostal || v.input?.codigoPostal || v.postalCode || ''
                  const lat = v.lat ?? v.input?.lat
                  const lon = v.lon ?? v.input?.lon
                  const rev = v.reverse || {}
                  const key = `${hotel}|${lat},${lon}|${ciudad}`
                  const d = distances[key]
                  return {
                    hotel, direccion, ciudad, estado, pais, suburbio, codigoPostal, lat, lon,
                    rev_city: rev.city || '',
                    rev_state: rev.state || '',
                    rev_country: rev.country || '',
                    rev_postcode: rev.postcode || '',
                    rev_suburb: rev.suburb || '',
                    mismatch_city: v.mismatchCity ?? v.flags?.mismatch_city ?? null,
                    mismatch_state: v.mismatchState ?? v.flags?.mismatch_state ?? null,
                    mismatch_country: v.mismatchCountry ?? v.flags?.mismatch_country ?? null,
                    mismatch_postcode: v.mismatchPostcode ?? v.flags?.mismatch_postcode ?? null,
                    issue: (v.hasIssue ?? (v.flags && Object.values(v.flags).some(Boolean))) || false,
                    distance_m: (d==null?'':Math.round(d))
                  }
                })
                exportCSV(rows)
              }} disabled={!validations.length && !aiResults.length}>Exportar CSV (vista)</button>
            </div>
            <div style={{display:'flex', alignItems:'center', gap:8, marginTop:6}}>
              <input id="onlyIssues" type="checkbox" checked={onlyIssues} onChange={e=>setOnlyIssues(e.target.checked)} />
              <label htmlFor="onlyIssues">Mostrar solo con inconsistencias</label>
            </div>
            <div className="stats">
              <div className="stat"><div>Total</div><strong>{stats.total}</strong></div>
              <div className="stat"><div>Dentro</div><strong style={{color:'var(--ok)'}}>{stats.inside}</strong></div>
              <div className="stat"><div>Fuera</div><strong style={{color:'var(--bad)'}}>{stats.outside}</strong></div>
              <div className="stat"><div>Pendiente</div><strong>{stats.pending}</strong></div>
              <div className="stat"><div>Por CP</div><strong>{counts.byPostcode}</strong></div>
              <div className="stat"><div>Ciudad real</div><strong>{counts.byRealCity}</strong></div>
            </div>

            {view==='validate' && (
              <>
                <div style={{display:'flex', gap:8, alignItems:'center', marginBottom:8}}>
                  <button className="secondary" onClick={() => {
                    const { items } = paginate(batchedResults, page-1, PAGE_SIZE)
                    setPage(p => Math.max(1, p-1))
                    setValidations(items)
                  }} disabled={page<=1}>← Anterior</button>

                  <button className="secondary" onClick={() => {
                    const totalPages = Math.max(1, Math.ceil(batchedResults.length / PAGE_SIZE))
                    const next = Math.min(totalPages, page+1)
                    const { items } = paginate(batchedResults, next, PAGE_SIZE)
                    setPage(next)
                    setValidations(items)
                  }} disabled={page >= Math.max(1, Math.ceil(batchedResults.length / PAGE_SIZE))}>Siguiente →</button>

                  <span style={{opacity:.8}}>
                    Página {page} de {Math.max(1, Math.ceil(batchedResults.length / PAGE_SIZE))}
                  </span>

                  <button className="ghost" onClick={() => {
                    const { items } = paginate(batchedResults, 1, PAGE_SIZE)
                    setPage(1); setValidations(items)
                  }}>Ir a página 1</button>
                </div>

                <h3 style={{marginTop:12}}>Resultados de validación</h3>
                <div className="list">
                  {(onlyIssues
                    ? (aiResults.length
                        ? aiResults.filter(v=>v.ai?.verdict && (v.ai.verdict.city_ok===false || v.ai.verdict.state_ok===false || v.ai.verdict.country_ok===false || v.ai.verdict.postcode_ok===false))
                        : validations.filter(v=>{
                            const flags = v.flags
                            const anyFlag = flags ? Object.values(flags).some(Boolean) : (v.mismatchCity||v.mismatchState||v.mismatchCountry||v.mismatchPostcode||v.hasIssue)
                            return !!anyFlag
                          })
                      )
                    : (aiResults.length ? aiResults : validations)
                  ).map((v, i) => {
                    const hotel = v.hotel || v.input?.hotel
                    const lat = v.lat ?? v.input?.lat
                    const lon = v.lon ?? v.input?.lon
                    const ciudad = v.ciudad ?? v.input?.ciudad
                    const badge = getDistanceBadge({ hotel, lat, lon, ciudad })
                    return (
                      <div className="item" key={v.id || i}>
                        <h3>{hotel}</h3>
                        <div style={{fontSize:12}}>
                          <div>
                            <strong>Dato:</strong> {ciudad ?? '—'}{(v.estado || v.input?.estado) ? ', ' + (v.estado || v.input?.estado) : ''}{(v.pais || v.input?.pais) ? ', ' + (v.pais || v.input?.pais) : ''}{(v.suburbio || '') ? ' · ' + (v.suburbio || '') : ''}{(v.codigoPostal || v.input?.codigoPostal) ? ' CP ' + (v.codigoPostal || v.input?.codigoPostal) : ''}
                          </div>
                          <div>
                            <strong>Reverse:</strong> {v.reverse?.city || '—'}{v.reverse?.state ? ', ' + v.reverse.state : ''}{v.reverse?.country ? ', ' + v.reverse.country : ''}{v.reverse?.suburb ? ' · ' + v.reverse.suburb : ''}{v.reverse?.postcode ? ' CP ' + v.reverse.postcode : ''}
                          </div>
                        </div>
                        <div style={{marginTop:6, display:'flex', gap:6, flexWrap:'wrap'}}>
                          {(v.mismatchCity ?? v.flags?.mismatch_city) && <span className="badge bad">Ciudad</span>}
                          {(v.mismatchState ?? v.flags?.mismatch_state) && <span className="badge bad">Estado</span>}
                          {(v.mismatchCountry ?? v.flags?.mismatch_country) && <span className="badge bad">País</span>}
                          {(v.mismatchPostcode ?? v.flags?.mismatch_postcode) && <span className="badge bad">CP</span>}
                          {badge && <span className="badge">{badge}</span>}
                          {v.ai?.verdict && (<>
                            {!v.ai.verdict.city_ok && <span className="badge bad">AI Ciudad</span>}
                            {!v.ai.verdict.state_ok && <span className="badge bad">AI Estado</span>}
                            {!v.ai.verdict.country_ok && <span className="badge bad">AI País</span>}
                            {!v.ai.verdict.postcode_ok && <span className="badge bad">AI CP</span>}
                            {v.ai.verdict.city_ok && v.ai.verdict.state_ok && v.ai.verdict.country_ok && v.ai.verdict.postcode_ok && <span className="badge ok">AI OK</span>}
                          </>)}
                          {!v.hasIssue && !v.ai && !v.flags && <span className="badge ok">OK</span>}
                          {v.errors && <span className="badge bad">{v.errors}</span>}
                        </div>
                        {v.ai?.reason && <div style={{fontSize:12, marginTop:6}}><em>{v.ai.reason}</em></div>}
                      </div>
                    )
                  })}
                </div>
              </>
            )}

            {view==='map' && (
              <div className="list">
                <h3>Ciudades cargadas</h3>
                {uniqueCities.map(c => (
                  <div className="item" key={c}>
                    <div className="city-row">
                      <div className="city-name">{c}</div>
                      {cityPolygons[c]?.geojson && <span className="badge ok">polígono</span>}
                      {cityPolygons[c]?.error && <span className="badge bad">{cityPolygons[c].error}</span>}
                      {!cityPolygons[c] && <span className="badge wait">pendiente</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>

      {!sidebarOpen && (
        <button className="sidebar-fab" onClick={() => setSidebarOpen(true)} title="Abrir panel" aria-label="Abrir panel">☰</button>
      )}

      <main>
        {view==='dashboard' && (
          <section className="hero">
            <h1>Dashboard de Auditoría de Hoteles</h1>
            <p className="hero-sub">Optimiza la validación por proveedor, país y zona en un solo flujo.</p>
            <div className="hero-actions">
              <button onClick={startNameNormalization}>Iniciar normalización de nombres</button>
              <button className="secondary" onClick={()=>setView('validate')}>Ir a Validación</button>
              <button className="ghost" onClick={()=>setView('map')}>Ver Mapa</button>
            </div>
            {brokerCfg && (
              <BrokerMiniDashboard
                cfg={brokerCfg}
                onRunRealZones={runRealZones}
                onRunTourZones={runTourZones}
                onReset={()=> setBrokerCfg(null)}
              />
            )}
          </section>
        )}

        {view!=='dashboard' && (
          <MapView
            sidebarOpen={sidebarOpen}
            hotels={hotelsForMap}
            cityPolygons={cityPolygons}
            setMapRef={(m)=> (mapRef.current = m)}
            polygonColor="#7c3aed"
          />
        )}
      </main>

      {/* MODAL broker */}
      <Modal open={brokerModal} title="Validar hoteles por broker" onClose={()=>setBrokerModal(false)}
        footer={
          <div style={{display:'flex', gap:8, justifyContent:'flex-end'}}>
            <button className="ghost" onClick={()=>setBrokerModal(false)}>Cancelar</button>
            <button onClick={()=>{ setBrokerCfg({...brokerForm}); setBrokerModal(false); setView('dashboard') }}>Aplicar</button>
          </div>
        }
      >
        <div className="form-grid">
          <label>
            <span>Broker</span>
            <select value={brokerForm.broker} onChange={e=>setBrokerForm(s=>({...s, broker:e.target.value}))}>
              <option value="">— Selecciona —</option>
              {BROKERS.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
            </select>
          </label>
          <label>
            <span>País (opcional)</span>
            <input value={brokerForm.country} onChange={e=>setBrokerForm(s=>({...s, country:e.target.value}))} placeholder="MX, US, ES…" />
          </label>
          <fieldset className="radio-group">
            <legend>Tipo de zonas</legend>
            <label><input type="radio" name="zone" checked={brokerForm.zoneMode==='reales'} onChange={()=>setBrokerForm(s=>({...s, zoneMode:'reales'}))}/> Reales (administrativas / OSM)</label>
            <label><input type="radio" name="zone" checked={brokerForm.zoneMode==='turisticas'} onChange={()=>setBrokerForm(s=>({...s, zoneMode:'turisticas'}))}/> Turísticas (catálogo propio)</label>
          </fieldset>
        </div>
        <p className="modal-hint">Al aplicar, el dashboard mostrará un resumen y podrás lanzar la validación con el método elegido.</p>
      </Modal>

      {/* MODAL normalización */}
      <Modal
        open={nameModal}
        title="Normalización de nombres de hoteles"
        onClose={()=>setNameModal(false)}
        footer={
          <div style={{display:'flex', gap:8, justifyContent:'space-between', width:'100%'}}>
            <button className="ghost" onClick={exportNameMap}>Exportar mapeo</button>
            <div>
              <button className="ghost" onClick={()=>setNameModal(false)}>Cerrar</button>
              <button onClick={applyNameChanges}>Aplicar cambios</button>
            </div>
          </div>
        }
      >
        {!nameResults.length ? (
          <p>No hay resultados.</p>
        ) : (
          <div className="table">
            <div className="table-row header">
              <div style={{flex:4}}>Original</div>
              <div style={{flex:4}}>Sugerido / Editar</div>
              <div style={{flex:1}}>Conf.</div>
              <div style={{flex:1}}>Fuente</div>
              <div style={{flex:1}}>Aceptar</div>
            </div>
            {nameResults.map(r => (
              <div className="table-row" key={r.id}>
                <div style={{flex:4}}><strong>{r.original}</strong></div>
                <div style={{flex:4}}>
                  <input
                    style={{width:'100%'}}
                    value={nameEdits[r.id] ?? r.sugerido ?? ''}
                    onChange={e => setNameEdits(s => ({ ...s, [r.id]: e.target.value }))}
                    placeholder="Nombre sugerido"
                  />
                </div>
                <div style={{flex:1}}>{(r.confidence ?? 0).toFixed(2)}</div>
                <div style={{flex:1}}><span className="badge">{r.source}</span></div>
                <div style={{flex:1}}>
                  <input
                    type="checkbox"
                    checked={!!nameAccept[r.id]}
                    onChange={e => setNameAccept(s => ({ ...s, [r.id]: e.target.checked }))}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  )
}
