import { MapContainer, TileLayer, Marker, Popup, Polygon, Polyline } from 'react-leaflet'
import L from 'leaflet'
import { useEffect, useMemo, useRef, useState } from 'react'
import { pointInPolygon } from '../utils/pointInPolygon'

// -------- util: anillo exterior del GeoJSON -> array [lat,lng] ----------
function getOuterRingLatLngs(geo) {
  try {
    if (!geo || !geo.coordinates) return null
    if (geo.type === 'Polygon') {
      const rings = geo.coordinates
      if (!Array.isArray(rings) || !Array.isArray(rings[0])) return null
      return rings[0].map(([x, y]) => [y, x])
    }
    if (geo.type === 'MultiPolygon') {
      const polys = geo.coordinates
      if (!Array.isArray(polys)) return null
      for (const poly of polys) {
        if (Array.isArray(poly) && Array.isArray(poly[0])) {
          const ring = poly[0]
          if (Array.isArray(ring)) return ring.map(([x, y]) => [y, x])
        }
      }
    }
    return null
  } catch { return null }
}

// -------- util: distancias ----------
const toRad = (d) => d * Math.PI / 180
function haversineKM([lat1, lon1], [lat2, lon2]) {
  const R = 6371
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2
  return 2 * R * Math.asin(Math.sqrt(a))
}
// distancia punto→segmento (aprox. plano, suficiente a escala ciudad)
function closestPointOnSegment(p, a, b) {
  const [px, py] = [p[1], p[0]]
  const [ax, ay] = [a[1], a[0]]
  const [bx, by] = [b[1], b[0]]
  const abx = bx - ax, aby = by - ay
  const apx = px - ax, apy = py - ay
  const ab2 = abx*abx + aby*aby || 1e-12
  let t = (apx*abx + apy*aby) / ab2
  t = Math.max(0, Math.min(1, t))
  const x = ax + t*abx, y = ay + t*aby
  return [y, x] // [lat,lng]
}
function nearestPointToRing(point, ring) {
  if (!ring || ring.length < 2) return null
  let best = ring[0], bestD = Infinity
  for (let i=0; i<ring.length-1; i++) {
    const cand = closestPointOnSegment(point, ring[i], ring[i+1])
    const d = haversineKM(point, cand)
    if (d < bestD) { bestD = d; best = cand }
  }
  return { closest: best, distKm: bestD }
}

// -------- icono hotel --------
// Opción A (recomendada): coloca hotel.png en /public y usa esta URL:
const hotelIcon = new L.Icon({
  iconUrl: '/hotel.png',
  iconSize: [32, 48],
  iconAnchor: [16, 46],
  popupAnchor: [0, -40]
})
// Si prefieres importarlo desde src/img, usa:
// import hotelPng from '../img/hotel.png'
// const hotelIcon = new L.Icon({ iconUrl: hotelPng, iconSize:[32,48], iconAnchor:[16,46], popupAnchor:[0,-40] })

// -------- OSRM --------
async function fetchDrivingRoute([lat1, lon1], [lat2, lon2]) {
  const url = `https://router.project-osrm.org/route/v1/driving/${lon1},${lat1};${lon2},${lat2}?overview=full&geometries=geojson`
  const res = await fetch(url)
  if (!res.ok) throw new Error('OSRM ' + res.status)
  const json = await res.json()
  const r = json?.routes?.[0]
  if (!r) throw new Error('Sin ruta')
  const coords = r.geometry.coordinates.map(([x, y]) => [y, x])
  return { line: coords, km: r.distance / 1000, min: Math.round(r.duration / 60) }
}

