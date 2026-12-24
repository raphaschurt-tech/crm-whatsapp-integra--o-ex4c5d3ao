// TEMPORARIO — lista os servicos do CRM com os campos fiscais atuais.
routerAdd('GET', '/backend/v1/zz/servicos', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { servicos: [] }
  let recs = []
  try {
    recs = $app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
  } catch (err) {
    return e.json(200, { erro: String(err).slice(0, 150) })
  }
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    const campos = {}
    try {
      const col = $app.findCollectionByNameOrId('services')
      for (let f = 0; f < col.fields.length; f++) {
        const nome = col.fields[f].name
        if (nome === 'id' || nome === 'created' || nome === 'updated') continue
        try {
          campos[nome] = r.getString(nome)
        } catch (_) {}
      }
    } catch (_) {}
    out.servicos.push({
      id: r.id,
      name: r.getString('name'),
      ctrib_nac: r.getString('ctrib_nac'),
      nbs_code: r.getString('nbs_code'),
      municipal_service_code: r.getString('municipal_service_code'),
      iss_percent: r.get('iss_percent'),
      price: r.get('price'),
      campos: campos,
    })
  }
  out.total = recs.length
  return e.json(200, out)
})
