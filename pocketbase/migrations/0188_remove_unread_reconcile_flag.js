migrate(
  (app) => {
    // Migração 0188: remove o campo ai_unread_reconcile_live, criado na 0187 e
    // que NÃO é mais usado.
    //
    // História (26/11/2026): tentei zerar o badge de "não lidas" consultando o
    // campo "unread" do endpoint de chats da Z-API. Testado em produção: aquele
    // campo vem SEMPRE "0" (800 chats paginados + 3 conversas com badge alto).
    // Não serve como fonte, então o cron e a migração 0187 perderam a função.
    //
    // A solução que ficou é outra: o webhook "Status da mensagem" da Z-API, evento
    // READ_BY_ME ("lida por você no número conectado"), tratado em
    // hooks/whatsapp_read_receipt.js.
    const col = app.findCollectionByNameOrId('settings')
    const campo = col.fields.getByName('ai_unread_reconcile_live')
    if (campo) {
      col.fields.removeById(campo.id)
      app.save(col)
    }
  },
  (app) => {
    // Reverter: recria o campo caso a 0187 precise voltar a fazer sentido.
    try {
      const col = app.findCollectionByNameOrId('settings')
      if (!col.fields.getByName('ai_unread_reconcile_live')) {
        col.fields.add(new BoolField({ name: 'ai_unread_reconcile_live' }))
        app.save(col)
      }
    } catch (_) {}
  },
)