export default function MapView({
  sidebarOpen,
  hotels,
  cityPolygons,
  setMapRef,
  polygonColor = '#7c3aed'
}) {
  const mapRef = useRef(null)
  const [lines, setLines] = useState([]) // [{idx, from:[lat,lng], to:[lat,lng], kmGeo, kmDrive, minDrive, route}]
  const [loading, setLoading] = useState(false)

  const center = useMemo(() => {
    const firstCity = Object.values(cityPolygons)[0]
    if (firstCity?.geojson) {
      const coords = firstCity.geojson.coordinates?.[0]?.[0]
      if (coords?.length) return [coords[0][1], coords[0][0]]
    }
    if (hotels?.length) return [hotels[0].lat || 19.43, hotels[0].lon || -99.13]
    return [23.6345, -102.5528]
  }, [hotels, cityPolygons])

  useEffect(() => { if (mapRef.current) setMapRef?.(mapRef.current) }, [setMapRef])
  useEffect(() => {
    if (!mapRef.current) return
    const bounds = L.latLngBounds([])
    hotels.forEach(h => bounds.extend([h.lat, h.lon]))
    Object.values(cityPolygons).forEach(c => {
      if (c?.geojson) try { bounds.extend(L.geoJSON(c.geojson).getBounds()) } catch {}
    })
    if (bounds.isValid()) mapRef.current.fitBounds(bounds.pad(0.1))
  }, [hotels, cityPolygons, sidebarOpen])

  // --- calcula para cada hotel: punto más cercano del polígono y ruta en coche ---
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      if (!hotels?.length) return
      const tmp = []
      setLoading(true)

      for (let idx=0; idx<hotels.length; idx++) {
        const h = hotels[idx]
        const cityData = cityPolygons[h.ciudad]
        const ring = cityData?.geojson ? getOuterRingLatLngs(cityData.geojson) : null

        if (!ring) continue

        // ¿está dentro?
        let inside = null
        try { inside = pointInPolygon([h.lon, h.lat], cityData.geojson) } catch { inside = null }

        if (inside) {
          tmp.push({ idx, from:[h.lat,h.lon], to:[h.lat,h.lon], kmGeo: 0, kmDrive: 0, minDrive: 0, route: [] })
          continue
        }

        // punto más cercano y distancia geodésica
        const { closest, distKm } = nearestPointToRing([h.lat, h.lon], ring) || {}
        if (!closest) continue
        const record = { idx, from:[h.lat,h.lon], to:closest, kmGeo: Number(distKm?.toFixed(2)) || null, kmDrive: null, minDrive: null, route: [] }
        tmp.push(record)

        // pedir OSRM (uno por vuelta para no saturar)
        try {
          const r = await fetchDrivingRoute(record.from, record.to)
          record.route = r.line
          record.kmDrive = Number(r.km.toFixed(2))
          record.minDrive = r.min
        } catch {
          // si falla OSRM, dejamos la línea recta
          record.route = [record.from, record.to]
          record.kmDrive = record.kmGeo
          record.minDrive = Math.round((record.kmGeo / 65) * 60) // 65 km/h aprox
        }
        if (cancelled) return
        setLines(curr => {
          const copy = curr.filter(x => x.idx !== idx).concat(record)
          return copy
        })
        // pequeña pausa para respetar el servicio público
        await new Promise(r => setTimeout(r, 300))
      }

      if (!cancelled) setLoading(false)
    })()
    return () => { cancelled = true }
  }, [hotels, cityPolygons])

  return (
    <div style={{position:'relative', width:'100%', height:'100%'}}>
      {/* Panel info distancia */}
      <div style={{
        position:'absolute', zIndex:1000, top:10, right:10,
        background:'var(--card,#10161d)', color:'var(--fg,#e8eef5)',
        padding:'8px 10px', borderRadius:8, boxShadow:'0 2px 10px rgba(0,0,0,.2)'
      }}>
        {loading ? 'Calculando distancias…' :
          (lines.length
            ? lines.map(l => (
                <div key={l.idx} style={{fontSize:12, marginBottom:4}}>
                  <strong>Hotel {l.idx+1}</strong> ·
                  {' '}Geo: {l.kmGeo ?? '—'} km ·
                  {' '}Auto: {l.kmDrive ?? '—'} km / {l.minDrive ?? '—'} min
                </div>
              ))
            : 'Sin datos aún')}
      </div>

      <MapContainer
        whenCreated={(m)=> (mapRef.current = m)}
        center={center}
        zoom={13}
        scrollWheelZoom
        className="map"
        style={{ width:'100%', height:'100%' }}
      >
        <TileLayer
          attribution='&copy; OpenStreetMap contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {/* Polígonos */}
        {Object.entries(cityPolygons).map(([city, data]) => {
          const latlngs = data?.geojson ? getOuterRingLatLngs(data.geojson) : null
          return latlngs ? (
            <Polygon
              key={city}
              positions={latlngs}
              pathOptions={{
                color: data.error ? '#e74c3c' : polygonColor,
                weight: 2,
                fillColor: data.error ? '#e74c3c' : polygonColor,
                fillOpacity: 0.15
              }}
            />
          ) : null
        })}

        {/* Marcadores de hoteles (icono hotel) */}
        {hotels?.map((h, idx) => (
          <Marker key={idx} position={[h.lat, h.lon]} icon={hotelIcon}>
            <Popup>
              <strong>{h.hotel}</strong><br/>
              {h.direccion || ''}<br/>
              {h.codigoPostal ? `CP ${h.codigoPostal}` : ''}<br/>
              <em>
                {h.ciudad ?? '—'}
                {h.estado ? `, ${h.estado}` : ''}
                {h.pais ? `, ${h.pais}` : ''}
                {h.suburbio ? ` · ${h.suburbio}` : ''}
              </em>
            </Popup>
          </Marker>
        ))}

        {/* Línea hotel → borde de ciudad + punto destino */}
        {lines.map((l) => (
          <Polyline key={`line-${l.idx}`} positions={l.route.length ? l.route : [l.from, l.to]}
            pathOptions={{ color: '#7c3aed', weight: 4, opacity: 0.9 }} />
        ))}
        {lines.map((l) => (
          <Marker key={`dst-${l.idx}`} position={l.to} icon={new L.DivIcon({
            className: 'dest-dot',
            html: `<div style="width:10px;height:10px;border-radius:50%;background:#7c3aed;border:2px solid white;box-shadow:0 0 0 2px #7c3aed"></div>`,
            iconSize: [10,10],
            iconAnchor: [5,5]
          })} />
        ))}
      </MapContainer>
    </div>
  )
}
