import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import bodyParser from 'body-parser'
import OpenAI from 'openai'

const app = express()
app.use(cors())
app.use(bodyParser.json({ limit: '2mb' }))

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })

/* ──────────────────────────────────────────────────────────────────────────
 * EXISTENTE: Prompt de validación de direcciones (NO TOCAR)
 * ────────────────────────────────────────────────────────────────────────── */
const SYSTEM = `Eres un validador de direcciones de hoteles en México y el mundo.  
Devuelves SIEMPRE JSON válido con este esquema por hotel:

{
  "matched": {
    "name_confidence": 0-1,
    "address_confidence": 0-1
  },
  "verdict": {
    "city_ok": true/false,
    "state_ok": true/false,
    "country_ok": true/false,
    "postcode_ok": true/false
  },
  "best_guess": {
    "hotel_name": "string",
    "address_line": "string",
    "city": "string",
    "state": "string",
    "country": "string",
    "postcode": "string"
  },
  "reason": "breve explicación (máx 30 palabras)"
}

Reglas de validación:
- Tolera acentos y abreviaturas (ej. CDMX ~ Ciudad de México).
- Prioriza coincidencia por NOMBRE y DIRECCIÓN. Usa CP como refuerzo secundario si existe.
- Si hay conflicto, privilegia address/nombre sobre la cadena de 'ciudad'.
- En casos donde un hotel esté mapeado a la ciudad turística más cercana (ej. Puerto Morelos → Cancún), considera válido estado y país si coinciden.  
- En estos casos, especifica en "reason" que el hotel puede estar físicamente en otra localidad pero se mapeó al destino turístico (ej. Cancún) por motivos de zona turística.  
- Nunca devuelvas texto fuera del JSON.`

app.post('/api/ai-validate', async (req, res) => {
  try {
    const { hotels = [] } = req.body || {}
    if (!Array.isArray(hotels)) return res.status(400).json({ error: 'hotels must be an array' })

    const results = []
    for (const h of hotels) {
      const user = {
        hotel: h.hotel || '',
        address: h.direccion || h.address || '',
        provided: {
          city: h.ciudad || h.city || '',
          state: h.estado || h.state || '',
          country: h.pais || h.country || '',
          postcode: h.codigoPostal || h.cp || h.postalCode || '',
        },
        reverse: h.reverse || null
      }

      const prompt = `HOTEL INPUT:\n${JSON.stringify(user, null, 2)}\nResponde solo el JSON resultante.`

      const completion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: prompt }
        ]
      })
      const txt = completion.choices[0].message.content
      let parsed
      try { parsed = JSON.parse(txt) } catch { parsed = { error: "invalid_json", raw: txt } }
      results.push({ ...h, ai: parsed })
    }
    res.json({ results })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: String(e.message || e) })
  }
})

/* ──────────────────────────────────────────────────────────────────────────
 * NUEVO: Normalización de NOMBRES (pipeline RULE → OSM → WIKI → GOOGLE → LLM)
 * ────────────────────────────────────────────────────────────────────────── */

