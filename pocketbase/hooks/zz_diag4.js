// TEMPORARIO — medicao 4 (final).
routerAdd('GET', '/backend/v1/zz/diag4', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  const cols = ['accounts_payable', 'accounts_receivable']

  // nomes de categoria do CRM, para achar os ids que interessam
  const idPorNome = {}
  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    for (let i = 0; i < cats.length; i++) idPorNome[cats[i].getString('name')] = cats[i].id
  } catch (_) {}
  out.ids = {
    seguros: idPorNome['Seguros'] || '',
    fornecedores: idPorNome['Fornecedores de Peças (NF-e)'] || '',
    sistema: idPorNome['Sistema'] || '',
    telefonia: idPorNome['Internet e Telefonia'] || '',
    decimo: idPorNome['13º Salário'] || '',
  }

  // 1) 13o salario em novembro, item a item
  out.decimo = []
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (r.getString('category') !== out.ids.decimo) continue
      out.decimo.push({
        col: col,
        venc: String(r.getString('due_date')).slice(0, 10),
        pag: String(r.getString('paid_at')).slice(0, 10),
        v: Number(r.get('amount') || 0),
        desc: r.getString('description').slice(0, 40),
        forn: (r.getString('supplier_name') || '').slice(0, 25),
        st: r.getString('status'),
        nibo: r.getString('nibo_schedule_id') ? 'SIM' : 'nao',
      })
    }
  }

  // 2) sem categoria: tem nibo? qual descricao?
  out.sem_por_origem = {}
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    let comNibo = 0
    let semNibo = 0
    const semNiboLista = []
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (r.getString('category')) continue
      const tem = !!r.getString('nibo_schedule_id')
      if (tem) comNibo++
      else {
        semNibo++
        if (semNiboLista.length < 25) {
          semNiboLista.push({
            venc: String(r.getString('due_date')).slice(0, 10),
            v: Number(r.get('amount') || 0),
            desc: r.getString('description').slice(0, 45),
            forn: (r.getString('supplier_name') || r.getString('customer_name') || '').slice(0, 25),
            orig: r.getString('origin'),
          })
        }
      }
    }
    out.sem_por_origem[col] = { com_nibo: comNibo, sem_nibo: semNibo, lista: semNiboLista }
  }

  // 3) categorias do CRM: nomes que sao duplicados/variações
  const todas = Object.keys(idPorNome)
  out.nomes_crm = todas.sort()
  out.pares_parecidos = []
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  for (let i = 0; i < todas.length; i++) {
    for (let j = i + 1; j < todas.length; j++) {
      if (norm(todas[i]) === norm(todas[j])) {
        out.pares_parecidos.push([todas[i], todas[j]])
      }
    }
  }

  return e.json(200, out)
})
