migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0171] customers nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) return

    const existentes = {}
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        if (campos[i] && campos[i].name) existentes[campos[i].name] = true
      }
    } catch (_) {}

    // nome_completo = razão social / nome civil (o que vem no relatório do SOU.IS)
    // nome fantasia = apelido comercial (ainda não existe no relatório; campo fica pronto)
    // inscrição estadual = coluna IE do relatório
    const novos = ['legal_name', 'trade_name', 'souis_ie']

    let criados = 0
    for (let i = 0; i < novos.length; i++) {
      const n = novos[i]
      if (existentes[n]) continue
      try {
        col.fields.add(new TextField({ name: n, required: false }))
        criados++
      } catch (e) {
        console.log('[MIGR-0171-ERR]', n, String(e).slice(0, 120))
      }
    }

    if (criados > 0) {
      app.save(col)
      console.log('[MIGR-0171] campos criados em customers: ' + criados)
    } else {
      console.log('[MIGR-0171] nenhum campo novo (ja existiam)')
    }
  },
  (app) => {
    console.log('[MIGR-0171] rollback: campos mantidos de proposito')
  },
)
