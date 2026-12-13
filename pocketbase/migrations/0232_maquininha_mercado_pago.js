/// <reference path="../pb_data/types.d.ts" />
// 0232 — Maquininha Mercado Pago Point: terminais, cobranças e conciliação
//
// PEDIDO DO RAPHAEL (12/12/2026, por áudio):
//   "eu faço uma, ou um outro funcionário faz outra, e cada um seleciona uma
//    máquina, disponível. Aí, se eu selecionar uma, ele não consegue selecionar
//    outra... só ficaria disponível aqui, não tá tendo uso."
//   Traduzindo: ele tem TRÊS maquininhas Point Smart. Cada operador escolhe a
//   que está livre. Quem pegou, trava; os outros não podem usar a mesma.
//
//   "se a gente deixar isso funcionando hoje, o PDV, eu já conseguiria já usar."
//   Traduzindo: o objetivo é o valor aparecer na tela da maquininha e o CRM dar
//   baixa sozinho, sem o operador digitar nada.
//
// IMPORTANTE — o travamento é do NOSSO lado. A API do Mercado Pago aceita enviar
// para um terminal, mas NÃO impede dois operadores de mandarem cobrança para a
// mesma máquina. Se dois mandarem, o segundo pode sobrescrever o primeiro. Por
// isso a coleção mp_terminals guarda "em uso por quem, desde quando".
//
// Coleções criadas:
//   mp_terminals   as três maquininhas, com o estado de uso
//   mp_orders      cada cobrança enviada para a maquininha (o histórico)
//
// Campos novos em settings:
//   mp_access_token      token de produção do Mercado Pago
//   mp_store_id          loja (RPA Auto Peças)
//   mp_webhook_secret    chave para validar o webhook
//   mp_sandbox           usar ambiente de teste
//   mp_enabled           liga/desliga a integração
//   mp_auto_settle       dar baixa automática no título quando pagar

migrate(
  (app) => {
    // ---------------- mp_terminals ----------------
    let terminaisCol = null
    try {
      terminaisCol = app.findCollectionByNameOrId('mp_terminals')
    } catch (_) {
      terminaisCol = null
    }

    if (!terminaisCol) {
      terminaisCol = new Collection({
        name: 'mp_terminals',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        fields: [
          { name: 'name', type: 'text', required: true }, // "Caixa 1", "Balcão"
          { name: 'terminal_id', type: 'text', required: true }, // TIPO__SERIAL
          { name: 'serial', type: 'text' },
          { name: 'pos_id', type: 'text' },
          { name: 'store_id', type: 'text' },
          {
            name: 'operating_mode',
            type: 'select',
            values: ['PDV', 'STANDALONE'],
            maxSelect: 1,
          },
          { name: 'active', type: 'bool' },
          // estado de uso — é o que impede dois operadores na mesma máquina
          { name: 'in_use', type: 'bool' },
          {
            name: 'in_use_by',
            type: 'relation',
            collectionId: '_pb_users_auth_',
            maxSelect: 1,
          },
          { name: 'in_use_by_name', type: 'text' },
          { name: 'in_use_since', type: 'date' },
          { name: 'in_use_order_id', type: 'text' },
          { name: 'last_status', type: 'text' },
          { name: 'last_seen_at', type: 'date' },
          { name: 'notes', type: 'text' },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_mp_term_terminal ON mp_terminals (terminal_id)',
          'CREATE INDEX idx_mp_term_inuse ON mp_terminals (in_use)',
        ],
      })
      app.save(terminaisCol)
    }

    // ---------------- mp_orders ----------------
    let ordensCol = null
    try {
      ordensCol = app.findCollectionByNameOrId('mp_orders')
    } catch (_) {
      ordensCol = null
    }

    if (!ordensCol) {
      // A relação com mp_terminals entra depois do save (guia de migrações:
      // relação entre coleções novas em duas etapas).
      ordensCol = new Collection({
        name: 'mp_orders',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        fields: [
          { name: 'order', type: 'relation', collectionId: 'pbc_3527180448', maxSelect: 1 },
          { name: 'order_code', type: 'text', max: 40 },
          { name: 'terminal_id', type: 'text' },
          { name: 'terminal_name', type: 'text' },
          { name: 'mp_order_id', type: 'text' },
          { name: 'mp_payment_id', type: 'text' },
          { name: 'idempotency_key', type: 'text' },
          { name: 'amount', type: 'number' },
          { name: 'fee_amount', type: 'number' },
          { name: 'net_amount', type: 'number' },
          {
            name: 'method',
            type: 'select',
            values: ['debito', 'credito', 'credito_parcelado', 'pix'],
            maxSelect: 1,
          },
          { name: 'installments', type: 'number', onlyInt: true },
          { name: 'card_brand', type: 'text' },
          { name: 'last_four', type: 'text' },
          {
            name: 'status',
            type: 'select',
            values: [
              'created',
              'at_terminal',
              'action_required',
              'processed',
              'canceled',
              'refunded',
              'failed',
              'expired',
            ],
            maxSelect: 1,
            required: true,
          },
          { name: 'status_detail', type: 'text' },
          { name: 'paid_at', type: 'date' },
          {
            name: 'receivable',
            type: 'relation',
            collectionId: 'pbc_177927171',
            maxSelect: 1,
          },
          { name: 'raw_webhook', type: 'json' },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_mpord_mpid ON mp_orders (mp_order_id)',
          'CREATE INDEX idx_mpord_status ON mp_orders (status)',
          'CREATE INDEX idx_mpord_term ON mp_orders (terminal_id)',
          'CREATE INDEX idx_mpord_order ON mp_orders (order)',
        ],
      })
      app.save(ordensCol)

      // agora a relação, com a coleção de destino já existente
      try {
        const col = app.findCollectionByNameOrId('mp_orders')
        if (!col.fields.getByName('terminal')) {
          col.fields.add(
            new RelationField({
              name: 'terminal',
              collectionId: app.findCollectionByNameOrId('mp_terminals').id,
              maxSelect: 1,
            }),
          )
          app.save(col)
        }
      } catch (eRel) {
        console.log('[MIG-0232-REL]', String(eRel).slice(0, 160))
      }
    }

    // ---------------- campos novos em settings ----------------
    const st = app.findCollectionByNameOrId('settings')
    const textos = ['mp_access_token', 'mp_store_id', 'mp_webhook_secret']
    const booleanos = ['mp_sandbox', 'mp_enabled', 'mp_auto_settle']

    let mudouSt = false
    for (let i = 0; i < textos.length; i++) {
      if (!st.fields.getByName(textos[i])) {
        st.fields.add(new TextField({ name: textos[i] }))
        mudouSt = true
      }
    }
    for (let i = 0; i < booleanos.length; i++) {
      if (!st.fields.getByName(booleanos[i])) {
        st.fields.add(new BoolField({ name: booleanos[i] }))
        mudouSt = true
      }
    }
    if (mudouSt) app.save(st)
  },
  (app) => {
    try {
      const st = app.findCollectionByNameOrId('settings')
      const remover = [
        'mp_access_token',
        'mp_store_id',
        'mp_webhook_secret',
        'mp_sandbox',
        'mp_enabled',
        'mp_auto_settle',
      ]
      for (let i = 0; i < remover.length; i++) {
        if (st.fields.getByName(remover[i])) st.fields.removeByName(remover[i])
      }
      app.save(st)
    } catch (_) {}

    try {
      app.delete(app.findCollectionByNameOrId('mp_orders'))
    } catch (_) {}
    try {
      app.delete(app.findCollectionByNameOrId('mp_terminals'))
    } catch (_) {}
  },
)
