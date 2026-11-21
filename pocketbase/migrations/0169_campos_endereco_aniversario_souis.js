migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0169] customers nao encontrada:', String(err).slice(0, 150))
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

    const novos = [
      { nome: 'address_street', tipo: 'text' },
      { nome: 'address_number', tipo: 'text' },
      { nome: 'address_complement', tipo: 'text' },
      { nome: 'address_neighborhood', tipo: 'text' },
      { nome: 'address_city', tipo: 'text' },
      { nome: 'address_state', tipo: 'text' },
      { nome: 'address_zip', tipo: 'text' },
      { nome: 'birth_day', tipo: 'number' },
      { nome: 'birth_month', tipo: 'number' },
      { nome: 'souis_code', tipo: 'text' },
    ]

    let criados = 0
    for (let i = 0; i < novos.length; i++) {
      const n = novos[i]
      if (existentes[n.nome]) continue
      try {
        if (n.tipo === 'number') {
          col.fields.add(new NumberField({ name: n.nome, required: false, min: 0, max: 31 }))
        } else {
          col.fields.add(new TextField({ name: n.nome, required: false }))
        }
        criados++
      } catch (e) {
        console.log('[MIGR-0169-ERR]', n.nome, String(e).slice(0, 120))
      }
    }

    if (criados > 0) {
      app.save(col)
      console.log('[MIGR-0169] campos criados em customers: ' + criados)
    } else {
      console.log('[MIGR-0169] nenhum campo novo (ja existiam)')
    }
  },
  (app) => {
    console.log('[MIGR-0169] rollback: campos mantidos de proposito')
  },
)
