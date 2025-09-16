import { MapContainer, TileLayer, Marker, Popup, Polygon } from 'react-leaflet'
import L from 'leaflet'
import { useMemo } from 'react'
import { pointInPolygon } from '../utils/pointInPolygon'

function getOuterRingLatLngs(geo) {
  try {
    if (!geo || !geo.coordinates) return null;
    if (geo.type === 'Polygon') {
      const rings = geo.coordinates;
      if (!Array.isArray(rings) || !Array.isArray(rings[0])) return null;
      return rings[0].map(([x, y]) => [y, x]);
    }
    if (geo.type === 'MultiPolygon') {
      const polys = geo.coordinates;
      if (!Array.isArray(polys)) return null;
      // busca el primer polígono válido con un outer ring
      for (const poly of polys) {
        if (Array.isArray(poly) && Array.isArray(poly[0])) {
          const ring = poly[0];
          if (Array.isArray(ring)) return ring.map(([x, y]) => [y, x]);
        }
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

const okIcon = new L.Icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41]
})

const badIcon = new L.Icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
  className: 'bad-marker'
})

export default function MapView({ hotels, cityPolygons, setMapRef }) {
  const center = useMemo(() => {
    const firstCity = Object.values(cityPolygons)[0]
    if (firstCity?.geojson) {
      const coords = firstCity.geojson.coordinates?.[0]?.[0]
      if (coords?.length) return [coords[0][1], coords[0][0]] // lat, lon del primer vértice
    }
    if (hotels?.length) return [hotels[0].lat || 19.43, hotels[0].lon || -99.13]
    return [23.6345, -102.5528]
  }, [hotels, cityPolygons])

  return (
    <MapContainer center={center} zoom={6} scrollWheelZoom className="map" whenCreated={setMapRef}>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {Object.entries(cityPolygons).map(([city, data]) => {
        const latlngs = data?.geojson ? getOuterRingLatLngs(data.geojson) : null;
        return latlngs ? (
          <Polygon
            key={city}
            positions={latlngs}
            pathOptions={{ color: data.error ? '#e74c3c' : '#4cc9f0', weight: 2, fillOpacity: 0.1 }}
          />
        ) : null;
      })}

      {hotels?.map((h, idx) => {
        const cityData = cityPolygons[h.ciudad]
        let inside = null
        if (cityData?.geojson) {
          try {
            inside = pointInPolygon([h.lon, h.lat], cityData.geojson)
          } catch(e) { inside = null }
        }
        const isOk = inside === true
        return (
          <Marker key={idx} position={[h.lat, h.lon]} icon={isOk ? okIcon : badIcon}>
            <Popup>
              <div>
                <strong>{h.hotel}</strong><br/>
                {h.direccion}<br/>
                {h.codigoPostal || ''}<br/>
                <em>{h.ciudad}</em><br/>
                <span className={`badge ${isOk ? 'ok' : 'bad'}`}>{isOk ? 'Dentro de la ciudad' : 'Fuera de la ciudad'}</span>
                {h.reverse && (
                  <div style={{marginTop:6, fontSize:12}}>
                    <div><strong>Reverse:</strong> {h.reverse.city || '—'}{h.reverse.state ? ', '+h.reverse.state : ''}{h.reverse.country ? ', '+h.reverse.country : ''}{h.reverse.postcode ? ' CP '+h.reverse.postcode : ''}</div>
                  </div>
                )}
              </div>
            </Popup>
          </Marker>
        )
      })}
    </MapContainer>
  )
}
