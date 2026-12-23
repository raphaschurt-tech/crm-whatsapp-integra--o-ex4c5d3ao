// pocketbase/hooks/zz_nov_conta.js
// TEMPORARIO — detalha os lancamentos de novembro/2026 sem dre_group.
onBootstrap((e) => {
  e.next()

  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', '', 500, 0)
    const mapa = {}
    for (let i = 0; i < cats.length; i++) {
      mapa[cats[i].id] = {
        nome: cats[i].getString('name') || '',
        grupo: cats[i].getString('dre_group') || '',
        ativa: cats[i].getBool('is_active'),
      }
    }

    const linhas = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 20000, 0)
    for (let i = 0; i < linhas.length; i++) {
      const r = linhas[i]
      if (String(r.getString('due_date') || '').slice(0, 7) !== '2026-11') continue
      const cat = r.getString('category') || ''
      const info = mapa[cat] || { nome: '(categoria inexistente)', grupo: '', ativa: false }
      if (info.grupo) continue
      console.log(
        '[NOVSEM] ' +
          JSON.stringify({
            id: r.id,
            desc: String(r.getString('description') || '').slice(0, 60),
            forn: String(r.getString('supplier_name') || '').slice(0, 40),
            valor: Number(r.get('amount') || 0),
            cat: info.nome,
            catId: cat,
            ativa: info.ativa,
            status: r.getString('status') || '',
            venc: String(r.getString('due_date') || '').slice(0, 10),
          }),
      )
    }

    // tambem: categorias ativas sem dre_group
    const sem = []
    for (let i = 0; i < cats.length; i++) {
      const c = cats[i]
      if (c.getBool('is_active') && !c.getString('dre_group')) sem.push(c.getString('name'))
    }
    console.log('[NOVSEM] categorias ativas sem dre_group: ' + JSON.stringify(sem))
  } catch (err) {
    console.log('[NOVSEM-ERR] ' + String(err).slice(0, 200))
  }
})
