# Validador de Hoteles por Ciudad (React + Leaflet)

Esta app te permite:

1. Cargar un JSON con hoteles (hotel, direccion, ciudad, codigoPostal, lat, lon).
2. Descargar el polígono de cada ciudad desde OpenStreetMap (Nominatim).
3. Pintar el polígono en el mapa y marcar los hoteles como **Dentro** o **Fuera** de su ciudad.

## Requisitos
- Node 18+

## Empezar
```bash
pnpm i # o npm i / yarn
pnpm dev # o npm run dev / yarn dev
```
Abre `http://localhost:5173`.

## Formato de entrada
```json
[
  { "hotel":"Hotel X", "direccion":"Calle 1", "ciudad":"Ciudad de México, Mexico", "codigoPostal":"06000", "lat":19.4326, "lon":-99.1332 }
]
```

La app intenta normalizar nombres de campos comunes (hotel/name, direccion/address, ciudad/city, cp/postalCode, lat/latitude y lon/lng/long/longitude).

## Notas sobre Nominatim
- Límite de uso público, sin API key. Implementamos 1 req/seg.
- Para cargas masivas, monta un pequeño backend proxy y añade caché.
- Si una ciudad no trae polígono, se marcará como *error*.

## Licencia
MIT
