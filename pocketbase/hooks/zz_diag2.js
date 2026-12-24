// TEMPORARIO — medicao do de-para (parte 2). Remover depois.
routerAdd('GET', '/backend/v1/zz/diag2', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // links com crm_id
  out.links = []
  try {
    const links = $app.findRecordsByFilter('nibo_links', "tipo = 'categoria'", 'nome_nibo', 500, 0)
    for (let i = 0; i < links.length; i++) {
      const l = links[i]
      const cid = l.getString('crm_id')
      let nomeCrm = ''
      let grupo = ''
      if (cid) {
        try {
          const c = $app.findRecordById('financial_categories', cid)
          nomeCrm = c.getString('name')
          grupo = c.getString('dre_group')
        } catch (_) {
          nomeCrm = 'ID_INEXISTENTE'
        }
      }
      const nn = l.getString('nome_nibo')
      out.links.push({
        nibo: nn,
        esp: nn !== String(nn).trim() ? 'SIM' : '',
        crm_id: cid,
        crm_nome: nomeCrm,
        grupo: grupo,
      })
    }
  } catch (_) {}

  // categoria "Seguros", "Internet e Telefonia", "Sistema"
  out.alvos = []
  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    for (let i = 0; i < cats.length; i++) {
      const c = cats[i]
      const n = c.getString('name')
      if (n.indexOf('Seguro') >= 0 || n.indexOf('Telefonia') >= 0 || n.indexOf('Sistema') >= 0) {
        out.alvos.push({
          id: c.id,
          n: n,
          t: c.getString('type'),
          g: c.getString('dre_group'),
          pai: c.getString('parent'),
          ativa: c.getBool('is_active'),
        })
      }
    }
  } catch (_) {}

  // quantos lancamentos tem categoria x quantos nao, por mes
  const cols = ['accounts_payable', 'accounts_receivable']
  out.cobertura = {}
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    const porMes = {}
    const porCat = {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const mes = String(r.getString('due_date') || '').slice(0, 7)
      const cat = r.getString('category')
      const v = Number(r.get('amount') || 0)
      if (!porMes[mes]) porMes[mes] = { com: 0, sem: 0, vcom: 0, vsem: 0 }
      if (cat) {
        porMes[mes].com++
        porMes[mes].vcom += v
        porCat[cat] = (porCat[cat] || 0) + v
      } else {
        porMes[mes].sem++
        porMes[mes].vsem += v
      }
    }
    out.cobertura[col] = { porMes: porMes, porCat: porCat }
  }

  // quais categorias do CRM estao em uso
  out.em_uso = {}
  const nomes = {}
  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    for (let i = 0; i < cats.length; i++) nomes[cats[i].id] = cats[i].getString('name')
  } catch (_) {}
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    const pc = out.cobertura[col].porCat
    const lista = Object.keys(pc).map((k) => ({
      cat: nomes[k] || 'ID_ORFAO',
      v: Math.round(pc[k] * 100) / 100,
    }))
    lista.sort((a, b) => b.v - a.v)
    out.em_uso[col] = lista.slice(0, 20)
    out.cobertura[col].porCat = undefined
  }

  // duplicados de nome no CRM (mesma cat, grafias parecidas)
  out.nomes_crm = Object.keys(nomes)
    .map((k) => nomes[k])
    .sort()

  return e.json(200, out)
})
