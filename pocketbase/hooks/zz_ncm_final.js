// TEMPORARIO — confere o resultado da 0271. Remover depois.
routerAdd('GET', '/backend/v1/zz/ncm-final', (e) => {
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
  function lerItens(rec) {
    const txt = textoRaw(rec.get('raw_items'))
    if (!txt) return []
    try {
      const v = JSON.parse(txt)
      return Array.isArray(v) ? v : []
    } catch (_) {
      return []
    }
  }
  const dig = (s) => String(s || '').replace(/\D/g, '')

  const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', 'created', 500, 0)
  let itens = 0
  let comNcm = 0
  let comCest = 0
  const porNota = []
  const nmcPorCodigo = {}

  for (let i = 0; i < notas.length; i++) {
    const lista = lerItens(notas[i])
    let c = 0
    let ce = 0
    for (let j = 0; j < lista.length; j++) {
      itens++
      if (dig(lista[j].ncm).length === 8) {
        c++
        comNcm++
        const k = String(lista[j].cProd || '')
        if (k && !nmcPorCodigo[k]) nmcPorCodigo[k] = dig(lista[j].ncm)
      }
      if (dig(lista[j].cest).length === 7) {
        ce++
        comCest++
      }
    }
    if (lista.length) {
      porNota.push({ n: notas[i].getString('nfe_number'), it: lista.length, ncm: c, cest: ce })
    }
  }

  return e.json(200, {
    notas: notas.length,
    itens: itens,
    com_ncm: comNcm,
    sem_ncm: itens - comNcm,
    com_cest: comCest,
    codigos_distintos_com_ncm: Object.keys(nmcPorCodigo).length,
    por_nota: porNota,
  })
})
