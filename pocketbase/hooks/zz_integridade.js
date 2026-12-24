// TEMPORARIO — medicao rigorosa: comparar items_count, raw_items e <det> do XML.
routerAdd('GET', '/backend/v1/zz/integridade', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  function textoRaw(v) {
    if (typeof v === 'string') return v
    if (Array.isArray(v)) {
      let s = ''
      for (let i = 0; i < v.length; i++) s += String.fromCharCode(Number(v[i]) || 0)
      return s
    }
    if (v && typeof v === 'object') {
      const ch = Object.keys(v)
      if (ch.length && /^\d+$/.test(ch[0])) {
        let s = ''
        for (let i = 0; i < ch.length; i++) s += String.fromCharCode(Number(v[String(i)]) || 0)
        return s
      }
    }
    return ''
  }

  const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', 'created', 500, 0)
  let somaItemsCount = 0
  let somaRawParse = 0
  let somaDets = 0
  const detalhe = []

  for (let i = 0; i < notas.length; i++) {
    const rec = notas[i]
    const ic = Number(rec.get('items_count') || 0)
    const xml = String(rec.getString('xml_payload') || '')
    const dets = (xml.match(/<det\b/g) || []).length
    const txt = textoRaw(rec.get('raw_items'))
    let qtd = -1
    let erro = ''
    if (txt) {
      try {
        const v = JSON.parse(txt)
        if (Array.isArray(v)) qtd = v.length
        else erro = 'nao array'
      } catch (err) {
        erro = String(err).slice(0, 60)
      }
    } else {
      erro = 'vazio'
    }
    somaItemsCount += ic
    somaDets += dets
    if (qtd > 0) somaRawParse += qtd
    detalhe.push({
      n: rec.getString('nfe_number'),
      items_count: ic,
      raw_qtd: qtd,
      xml_dets: dets,
      erro: erro,
      tam_txt: txt.length,
    })
  }

  return e.json(200, {
    notas: notas.length,
    soma_items_count: somaItemsCount,
    soma_raw_parse: somaRawParse,
    soma_xml_dets: somaDets,
    detalhe: detalhe,
  })
})
