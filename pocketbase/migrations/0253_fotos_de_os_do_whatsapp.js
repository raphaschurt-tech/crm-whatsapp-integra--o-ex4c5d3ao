/// <reference path="../pb_data/types.d.ts" />
// 0253 — FOTOS DE OS RECEBIDAS PELO WHATSAPP (pedido do Raphael, 22/12/2026, 23:51):
//   "pode ser assim: quando meu whatsapp ou próprio whatsapp de atendimento
//    captura, e pode deixar disponível até conferência no fechamento depois
//    pode descartar"
//
// Por que existe: a foto da OS que chega pelo WhatsApp tem um link da Z-API
// que EXPIRA (medido 22/12: imagens de 18/12 ainda abrem, as de outubro dão
// 404). Então a foto tem de ser BAIXADA NA HORA em que chega e guardada aqui.
// Na tela de Entrada de Estoque aparece a lista do que chegou e ele anexa a
// foto daquela entrada. Depois da conferência do fechamento, a foto é
// descartada (a limpeza automática apaga com 30 dias).
migrate(
  (app) => {
    let existe = null
    try {
      existe = app.findCollectionByNameOrId('stock_photo_inbox')
    } catch (_) {
      existe = null
    }
    if (!existe) {
      const col = new Collection({
        name: 'stock_photo_inbox',
        type: 'base',
        listRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        viewRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        createRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        updateRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        fields: [
          {
            name: 'photo',
            type: 'file',
            maxSelect: 1,
            maxSize: 8 * 1024 * 1024,
            mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
          },
          { name: 'message_id', type: 'text', required: false, max: 120 },
          { name: 'phone', type: 'text', required: false, max: 30 },
          { name: 'from_me', type: 'bool', required: false },
          { name: 'caption', type: 'text', required: false, max: 500 },
          { name: 'received_at', type: 'date', required: false },
          {
            name: 'status',
            type: 'select',
            required: false,
            maxSelect: 1,
            values: ['disponivel', 'usada', 'descartada'],
          },
          { name: 'source_url', type: 'text', required: false },
          {
            name: 'session',
            type: 'relation',
            required: false,
            collectionId: app.findCollectionByNameOrId('stock_entry_sessions').id,
            cascadeDelete: false,
            maxSelect: 1,
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_foto_inbox_msg ON stock_photo_inbox (message_id)',
          'CREATE INDEX idx_foto_inbox_status ON stock_photo_inbox (status)',
          'CREATE INDEX idx_foto_inbox_created ON stock_photo_inbox (created DESC)',
        ],
      })
      app.save(col)
      console.log('[0253] colecao stock_photo_inbox criada')
    }

    // elo com a sessao de entrada: qual foto do WhatsApp foi anexada
    const ses = app.findCollectionByNameOrId('stock_entry_sessions')
    if (!ses.fields.getByName('photo_inbox')) {
      ses.fields.add(
        new RelationField({
          name: 'photo_inbox',
          required: false,
          collectionId: app.findCollectionByNameOrId('stock_photo_inbox').id,
          cascadeDelete: false,
          maxSelect: 1,
        }),
      )
      app.save(ses)
      console.log('[0253] stock_entry_sessions.photo_inbox criado')
    }
  },
  (app) => {
    try {
      const ses = app.findCollectionByNameOrId('stock_entry_sessions')
      if (ses.fields.getByName('photo_inbox')) {
        ses.fields.removeByName('photo_inbox')
        app.save(ses)
      }
    } catch (_) {}
    try {
      app.delete(app.findCollectionByNameOrId('stock_photo_inbox'))
    } catch (_) {}
  },
)
