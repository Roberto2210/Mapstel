  import 'dotenv/config'
  import express from 'express'
  import cors from 'cors'
  import bodyParser from 'body-parser'
  import OpenAI from 'openai'

  const app = express()
  app.use(cors())
  app.use(bodyParser.json({ limit: '2mb' }))

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })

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
Reglas:
- Tolera acentos (CDMX ~ Ciudad de México).
- Prioriza coincidencia por NOMBRE y DIRECCIÓN. Usa pistas del CP si existe.
- Si hay conflicto, privilegia address/nombre sobre cadena 'ciudad'.
- Nunca incluyas comentarios fuera del JSON.`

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

  const port = process.env.PORT || 8787
  app.listen(port, () => {
    console.log('[server] listening on http://localhost:' + port)
  })
