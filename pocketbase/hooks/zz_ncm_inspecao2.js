// TEMPORARIO — inspecao 2 da estrutura de raw_items e xml_payload.
routerAdd('GET', '/backend/v1/zz/ncm-inspecao2', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-created', 3, 0)
  out.notas = []

  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    const raw = n.get('raw_items')
    const xml = String(n.getString('xml_payload') || '')

    const info = {
      num: n.getString('nfe_number'),
      items_count: n.get('items_count'),
      tipo_raw: typeof raw,
      eh_array: Array.isArray(raw),
      xml_len: xml.length,
      xml_dets: (xml.match(/<det\b/g) || []).length,
      xml_ncms: (xml.match(/<NCM>/g) || []).length,
    }

    if (Array.isArray(raw)) {
      info.raw_len = raw.length
      info.raw_primeiro = raw[0]
    } else if (raw && typeof raw === 'object') {
      const chaves = Object.keys(raw)
      info.raw_chaves_qtd = chaves.length
      info.raw_primeiras_chaves = chaves.slice(0, 5)
      if (chaves.length) {
        info.raw_valor_primeira = raw[chaves[0]]
      }
    } else if (typeof raw === 'string') {
      info.raw_len_str = raw.length
      info.raw_inicio = raw.slice(0, 300)
    }

    // amostra do XML: quantos NCM e um pedaco de <det>
    if (xml.length) {
      const m = xml.match(/<det[^>]*>[\s\S]{0,900}/)
      info.xml_amostra = m ? m[0] : ''
    }

    out.notas.push(info)
  }

  return e.json(200, out)
})