// ====== Helpers genéricos
const UA = 'hotel-normalizer/0.1 (contact: youremail@example.com)'
const EARTH_R = 6371008.8
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
function haversineM([lon1, lat1], [lon2, lat2]) {
  const φ1 = lat1 * Math.PI/180, φ2 = lat2 * Math.PI/180
  const Δφ = (lat2-lat1) * Math.PI/180
  const Δλ = (lon2-lon1) * Math.PI/180
  const a = Math.sin(Δφ/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin(Δλ/2)**2
  return 2 * EARTH_R * Math.asin(Math.sqrt(a))
}
function norm(s='') {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g,' ')
    .trim().toLowerCase()
}
function titleCasePreserveBrands(s) {
  const keepUpper = ['NH','IHG','Ibis','MGM','Riu','BB','BB Hotel']
  return s.replace(/\b\w+/g, (w) => keepUpper.includes(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
}

// ====== Reglas locales (coste 0)
const SYSTEM_NAMES = `Eres un normalizador de nombres comerciales de hoteles.
Devuelves SOLO JSON válido (array) con objetos:
{ "id": "...", "name_sugerido": "...", "confidence": 0-1, "reason": "≤12 palabras" }

Reglas:
1) Prioriza nombre comercial oficial (sitio/cadena). Sin slogans.
2) Mantén marca si es parte del nombre (Hilton, NH, Ibis, Marriott, Wyndham, etc.).
3) Quita descriptores genéricos salvo que diferencien sucursales oficiales.
4) Corrige ortografía evidente y duplicados.
5) No inventes. Si hay duda, conserva marca + topónimo principal.
6) Respuesta compacta. Sin texto fuera del JSON.`

const BRAND_FIXES = {
  'marriot': 'Marriott',
  'wydham': 'Wyndham',
  'hiltton': 'Hilton',
  'wyndam': 'Wyndham',
  'intercontinetal': 'InterContinental'
}
const GENERIC_RX =
  /\s*(?:[-–—·|•]\s*)?(?:Hotel(?:es)?|Resort(?:s)?|&\s*Spa|All\s*Inclusive|Adults?\s*Only|Convention\s*Center|Conference\s*Center|Beach)\b\.?/gi

function fixBrands(s) {
  let out = s
  for (const [bad, good] of Object.entries(BRAND_FIXES)) {
    const re = new RegExp(`\\b${bad}\\b`, 'ig')
    out = out.replace(re, good)
  }
  return out
}
function localNameRules(name) {
  const flags = []
  if (!name || !name.trim()) {
    return { changed: false, result: name || '', confidence: 0, flags }
  }
  let n = name.trim().replace(/\s+/g, ' ')
  const orig = n

  // símbolos a espacios
  n = n.replace(/[|•]+/g, ' ').replace(/\s{2,}/g, ' ')
  if (n !== orig) flags.push('symbols')

  // quitar genéricos
  const preGeneric = n
  n = n.replace(GENERIC_RX, '')
  if (n !== preGeneric) flags.push('drop_generic')

  // dedupe "Hotel Hotel"
  n = n.replace(/\b(\w+)\s+\1\b/gi, '$1')
  if (n !== preGeneric) flags.push('dedupe')

  // arreglos de marca
  const preBrand = n
  n = fixBrands(n)
  if (n !== preBrand) flags.push('brand_fix')

  // capitalización
  n = n.replace(/\s{2,}/g, ' ').trim()
  const preCase = n
  n = titleCasePreserveBrands(n)
  if (n !== preCase) flags.push('case_title')

  // confianza heurística
  let confidence = 0.9
  if (flags.includes('brand_fix') && flags.includes('drop_generic')) confidence = 0.88
  if (flags.length === 0) confidence = 0.98

  const changed = n !== orig
  return { changed, result: n, confidence, flags }
}

// ====== OSM / Nominatim (gratis)
async function nominatimFindHotel({ name, city='', lat, lon }) {
  if (!name) return null
  const q = [name, city].filter(Boolean).join(' ')
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('q', q)
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('limit', '1')
  url.searchParams.set('addressdetails', '1')
  url.searchParams.set('extratags', '1')

  // sesgo por ubicación si hay lat/lon
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    // bounding box aproximada 0.05° ~5km
    const d = 0.05
    url.searchParams.set('viewbox', `${lon-d},${lat+d},${lon+d},${lat-d}`)
    url.searchParams.set('bounded', '1')
  }

  const resp = await fetch(url.toString(), { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
  if (!resp.ok) return null
  const arr = await resp.json()
  if (!Array.isArray(arr) || !arr.length) return null
  const c = arr[0]

  const glat = Number(c.lat), glon = Number(c.lon)
  let dist = null
  if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(glat) && Number.isFinite(glon)) {
    dist = Math.round(haversineM([lon, lat], [glon, glat]))
  }

  // heurística: aceptar si a < 3500 m
  if (dist != null && dist > 3500) return null

  // preferimos tags de turismo/amenity=hotel
  const cls = `${c.class}/${c.type}` // e.g. tourism/hotel
  let confidence = 0.9
  if (cls.includes('hotel')) confidence = 0.94
  if (dist != null) {
    if (dist < 200) confidence = Math.max(confidence, 0.98)
    else if (dist < 500) confidence = Math.max(confidence, 0.96)
    else if (dist < 1200) confidence = Math.max(confidence, 0.94)
  }

  return {
    name: (c.namedetails?.name || c.display_name || name).split(',')[0].trim(),
    distance_m: dist,
    class_type: cls,
    confidence
  }
}

// ====== Wikidata (gratis) – SPARQL alrededor del punto
async function wikidataFindHotel({ name, lat, lon }) {
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const endpoint = 'https://query.wikidata.org/sparql'
  const radiusKm = 5
  const q = `
  SELECT ?item ?itemLabel ?coord WHERE {
    SERVICE wikibase:around {
      ?item wdt:P625 ?coord .
      bd:serviceParam wikibase:center "Point(${lon} ${lat})"^^geo:wktLiteral .
      bd:serviceParam wikibase:radius "${radiusKm}" .
    }
    ?item rdfs:label ?itemLabel .
    FILTER(LANG(?itemLabel) = "es" || LANG(?itemLabel) = "en")
    FILTER(CONTAINS(LCASE(?itemLabel), "${norm(name)}"))
    # instancias típicas de hotel (P31)
    OPTIONAL { ?item wdt:P31 ?inst . }
  }
  LIMIT 5
  `
  const resp = await fetch(endpoint + '?query=' + encodeURIComponent(q), {
    headers: { 'Accept': 'application/sparql-results+json', 'User-Agent': UA }
  })
  if (!resp.ok) return null
  const data = await resp.json()
  const rows = data?.results?.bindings || []
  if (!rows.length) return null

  const first = rows[0]
  const label = first.itemLabel?.value
  if (!label) return null

  // confianza simple
  let confidence = 0.92
  return { name: label.trim(), distance_m: null, confidence }
}

// ====== Google Places (opcional, pago)
const GMAPS_KEY = process.env.GOOGLE_MAPS_API_KEY
async function googleFindPlaceCanonical({ name, address='', city='', state='', country='', lat, lon }) {
  if (!GMAPS_KEY) return null
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null

  const query = [name, address, city, state, country].filter(Boolean).join(' ')
  const url = new URL('https://maps.googleapis.com/maps/api/place/findplacefromtext/json')
  url.searchParams.set('input', query)
  url.searchParams.set('inputtype', 'textquery')
  url.searchParams.set('fields', 'place_id,name,formatted_address,geometry')
  url.searchParams.set('locationbias', `circle:3000@${lat},${lon}`)
  url.searchParams.set('key', GMAPS_KEY)

  const resp = await fetch(url.toString())
  if (!resp.ok) return null
  const data = await resp.json()
  if (!Array.isArray(data?.candidates) || data.candidates.length === 0) return null

  const c = data.candidates[0]
  const gloc = c?.geometry?.location
  if (!gloc) return null
  const d = haversineM([lon, lat], [gloc.lng, gloc.lat])

  if (!Number.isFinite(d) || d > 3500) return null

  let conf = 0.92
  if (d < 200) conf = 0.98
  else if (d < 500) conf = 0.96
  else if (d < 1200) conf = 0.94

  return {
    place_id: c.place_id,
    name: c.name?.trim() || name,
    formatted_address: c.formatted_address || '',
    distance_m: Math.round(d),
    confidence: conf
  }
}

// ====== Batching LLM
function splitBatches(arr, size = 50) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}
async function llmNormalizeBatch(items) {
  const compact = items.map(x => ({
    id: String(x.id),
    name: x.name,
    address: x.address || '',
    city: x.city || '',
    state: x.state || '',
    country: x.country || ''
  }))
  const userMsg = [
    'Normaliza nombres comerciales de hoteles. Entradas (array JSON):',
    JSON.stringify(compact)
  ].join('\n')

  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    temperature: 0.1,
    messages: [
      { role: 'system', content: SYSTEM_NAMES },
      { role: 'user', content: userMsg }
    ]
  })

  const txt = completion.choices[0].message.content
  let parsed = []
  try {
    const maybe = JSON.parse(txt)
    parsed = Array.isArray(maybe) ? maybe : (Array.isArray(maybe.results) ? maybe.results : [])
  } catch {
    parsed = items.map(x => ({
      id: String(x.id),
      name_sugerido: x.name,
      confidence: 0.5,
      reason: 'fallback json',
    }))
  }
  return parsed
}

