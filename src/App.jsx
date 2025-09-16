import { useEffect, useMemo, useRef, useState } from 'react'
import MapView from './components/MapView'
import './styles.css'

import { norm, same } from './utils/normalize'

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// Reverse geocoding (Nominatim) para validar ciudad/estado/pais/codigoPostal desde lat/lon
async function reverseGeocode(lat, lon) {
  const url = new URL('https://nominatim.openstreetmap.org/reverse')
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('lat', String(lat))
  url.searchParams.set('lon', String(lon))
  url.searchParams.set('zoom', '10') // City-level
  url.searchParams.set('addressdetails', '1')
  const res = await fetch(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'react-city-hotel-validator/0.0.2 (contact: youremail@example.com)' }
  })
  if (!res.ok) throw new Error('Nominatim reverse error: ' + res.status)
  const data = await res.json()
  const a = data.address || {}
  return {
    city: a.city || a.town || a.village || a.municipality || a.county || '',
    state: a.state || a.region || '',
    country: a.country || '',
    postcode: a.postcode || ''
  }
}

// CSV export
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

// Llamada a Nominatim para una ciudad -> GeoJSON del polígono
async function fetchCityGeoJSON(city) {
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('q', city)
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('polygon_geojson', '1')
  url.searchParams.set('addressdetails', '0')
  const res = await fetch(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'react-city-hotel-validator/0.0.1 (contact: youremail@example.com)' }
  })
  if (!res.ok) throw new Error('Nominatim error: ' + res.status)
  const data = await res.json()
  const best = data.find(x => ['city','town','village','municipality','administrative','boundary'].includes(x.type)) || data[0]
  if (!best?.geojson) throw new Error('Sin geojson para ' + city)
  return { display_name: best.display_name, geojson: best.geojson }
}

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
  const mapRef = useRef(null)


  const validateHotelsReverse = async () => {
    const out = []
    for (const h of hotels) {
      try {
        await sleep(900) // rate limit
        const rev = await reverseGeocode(h.lat, h.lon)
        const mismatchCity = h.ciudad ? !same(h.ciudad, rev.city) : false
        // intentar extraer estado y país desde 'ciudad' si vienen separados en el JSON
        const providedState = h.estado || h.state || h.State || ''
        const providedCountry = h.pais || h.country || h.Country || ''
        const providedCP = h.codigoPostal || h.cp || h.postalCode || h.Postcode || h.CodigoPostal || ''

        const mismatchState = providedState ? !same(providedState, rev.state) : false
        const mismatchCountry = providedCountry ? !same(providedCountry, rev.country) : false
        const mismatchPostcode = providedCP ? (norm(providedCP) !== norm(rev.postcode)) : false

        out.push({
          ...h,
          reverse: rev,
          mismatchCity,
          mismatchState,
          mismatchCountry,
          mismatchPostcode,
          hasIssue: mismatchCity || mismatchState || mismatchCountry || mismatchPostcode
        })
      } catch (e) {
        out.push({ ...h, reverse: { city:'', state:'', country:'', postcode:'' }, error: e.message, hasIssue: true })
      }
    }
    setValidations(out)
  }


  const validateWithAI = async () => {
    try {
      const body = { hotels: (validations.length ? validations : hotels) }
      const res = await fetch('http://localhost:8787/api/ai-validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      const json = await res.json()
      if (json?.results) setAiResults(json.results)
      else alert('Error AI: ' + JSON.stringify(json))
    } catch (e) {
      alert('AI error: ' + e.message)
    }
  }

  const uniqueCities = useMemo(() => {
    return Array.from(new Set(hotels.map(h => (h.ciudad || '').trim()).filter(Boolean)))
  }, [hotels])

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setRaw(text)
    parseJson(text)
  }

  const parseJson = (text) => {
    try {
      const arr = JSON.parse(text)
      if (!Array.isArray(arr)) throw new Error('El JSON debe ser un array de objetos')
      const norm = arr.map(x => ({
        hotel: x.hotel || x.name || x.Hotel || '',
        direccion: x.direccion || x.address || x.Direccion || '',
        ciudad: x.ciudad || x.city || x.Ciudad || '',
        codigoPostal: x.codigoPostal || x.cp || x.postalCode || x.CodigoPostal || '',
        lat: Number(x.lat ?? x.latitude ?? x.Latitude ?? x.Lat),
        lon: Number(x.lon ?? x.lng ?? x.long ?? x.longitude ?? x.Longitude)
      })).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon) && x.ciudad)
      setHotels(norm)
    } catch (e) {
      alert('JSON inválido: ' + e.message)
    }
  }

  const loadCityPolygons = async () => {
    setLoadingCities(true)
    const out = { ...cityPolygons }
    for (const city of uniqueCities) {
      if (out[city]?.geojson || out[city]?.error) continue
      try {
        await sleep(1000)
        out[city] = await fetchCityGeoJSON(city)
      } catch (e) {
        out[city] = { error: e.message }
      }
      setCityPolygons({ ...out })
    }
    setLoadingCities(false)
  }


  useEffect(() => {
    (async () => {
      let inside = 0, outside = 0, pending = 0
      const { pointInPolygon } = await import('./utils/pointInPolygon.js')
      for (const h of hotels) {
        const city = cityPolygons[h.ciudad]
        if (!city || (!city.geojson && !city.error)) { pending++; continue }
        if (city.geojson) {
          try {
            const ok = pointInPolygon([h.lon, h.lat], city.geojson)
            ok ? inside++ : outside++
          } catch { pending++ }
        } else {
          outside++
        }
      }
      setStats({ total: hotels.length, inside, outside, pending })
    })()
  }, [hotels, cityPolygons])

  useEffect(() => {
    try {
      const text = JSON.stringify(sampleHotels, null, 2)
      setRaw(text)
      parseJson(text)
    } catch (e) { console.error('Sample load error', e) }
  }, [])

  return (
    <div className="app">
      <aside className="sidebar">
        <h1>Validador de Hoteles por Ciudad</h1>
        <p className="hint">Pega tu JSON o sube un archivo. Luego presiona <strong>Descargar contornos</strong> para las ciudades y visualiza en el mapa.</p>
        <div className="controls">
          <input type="file" accept="application/json" onChange={handleFile} />
          <textarea value={raw} onChange={e => setRaw(e.target.value)} placeholder="Pega aquí tu JSON..." />
          <div style={{display:'flex', gap:8}}>
            <button onClick={() => parseJson(raw)}>Cargar JSON</button>
            <button className="secondary" onClick={loadCityPolygons} disabled={!uniqueCities.length || loadingCities}>
              {loadingCities ? 'Cargando ciudades…' : `Descargar contornos (${uniqueCities.length})`}
            </button>
          </div>
          <div style={{display:'flex', gap:8, marginTop:8}}>
            <button onClick={validateHotelsReverse} disabled={!hotels.length}>Validar hoteles (Reverse)</button>
            <button onClick={validateWithAI} disabled={!hotels.length}>Validar con IA (OpenAI)</button>
            <button className="secondary" onClick={() => {
              if (!validations.length) return;
              const rows = (aiResults.length ? aiResults : validations).map(v => ({
                hotel: v.hotel, direccion: v.direccion, ciudad: v.ciudad, estado: v.estado || v.state || '',
                pais: v.pais || v.country || '', codigoPostal: v.codigoPostal || v.postalCode || '',
                lat: v.lat, lon: v.lon,
                rev_city: v.reverse?.city || '', rev_state: v.reverse?.state || '', rev_country: v.reverse?.country || '', rev_postcode: v.reverse?.postcode || '',
                mismatch_city: v.mismatchCity, mismatch_state: v.mismatchState, mismatch_country: v.mismatchCountry, mismatch_postcode: v.mismatchPostcode, issue: v.hasIssue
              }))
              exportCSV(rows)
            }} disabled={!validations.length}>Exportar CSV</button>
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
          <div className="legend">
            <span className="ok"><i></i>Dentro</span>
            <span className="bad"><i></i>Fuera</span>
          </div>
          <div className="list">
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

          <h3 style={{marginTop:12}}>Resultados de validación</h3>
          <div className="list">
            {(onlyIssues ? (aiResults.length ? aiResults.filter(v=>v.ai?.verdict && (v.ai.verdict.city_ok===false || v.ai.verdict.state_ok===false || v.ai.verdict.country_ok===false || v.ai.verdict.postcode_ok===false)) : validations.filter(v=>v.hasIssue)) : (aiResults.length ? aiResults : validations)).map((v, i) => (
              <div className="item" key={i}>
                <h3>{v.hotel}</h3>
                <div style={{fontSize:12}}>
                  <div><strong>Dato:</strong> {v.ciudad || '—'} {v.estado ? ', '+v.estado : ''} {v.pais ? ', '+v.pais : ''} {v.codigoPostal ? ' CP '+v.codigoPostal : ''}</div>
                  <div><strong>Reverse:</strong> {v.reverse?.city || '—'}{v.reverse?.state ? ', '+v.reverse.state : ''}{v.reverse?.country ? ', '+v.reverse.country : ''}{v.reverse?.postcode ? ' CP '+v.reverse.postcode : ''}</div>
                </div>
                <div style={{marginTop:6, display:'flex', gap:6, flexWrap:'wrap'}}>
                  {v.mismatchCity && <span className="badge bad">Ciudad</span>}
                  {v.mismatchState && <span className="badge bad">Estado</span>}
                  {v.mismatchCountry && <span className="badge bad">País</span>}
                  {v.mismatchPostcode && <span className="badge bad">CP</span>}
                  {v.ai?.verdict && (
                    <>
                      {!v.ai.verdict.city_ok && <span className="badge bad">AI Ciudad</span>}
                      {!v.ai.verdict.state_ok && <span className="badge bad">AI Estado</span>}
                      {!v.ai.verdict.country_ok && <span className="badge bad">AI País</span>}
                      {!v.ai.verdict.postcode_ok && <span className="badge bad">AI CP</span>}
                      {v.ai.verdict.city_ok && v.ai.verdict.state_ok && v.ai.verdict.country_ok && v.ai.verdict.postcode_ok && <span className="badge ok">AI OK</span>}
                    </>
                  )}
                  {!v.hasIssue && !v.ai && <span className="badge ok">OK</span>}
                  {v.error && <span className="badge bad">{v.error}</span>}
                </div>
                {v.ai?.reason && <div style={{fontSize:12, marginTop:6}}><em>{v.ai.reason}</em></div>}
              </div>
            ))}
          </div>
        </div>
      </aside>
      <main>
        <MapView hotels={(onlyIssues ? validations.filter(v=>v.hasIssue) : (validations.length? validations: hotels))} cityPolygons={cityPolygons} setMapRef={(m)=> (mapRef.current = m)} />
      </main>
    </div>
  )

  // recalc counters when validations change
useEffect(() => {
  if (!Array.isArray(validations)) return;

  let byPostcode = 0, byRealCity = 0;

  for (const v of validations) {
    const rev = v?.reverse || {};
    const providedCP = String(v?.codigoPostal || v?.postalCode || v?.cp || '').trim();
    const revCP = String(rev?.postcode || '').trim();
    if (providedCP && revCP && providedCP === revCP) byPostcode++;

    const provCity = String(v?.ciudad || '').toLowerCase();
    const revCity = String(rev?.city || '').toLowerCase();
    if (revCity && provCity && (provCity.includes(revCity) || revCity.includes(provCity))) {
      byRealCity++;
    }
  }

  setCounts({ byPostcode, byRealCity });
}, [validations]);


}


