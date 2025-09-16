// Algoritmo ray-casting para punto en polígono (soporta polígonos y multipolígonos GeoJSON)
export function pointInPolygon(point, polygon) {
  const [x, y] = point; // lon, lat

  const inRing = (ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 0.0) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  };

  // GeoJSON Polygon: coordinates: [ [ring], [hole], ... ]
  // GeoJSON MultiPolygon: coordinates: [ [ [ring], [hole] ... ], ... ]
  const coords = polygon.type === 'Polygon' ? [polygon.coordinates] : polygon.coordinates;
  for (const poly of coords) {
    const outer = poly[0];
    if (!outer) continue;
    if (!inRing(outer)) continue; // si no cae en el anillo exterior, next
    // si está adentro del outer, verificar que no esté en algún agujero
    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      if (inRing(poly[h])) { inHole = true; break; }
    }
    if (!inHole) return true;
  }
  return false;
}