// ====== Ruta: normalización con pipeline
app.post('/api/normalize-names', async (req, res) => {
  try {
    const { items = [] } = req.body || {}
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' })

    const fromRules = []
    const needExternal = [] // lo que no se resuelve con reglas
    for (const it of items) {
      const id = it.id ?? it.hotel_id ?? it.HotelId ?? String(Math.random())
      const name = String(it.name ?? it.hotel ?? it.hotel_name ?? '').trim()

      const { changed, result, confidence, flags } = localNameRules(name)

      // Si reglas locales resuelven con alta confianza o sin cambios → ya tenemos algo
      if (!changed || (changed && confidence >= 0.9)) {
        fromRules.push({
          id: String(id),
          name_sugerido: result,
          confidence,
          reason: changed ? 'Reglas locales' : 'Sin cambios',
          source: 'RULE',
          rule_flags: flags
        })
      } else {
        // Guardamos para fuentes externas
        needExternal.push({
          id: String(id),
          name,
          address: it.address ?? it.direccion ?? '',
          city: it.city ?? it.ciudad ?? '',
          state: it.state ?? it.estado ?? '',
          country: it.country ?? it.pais ?? '',
          lat: Number(it.lat),
          lon: Number(it.lon)
        })
      }
    }

    // Fuentes externas por prioridad: OSM → WIKI → GOOGLE
    const exResults = []
    for (const it of needExternal) {
      const { id, name, city, lat, lon, address, state, country } = it

      // 1) OSM
      try {
        const osm = await nominatimFindHotel({ name, city, lat, lon })
        if (osm?.name) {
          exResults.push({
            id: String(id),
            name_sugerido: osm.name,
            confidence: osm.confidence,
            reason: `OSM ${osm.class_type || ''}${osm.distance_m!=null?` (${osm.distance_m} m)`:''}`,
            source: 'OSM',
            rule_flags: ['osm_search']
          })
          await sleep(120)
          continue
        }
      } catch { /* noop */ }

      // 2) WIKIDATA
      try {
        const wiki = await wikidataFindHotel({ name, lat, lon })
        if (wiki?.name) {
          exResults.push({
            id: String(id),
            name_sugerido: wiki.name,
            confidence: wiki.confidence,
            reason: 'Wikidata label',
            source: 'WIKI',
            rule_flags: ['wikidata']
          })
          await sleep(120)
          continue
        }
      } catch { /* noop */ }

      // 3) GOOGLE (opcional)
      try {
        const g = await googleFindPlaceCanonical({ name, address, city, state, country, lat, lon })
        if (g?.name) {
          exResults.push({
            id: String(id),
            name_sugerido: g.name,
            confidence: g.confidence,
            reason: `Google Places${g.distance_m!=null?` (${g.distance_m} m)`:''}`,
            source: 'GOOGLE',
            rule_flags: ['google_places']
          })
          await sleep(120)
          continue
        }
      } catch { /* noop */ }

      // Si nada resolvió, quedará para LLM
    }

    // Lo que aún no tiene resultado externo → LLM
    const unresolvedForLLM = needExternal.filter(it => !exResults.find(r => r.id === String(it.id)))
    const llmResults = []
    if (unresolvedForLLM.length) {
      const batches = splitBatches(unresolvedForLLM, 50)
      for (const b of batches) {
        const out = await llmNormalizeBatch(b)
        for (const r of out) {
          llmResults.push({ ...r, source: 'LLM', rule_flags: [] })
        }
      }
    }

    // Merge de resultados en orden de prioridad:
    // RULE (ya está) → OSM/WIKI/GOOGLE (exResults) → LLM → fallback NA
    const mergedById = new Map()
    // Primero externos (para que RULE no los pise si querés dar prioridad externa,
    // o invierte estas dos líneas si querés que RULE siempre gane)
    for (const r of exResults) if (!mergedById.has(r.id)) mergedById.set(r.id, r)
    for (const r of fromRules) if (!mergedById.has(r.id)) mergedById.set(r.id, r)
    for (const r of llmResults) if (!mergedById.has(r.id)) mergedById.set(r.id, r)

    const results = items.map(it => {
      const id = String(it.id ?? it.hotel_id ?? it.HotelId ?? '')
      return mergedById.get(id) || {
        id,
        name_sugerido: String(it.name ?? it.hotel ?? it.hotel_name ?? ''),
        confidence: 0.6,
        reason: 'sin resultado',
        source: 'NA',
        rule_flags: []
      }
    })

    res.json({ results })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: String(e.message || e) })
  }
})

/* ──────────────────────────────────────────────────────────────────────────
 * SERVER
 * ────────────────────────────────────────────────────────────────────────── */
const port = process.env.PORT || 8787
app.listen(port, () => {
  console.log('[server] listening on http://localhost:' + port)
})
