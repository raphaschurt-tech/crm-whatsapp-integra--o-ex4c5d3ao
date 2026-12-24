// TEMPORARIO — medicao 3 (pareamento de transferencia e duplicados).
routerAdd('GET', '/backend/v1/zz/diag3', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')

  // ---- todos os sem categoria, dos dois lados
  const cols = ['accounts_payable', 'accounts_receivable']
  out.sem = {}
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    const lista = []
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (r.getString('category')) continue
      lista.push({
        d: String(r.getString('due_date')).slice(0, 10),
        v: Number(r.get('amount') || 0),
        desc: r.getString('description').slice(0, 50),
        forn: (r.getString('supplier_name') || r.getString('customer_name') || '').slice(0, 30),
        st: r.getString('status'),
        p: String(r.getString('paid_at')).slice(0, 10),
      })
    }
    out.sem[col] = lista
  }

  // ---- pareamento: para cada receivable sem categoria, existe payable de mesmo valor?
  const pay = out.sem.accounts_payable
  const rec = out.sem.accounts_receivable
  const pares = []
  for (let i = 0; i < rec.length; i++) {
    const r = rec[i]
    let achou = null
    for (let j = 0; j < pay.length; j++) {
      if (Math.abs(pay[j].v - r.v) < 0.02) {
        const dr = Math.abs(new Date(pay[j].d) - new Date(r.d)) / 86400000
        if (dr <= 3) {
          achou = pay[j]
          break
        }
      }
    }
    pares.push({
      rec: r.d + ' ' + r.v + ' ' + r.desc,
      par: achou ? achou.d + ' ' + achou.v + ' ' + achou.desc : 'SEM PAR',
    })
  }
  out.pares = pares

  // ---- 13o salario: todas as ocorrencias 2026
  out.salario13 = []
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const d = norm(r.getString('description'))
      if (d.indexOf('13') < 0 && d.indexOf('decimo') < 0) continue
      out.salario13.push({
        col: col,
        venc: String(r.getString('due_date')).slice(0, 10),
        pag: String(r.getString('paid_at')).slice(0, 10),
        v: Number(r.get('amount') || 0),
        desc: r.getString('description').slice(0, 45),
        forn: (r.getString('supplier_name') || '').slice(0, 25),
        st: r.getString('status'),
        cat: r.getString('category'),
        nibo: r.getString('nibo_schedule_id') ? 'SIM' : 'nao',
      })
    }
  }

  // ---- fornecedor Vivo/telefonia e seguranca sem categoria
  out.por_fornecedor = {}
  const alvos = ['vivo', 'claro', 'tim', 'oi ', 'net ', 'algar', 'telefonica']
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', '-due_date', 20000, 0)
    } catch (_) {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const f = norm(r.getString('supplier_name') || r.getString('customer_name') || '')
      const d = norm(r.getString('description'))
      let bate = false
      for (let a = 0; a < alvos.length; a++) if (f.indexOf(alvos[a]) >= 0) bate = true
      if (!bate) continue
      if (!out.por_fornecedor[col]) out.por_fornecedor[col] = []
      if (out.por_fornecedor[col].length > 20) continue
      out.por_fornecedor[col].push({
        venc: String(r.getString('due_date')).slice(0, 10),
        v: Number(r.get('amount') || 0),
        desc: r.getString('description').slice(0, 40),
        forn: f.slice(0, 25),
        cat: r.getString('category') ? 'TEM' : 'SEM',
      })
    }
  }

  // ---- quantidade de fornecedores distintos sem categoria
  const fornSet = {}
  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    for (let i = 0; i < out.sem[col].length; i++) {
      const f = norm(out.sem[col][i].forn)
      if (f) fornSet[f] = (fornSet[f] || 0) + 1
    }
  }
  out.fornecedores_sem = Object.keys(fornSet)
    .map((k) => ({ f: k, n: fornSet[k] }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 30)

  return e.json(200, out)
})
