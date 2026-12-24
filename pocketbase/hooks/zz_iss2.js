// TEMPORARIO — procura ISS de verdade (a busca anterior pegou "emissao").
routerAdd('GET', '/backend/v1/zz/iss2', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { iss_real: [], isqn: [], outros_tributos: [] }

  let recs = []
  try {
    recs = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 4000, 0)
  } catch (err) {
    return e.json(200, { erro: String(err).slice(0, 150) })
  }

  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    const d = String(r.getString('description') || '')
    const f = String(r.getString('supplier_name') || '')
    const n = String(r.getString('notes') || '')
    const tudo = (d + ' ' + f + ' ' + n).toUpperCase()

    // ISS como palavra isolada ou ISSQN (nao "emissao")
    const temIssReal = /(^|[^A-Z])ISS([^A-Z]|$)/.test(tudo) || tudo.indexOf('ISSQN') >= 0
    const ehEmissao = /EMISS/.test(tudo)

    const item = {
      desc: d.slice(0, 70),
      forn: f.slice(0, 40),
      v: Number(r.get('amount') || 0),
      venc: String(r.getString('due_date') || '').slice(0, 10),
      pago: String(r.getString('paid_at') || '').slice(0, 10),
      cat: '',
    }
    try {
      const cid = r.getString('category')
      if (cid) item.cat = $app.findRecordById('financial_categories', cid).getString('name')
    } catch (_) {}

    if (temIssReal) {
      item.falso_emissao = ehEmissao
      out.iss_real.push(item)
    }
    if (tudo.indexOf('DARE') >= 0 || tudo.indexOf('ICMS') >= 0 || tudo.indexOf('SIMPLES') >= 0) {
      if (out.outros_tributos.length < 10) out.outros_tributos.push(item)
    }
  }

  // categorias de imposto: quanto foi lancado por grupo
  out.por_categoria = {}
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    const cid = r.getString('category')
    if (!cid) continue
    let nome = ''
    try {
      nome = $app.findRecordById('financial_categories', cid).getString('name')
    } catch (_) {
      continue
    }
    if (nome.toUpperCase().indexOf('IMPOSTO') < 0 && nome.toUpperCase().indexOf('ISS') < 0) continue
    if (!out.por_categoria[nome]) out.por_categoria[nome] = { qtd: 0, total: 0 }
    out.por_categoria[nome].qtd++
    out.por_categoria[nome].total += Number(r.get('amount') || 0)
  }

  return e.json(200, out)
})
