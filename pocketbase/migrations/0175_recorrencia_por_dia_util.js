migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('financial_recurring_templates')
    } catch (err) {
      console.log(
        '[MIGR-0175] financial_recurring_templates nao encontrada:',
        String(err).slice(0, 150),
      )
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

    // "por_dia_util": valor fixo POR DIA ÚTIL × dias úteis do mês de competência.
    // Usado no vale transporte: valor diário × dias úteis, descontando sábados,
    // domingos e feriados.
    const novos = ['business_days_only', 'daily_rate', 'holidays']

    let criados = 0
    for (let i = 0; i < novos.length; i++) {
      const n = novos[i]
      if (existentes[n]) continue
      try {
        if (n === 'business_days_only') {
          col.fields.add(new BoolField({ name: n, required: false }))
        } else if (n === 'daily_rate') {
          col.fields.add(new NumberField({ name: n, required: false, min: 0 }))
        } else {
          // feriados: lista de datas 'YYYY-MM-DD' separadas por ';'
          col.fields.add(new TextField({ name: n, required: false }))
        }
        criados++
      } catch (e) {
        console.log('[MIGR-0175-ERR]', n, String(e).slice(0, 120))
      }
    }

    if (criados > 0) {
      app.save(col)
      console.log('[MIGR-0175] campos criados: ' + criados)
    } else {
      console.log('[MIGR-0175] nenhum campo novo')
    }
  },
  (app) => {
    console.log('[MIGR-0175] rollback: campos mantidos de proposito')
  },
)
