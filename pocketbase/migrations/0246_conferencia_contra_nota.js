migrate(
  (app) => {
    // 0246 — CONFERENCIA NA ENTRADA (pedido do Raphael, 22/12/2026, voz):
    //
    //   "a entrada precisa ser na entrada, já confere na hora. (...) a
    //    conciliação produto versus OS ou nota tem que ser no momento. Aí se
    //    tiver errado já tem que dar o alarme, ó, tá faltando peça, não veio,
    //    e me alertar."
    //
    // A sessao de entrada passa a poder apontar para a nota (nfe_processed)
    // que esta sendo conferida. Assim da para comparar o que foi bipado com
    // o que a nota diz e acusar o que faltou na hora.
    const sessCol = app.findCollectionByNameOrId('stock_entry_sessions')
    let changed = false
    if (!sessCol.fields.getByName('nfe')) {
      const nfeCol = app.findCollectionByNameOrId('nfe_processed')
      sessCol.fields.add(
        new RelationField({
          name: 'nfe',
          collectionId: nfeCol.id,
          maxSelect: 1,
          cascadeDelete: false,
        }),
      )
      changed = true
    }
    // resultado da ultima conferencia (para reaproveitar no relatorio)
    if (!sessCol.fields.getByName('conferencia')) {
      sessCol.fields.add(new JSONField({ name: 'conferencia' }))
      changed = true
    }
    if (changed) app.save(sessCol)
  },
  (app) => {
    try {
      const sessCol = app.findCollectionByNameOrId('stock_entry_sessions')
      if (sessCol.fields.getByName('nfe')) sessCol.fields.removeByName('nfe')
      if (sessCol.fields.getByName('conferencia')) sessCol.fields.removeByName('conferencia')
      app.save(sessCol)
    } catch (_) {}
  },
)
