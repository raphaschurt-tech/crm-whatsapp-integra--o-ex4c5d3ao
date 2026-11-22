migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('financial_recurring_templates')
    } catch (err) {
      console.log('[MIGR-0176] templates nao encontrada:', String(err).slice(0, 150))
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

    // start_day / end_day limitam a contagem de dias úteis dentro do mês.
    // Ex.: janeiro começa no dia 4 (volta das férias) e vai até o fim do mês.
    // Vazio = usa o mês inteiro.
    const novos = ['start_day', 'end_day']

    let criados = 0
    for (let i = 0; i < novos.length; i++) {
      const n = novos[i]
      if (existentes[n]) continue
      try {
        col.fields.add(
          new NumberField({ name: n, required: false, min: 1, max: 31, onlyInt: true }),
        )
        criados++
      } catch (e) {
        console.log('[MIGR-0176-ERR]', n, String(e).slice(0, 120))
      }
    }

    if (criados > 0) {
      app.save(col)
      console.log('[MIGR-0176] campos criados: ' + criados)
    } else {
      console.log('[MIGR-0176] nenhum campo novo')
    }
  },
  (app) => {
    console.log('[MIGR-0176] rollback: campos mantidos de proposito')
  },
)
