// TEMPORARIO — inspecao 4: ler raw_items como JSON de verdade.
routerAdd('GET', '/backend/v1/zz/ncm-inspecao4', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { notas: [] }

  function itensDe(rec) {
    let v = rec.get('raw_items')
    if (typeof v === 'string') {
      try {
        v = JSON.parse(v)
      } catch (_) {
        return []
      }
    }
    if (Array.isArray(v)) return v
    if (v && typeof v === 'object') {
      // pode vir como {0:byte,1:byte...} — tentar reconstruir
      const chaves = Object.keys(v)
      if (chaves.length && /^\d+$/.test(chaves[0])) {
        let s = ''
        for (let i = 0; i < chaves.length; i++) s += String.fromCharCode(Number(v[String(i)]) || 0)
        try {
          const p = JSON.parse(s)
          if (Array.isArray(p)) return p
        } catch (_) {}
      }
    }
    return []
  }

  const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-created', 60, 0)
  let totalItens = 0
  let comNcm = 0
  let semNcm = 0
  const piores = []

  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    const itens = itensDe(n)
    if (!itens.length) continue
    let com = 0
    let sem = 0
    for (let j = 0; j < itens.length; j++) {
      const v = String(itens[j].ncm || '').replace(/\D/g, '')
      if (v.length === 8) com++
      else sem++
    }
    totalItens += itens.length
    comNcm += com
    semNcm += sem
    if (sem > 0)
      piores.push({ num: n.getString('nfe_number'), itens: itens.length, com: com, sem: sem })
  }

  out.total_itens = totalItens
  out.com_ncm = comNcm
  out.sem_ncm = semNcm
  out.notas = piores.slice(0, 15)

  // amostra do item sem ncm numa nota grande
  for (let i = 0; i < notas.length; i++) {
    const itens = itensDe(notas[i])
    for (let j = 0; j < itens.length; j++) {
      const v = String(itens[j].ncm || '').replace(/\D/g, '')
      if (v.length !== 8) {
        out.exemplo_sem_ncm = { nota: notas[i].getString('nfe_number'), item: itens[j] }
        break
      }
    }
    if (out.exemplo_sem_ncm) break
  }

  return e.json(200, out)
})
