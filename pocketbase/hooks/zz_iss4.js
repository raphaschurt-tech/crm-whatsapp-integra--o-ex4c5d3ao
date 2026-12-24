// TEMPORARIO — cruza receita por mes com o DAS e acha o caminho do PDF.
routerAdd('GET', '/backend/v1/zz/iss4', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { meses: {} }

  function mes(chave) {
    if (!out.meses[chave]) out.meses[chave] = { receita: 0, das: 0, das_qtd: 0, iss: 0 }
    return out.meses[chave]
  }

  // receita: contas a receber, por competencia (due_date)
  try {
    const recs = $app.findRecordsByFilter('accounts_receivable', 'id != ""', '-due_date', 6000, 0)
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const m = String(r.getString('due_date') || '').slice(0, 7)
      if (!m || m < '2026-05') continue
      mes(m).receita += Number(r.get('amount') || 0)
    }
  } catch (err) {
    out.rec_erro = String(err).slice(0, 120)
  }

  // DAS: identifica pela descricao, pega a competencia do nome ou da obs
  out.das_pdf = []
  try {
    const recs = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 6000, 0)
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const d = String(r.getString('description') || '')
      const up = d.toUpperCase()
      const obs = String(r.getString('notes') || '')
      const obsUp = obs.toUpperCase()

      if (up.indexOf('DAS') === 0 || obsUp.indexOf('DAS') >= 0) {
        // competencia: procura AAAA-MM na obs, senao no nome do mes
        let m = ''
        const achaData = obs.match(/(\d{4})-(\d{2})/)
        if (achaData) m = achaData[1] + '-' + achaData[2]
        if (!m) {
          const nomes = {
            janeiro: '01',
            fevereiro: '02',
            marco: '03',
            março: '03',
            abril: '04',
            maio: '05',
            junho: '06',
            julho: '07',
            agosto: '08',
            setembro: '09',
            outubro: '10',
            novembro: '11',
            dezembro: '12',
          }
          const dl = d.toLowerCase()
          const anos = dl.match(/20\d{2}/)
          for (const k in nomes) {
            if (dl.indexOf(k) >= 0) {
              m = (anos ? anos[0] : '2026') + '-' + nomes[k]
              break
            }
          }
        }
        if (m) {
          const mm = mes(m)
          mm.das += Number(r.get('amount') || 0)
          mm.das_qtd++
        }
        if (obs && out.das_pdf.length < 4) out.das_pdf.push(obs.slice(0, 220))
      }
    }
  } catch (err) {
    out.pay_erro = String(err).slice(0, 120)
  }

  // ISS puro (categoria ISS, descricao com "ISS ")
  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    const ids = []
    for (let i = 0; i < cats.length; i++) {
      if (cats[i].getString('name').toUpperCase() === 'ISS') ids.push(cats[i].id)
    }
    const recs = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 6000, 0)
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (ids.indexOf(r.getString('category')) < 0) continue
      const d = String(r.getString('description') || '')
      if (d.toUpperCase().indexOf('ISS') !== 0) continue
      const m = String(r.getString('due_date') || '').slice(0, 7)
      if (m) mes(m).iss += Number(r.get('amount') || 0)
    }
  } catch (_) {}

  // calcula aliquota efetiva do DAS
  const resumo = []
  const chaves = Object.keys(out.meses).sort()
  for (let i = 0; i < chaves.length; i++) {
    const k = chaves[i]
    const v = out.meses[k]
    resumo.push({
      mes: k,
      receita: Math.round(v.receita * 100) / 100,
      das: Math.round(v.das * 100) / 100,
      das_pct: v.receita > 0 ? Math.round((v.das / v.receita) * 10000) / 100 : null,
      iss_fora_das: Math.round(v.iss * 100) / 100,
    })
  }
  out.resumo = resumo

  return e.json(200, out)
})
