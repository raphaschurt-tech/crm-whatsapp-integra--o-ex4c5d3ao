/// <reference path="../pb_data/types.d.ts" />
// 0263 — FILA DE PENDÊNCIAS DE INTEGRAÇÃO
//
// Pedido do Raphael (24/12/2026): "acrescenta na fila isso também" — a mensagem
// do Rodrigo, do Sicredi, pedindo o processo da API Pix antes de liberar a senha
// provisória.
//
// O CRM não tinha onde guardar uma pendência que não é nota, não é conta e não é
// tarefa de OS: é um item de trabalho com dono, prazo e próximo passo. Sem isso,
// o pedido do banco se perde no WhatsApp.
//
// Coleção nova e independente: não altera nada existente.
migrate(
  (app) => {
    let existe = null
    try {
      existe = app.findCollectionByNameOrId('integration_tasks')
    } catch (_) {
      existe = null
    }
    if (existe) {
      console.log('[0263] integration_tasks ja existe')
      return
    }

    const col = new Collection({
      name: 'integration_tasks',
      type: 'base',
      listRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      viewRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      createRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      updateRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      fields: [
        { name: 'title', type: 'text', required: true, max: 200 },
        {
          name: 'area',
          type: 'select',
          maxSelect: 1,
          values: ['banco', 'fiscal', 'estoque', 'financeiro', 'outro'],
        },
        {
          name: 'state',
          type: 'select',
          maxSelect: 1,
          values: ['pendente', 'em_andamento', 'aguardando_terceiro', 'concluido', 'cancelado'],
        },
        { name: 'contact_name', type: 'text', max: 120 },
        { name: 'contact_channel', type: 'text', max: 200 },
        { name: 'source_note', type: 'text', max: 4000 },
        { name: 'next_step', type: 'text', max: 1000 },
        { name: 'owner_name', type: 'text', max: 120 },
        { name: 'due_date', type: 'date' },
        { name: 'priority', type: 'select', maxSelect: 1, values: ['alta', 'media', 'baixa'] },
        { name: 'steps_done', type: 'json', maxSize: 200000 },
        { name: 'docs_url', type: 'text', max: 500 },
        { name: 'blocked_by', type: 'text', max: 300 },
      ],
    })
    app.save(col)
    console.log('[0263] integration_tasks criada')
  },
  (app) => {
    try {
      const c = app.findCollectionByNameOrId('integration_tasks')
      if (c) app.delete(c)
    } catch (_) {}
  },
)
