migrate(
  (app) => {
    // Migração 0187: campo que liga a reconciliação do contador de NÃO LIDAS
    // com o estado real do WhatsApp (Z-API).
    //
    // Por que existe: o CRM só zera o badge quando a conversa é aberta DENTRO do
    // CRM. Lendo direto no celular, o badge e a etiqueta "Novo" continuavam acesos.
    // O cron whatsapp-unread-reconcile consulta a Z-API (que é uma sessão do
    // WhatsApp, então vê o que foi lido no aparelho).
    //
    //   false (padrão) -> o cron só MEDE e loga [UNREAD-RECONCILE-DRY]
    //   true           -> o cron aplica a correção no CRM
    const col = app.findCollectionByNameOrId('settings')
    if (!col.fields.getByName('ai_unread_reconcile_live')) {
      col.fields.add(new BoolField({ name: 'ai_unread_reconcile_live' }))
    }
    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('settings')
      const campo = col.fields.getByName('ai_unread_reconcile_live')
      if (campo) {
        col.fields.removeById(campo.id)
        app.save(col)
      }
    } catch (_) {}
  },
)
