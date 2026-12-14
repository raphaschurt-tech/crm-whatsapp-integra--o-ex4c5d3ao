/// <reference path="../pb_data/types.d.ts" />
// 0233 — Conferência da taxa do Mercado Pago (o alarme do financeiro)
//
// PEDIDO DO RAPHAEL (14/12/2026, voz — cobrando):
//   "eu já falei que eu não vou conferir nada aqui, tem que ser conferido em
//    outro lugar, no financeiro... a conciliação bancária tem que olhar se a
//    taxa do valor total descontando a taxa cai o valor certo na conta."
//
//   E antes: "se cobrar mais do que tá a taxa configurada, tem um alarme,
//   uma mensagem dizendo: ó, a taxa tá errada, tá fora do que a gente acordou."
//
// Traduzindo: o CRM tem que comparar SOZINHO a taxa que o Mercado Pago cobrou
// com a tabela combinada, e gritar no financeiro quando vier acima. Nunca no
// balcão, nunca pedindo para ele conferir.
//
// A taxa real vem de `fee_details` no pagamento do Mercado Pago — conferido na
// API em 14/12: {"amount": 0.83, "fee_payer": "collector", "type": "mercadopago_fee"}.
// `net_received_amount` vem nulo nessa conta, então a taxa é a soma dos
// fee_details com fee_payer = collector.
//
// Coleção criada:
//   fee_audits — uma linha por conferência, com o esperado, o real e a diferença.

migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('fee_audits')
    } catch (_) {
      col = null
    }

    if (!col) {
      col = new Collection({
        name: 'fee_audits',
        type: 'base',
        // Só admin (financeiro) vê. O balcão não precisa nem enxergar.
        listRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        viewRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        fields: [
          // de onde veio a conferência
          { name: 'source', type: 'select', values: ['mercadopago'], maxSelect: 1 },
          { name: 'mp_payment_id', type: 'text' },
          { name: 'mp_order_id', type: 'text' },
          { name: 'order', type: 'relation', collectionId: 'pbc_3527180448', maxSelect: 1 },
          { name: 'order_code', type: 'text', max: 40 },
          { name: 'mp_order_rec', type: 'relation', collectionId: 'pbc_36618310', maxSelect: 1 },

          // o pagamento
          { name: 'paid_at', type: 'date' },
          { name: 'payment_method', type: 'text' }, // master, visa, debito...
          { name: 'payment_type', type: 'text' }, // credit_card / debit_card
          { name: 'installments', type: 'number', onlyInt: true },
          { name: 'amount', type: 'number' },

          // a conta da taxa
          { name: 'fee_real', type: 'number' },
          { name: 'percent_real', type: 'number' },
          { name: 'percent_esperado', type: 'number' },
          { name: 'fee_esperado', type: 'number' },
          { name: 'diferenca_valor', type: 'number' },
          { name: 'diferenca_pp', type: 'number' }, // pontos percentuais

          // o veredito
          {
            name: 'status',
            type: 'select',
            values: ['ok', 'acima', 'abaixo', 'sem_tabela', 'erro'],
            maxSelect: 1,
            required: true,
          },
          { name: 'alarme', type: 'bool' },
          { name: 'mensagem', type: 'text' },
          { name: 'resolvido', type: 'bool' },
          { name: 'resolvido_nota', type: 'text' },
          { name: 'raw', type: 'json' },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_feeaudit_payment ON fee_audits (mp_payment_id)',
          'CREATE INDEX idx_feeaudit_status ON fee_audits (status)',
          'CREATE INDEX idx_feeaudit_alarme ON fee_audits (alarme)',
          'CREATE INDEX idx_feeaudit_paid ON fee_audits (paid_at)',
        ],
      })
      app.save(col)
    }

    // Guarda a taxa real também na cobrança, para a tela da maquininha mostrar
    // depois que o webhook chegar.
    try {
      const ord = app.findCollectionByNameOrId('mp_orders')
      const novos = [
        { name: 'fee_real', type: 'number' },
        { name: 'percent_real', type: 'number' },
        { name: 'taxa_auditada', type: 'bool' },
      ]
      let mudou = false
      for (let i = 0; i < novos.length; i++) {
        const n = novos[i]
        if (!ord.fields.getByName(n.name)) {
          if (n.type === 'number') ord.fields.add(new NumberField({ name: n.name }))
          else ord.fields.add(new BoolField({ name: n.name }))
          mudou = true
        }
      }
      if (mudou) app.save(ord)
    } catch (eOrd) {
      console.log('[MIG-0233-ORD]', String(eOrd).slice(0, 160))
    }

    // Tolerância do alarme: acima disso, alarma. Abaixo de 0,05 ponto percentual
    // é arredondamento, não é cobrança errada.
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('mp_fee_tolerance_pp')) {
        st.fields.add(new NumberField({ name: 'mp_fee_tolerance_pp' }))
      }
      if (!st.fields.getByName('mp_fee_audit_enabled')) {
        st.fields.add(new BoolField({ name: 'mp_fee_audit_enabled' }))
      }
      app.save(st)
    } catch (eSt) {
      console.log('[MIG-0233-ST]', String(eSt).slice(0, 160))
    }
  },
  (app) => {
    try {
      const st = app.findCollectionByNameOrId('settings')
      const rem = ['mp_fee_tolerance_pp', 'mp_fee_audit_enabled']
      for (let i = 0; i < rem.length; i++) {
        if (st.fields.getByName(rem[i])) st.fields.removeByName(rem[i])
      }
      app.save(st)
    } catch (_) {}

    try {
      const ord = app.findCollectionByNameOrId('mp_orders')
      const rem = ['fee_real', 'percent_real', 'taxa_auditada']
      for (let i = 0; i < rem.length; i++) {
        if (ord.fields.getByName(rem[i])) ord.fields.removeByName(rem[i])
      }
      app.save(ord)
    } catch (_) {}

    try {
      app.delete(app.findCollectionByNameOrId('fee_audits'))
    } catch (_) {}
  },
)
