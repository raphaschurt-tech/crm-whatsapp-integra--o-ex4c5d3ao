// TEMPORARIO — inspecao 5: raw_items como bytes -> texto -> JSON.
routerAdd('GET', '/backend/v1/zz/ncm-inspecao5', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { notas: [] }

  function textoDe(v) {
    if (typeof v === 'string') return v
    if (Array.isArray(v)) {
      let s = ''
      for (let i = 0; i < v.length; i++) s += String.fromCharCode(Number(v[i]) || 0)
      return s
    }
    if (v && typeof v === 'object') {
      const chaves = Object.keys(v)
      if (chaves.length && /^\d+$/.test(chaves[0])) {
        let s = ''
        for (let i = 0; i < chaves.length; i++) s += String.fromCharCode(Number(v[String(i)]) || 0)
        return s
      }
    }
    return ''
  }

  function itensDe(rec) {
    const bruto = rec.get('raw_items')
    let txt = textoDe(bruto)
    if (!txt) txt = String(rec.getString('raw_items') || '')
    let v = null
    try {
      v = JSON.parse(txt)
    } catch (_) {
      return { itens: [], ok: false, len: txt.length, erro: 'json invalido' }
    }
    if (Array.isArray(v)) return { itens: v, ok: true, len: txt.length }
    return { itens: [], ok: false, len: txt.length, erro: 'nao e array' }
  }

  const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-created', 60, 0)
  let totalItens = 0
  let comNcm = 0
  let semNcm = 0
  let truncadas = 0

  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    const r = itensDe(n)
    if (!r.ok) {
      truncadas++
      out.notas.push({ num: n.getString('nfe_number'), erro: r.erro, len: r.len })
      continue
    }
    let com = 0
    let sem = 0
    for (let j = 0; j < r.itens.length; j++) {
      const v = String((r.itens[j] || {}).ncm || '').replace(/\D/g, '')
      if (v.length === 8) com++
      else sem++
    }
    totalItens += r.itens.length
    comNcm += com
    semNcm += sem
    out.notas.push({
      num: n.getString('nfe_number'),
      itens: r.itens.length,
      com: com,
      sem: sem,
      items_count: n.get('items_count'),
    })
  }

  out.total_itens = totalItens
  out.com_ncm = comNcm
  out.sem_ncm = semNcm
  out.notas_truncadas = truncadas

  // exemplo de item com e sem ncm
  for (let i = 0; i < notas.length; i++) {
    const r = itensDe(notas[i])
    if (!r.ok) continue
    for (let j = 0; j < r.itens.length; j++) {
      const v = String((r.itens[j] || {}).ncm || '').replace(/\D/g, '')
      if (v.length === 8 && !out.exemplo_com) {
        out.exemplo_com = { nota: notas[i].getString('nfe_number'), item: r.itens[j] }
      }
      if (v.length !== 8 && !out.exemplo_sem) {
        out.exemplo_sem = { nota: notas[i].getString('nfe_number'), item: r.itens[j] }
      }
    }
    if (out.exemplo_com && out.exemplo_sem) break
  }

  return e.json(200, out)
})
