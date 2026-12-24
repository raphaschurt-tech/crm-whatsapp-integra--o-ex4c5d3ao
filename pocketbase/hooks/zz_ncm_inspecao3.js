// TEMPORARIO — inspecao 3: ler raw_items do jeito certo.
routerAdd('GET', '/backend/v1/zz/ncm-inspecao3', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  const n = $app.findFirstRecordByFilter('nfe_processed', 'nfe_number = "1211605"')

  // 1) getString
  const comoString = String(n.getString('raw_items') || '')
  out.getString_len = comoString.length
  out.getString_inicio = comoString.slice(0, 200)

  // 2) get -> se for array de bytes, reconstruir
  const bruto = n.get('raw_items')
  out.tipo = typeof bruto
  out.eh_array = Array.isArray(bruto)
  if (Array.isArray(bruto)) {
    out.arr_len = bruto.length
    let s = ''
    for (let i = 0; i < bruto.length; i++) s += String.fromCharCode(Number(bruto[i]) || 0)
    out.reconstruido_len = s.length
    out.reconstruido_inicio = s.slice(0, 200)
    let parsed = null
    try {
      parsed = JSON.parse(s)
    } catch (err) {
      out.parse_erro = String(err).slice(0, 150)
    }
    if (parsed) {
      out.parse_ok = true
      out.parse_eh_array = Array.isArray(parsed)
      out.parse_len = Array.isArray(parsed) ? parsed.length : -1
      if (Array.isArray(parsed) && parsed.length) {
        out.item0 = parsed[0]
        out.item0_chaves = Object.keys(parsed[0] || {})
      }
    }
  }

  // 3) quantos bytes tem o campo (comparar com o tamanho do XML)
  out.xml_len = String(n.getString('xml_payload') || '').length

  return e.json(200, out)
})
