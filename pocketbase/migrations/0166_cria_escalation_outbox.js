migrate(
  (app) => {
    try {
      app.findCollectionByNameOrId('escalation_outbox')
      console.log('[MIGR-OUTBOX] colecao ja existe — nada a fazer')
      return
    } catch (_) {
      // não existe, cria abaixo
    }
    const col = new Collection({
      name: 'escalation_outbox',
      type: 'base',
      listRule: "@request.auth.id != ''",
      viewRule: "@request.auth.id != ''",
      createRule: "@request.auth.id != ''",
      updateRule: "@request.auth.id != ''",
      deleteRule: "@request.auth.id != ''",
    })
    col.fields.add(new TextField({ name: 'owner_phone', required: false }))
    col.fields.add(new TextField({ name: 'client_phone', required: false }))
    col.fields.add(new TextField({ name: 'cliente_nome', required: false }))
    col.fields.add(new TextField({ name: 'motivo', required: false }))
    col.fields.add(new TextField({ name: 'assunto', required: false }))
    col.fields.add(new TextField({ name: 'status', required: false }))
    col.fields.add(new AutodateField({ name: 'created', onCreate: true, onUpdate: false }))
    app.save(col)
    console.log('[MIGR-OUTBOX] colecao escalation_outbox criada')
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('escalation_outbox')
      app.delete(col)
      console.log('[MIGR-OUTBOX] rollback: colecao removida')
    } catch (_) {
      console.log('[MIGR-OUTBOX] rollback: nada a remover')
    }
  },
)
