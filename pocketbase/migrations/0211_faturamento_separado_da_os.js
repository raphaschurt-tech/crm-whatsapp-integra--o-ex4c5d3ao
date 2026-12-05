/// <reference path="../pb_data/types.d.ts" />
// 0211 — Faturar e CANCELAR O FATURAMENTO são coisas diferentes de cancelar a OS
//
// Regra ditada pelo Raphael (05/12, voz):
//   "Eu posso cancelar o faturamento e não a OS. São coisas diferentes. A OS
//    continua do mesmo formato sem faturar. Aí eu mudo algum detalhe e o produto
//    continua reservado. Quando eu faturar novamente, vai dar baixa definitiva
//    de novo. ... Aí eu cancelar a OS toda, aí sim volta pro estoque sem reserva."
//
// Ou seja:
//   • CANCELAR O FATURAMENTO -> volta a peça para RESERVA (a OS continua aberta,
//     o botão Faturar volta, ele pode mudar detalhe e faturar de novo).
//   • CANCELAR A OS          -> devolve ao ESTOQUE (sem reserva nenhuma) e, se
//     estava faturada, estorna a baixa e cancela o título a receber.
//
// Também entra aqui o dinheiro do cartão: a maquininha desconta, e o que cai na
// conta é o líquido — sem isso a conciliação bancária nunca fecha sozinha.
migrate(
  (app) => {
    // ---------------------------------------------------------------- orders
    try {
      const orders = app.findCollectionByNameOrId('orders')

      // Quando o faturamento foi cancelado e o motivo, para não perder a história.
      if (!orders.fields.getByName('billing_cancelled_at')) {
        orders.fields.add(new DateField({ name: 'billing_cancelled_at', required: false }))
      }
      if (!orders.fields.getByName('billing_cancel_reason')) {
        orders.fields.add(
          new TextField({ name: 'billing_cancel_reason', required: false, max: 300 }),
        )
      }
      // Quantas vezes esta OS já foi faturada (faturou, cancelou, faturou de novo).
      if (!orders.fields.getByName('billing_count')) {
        orders.fields.add(new NumberField({ name: 'billing_count', required: false, min: 0 }))
      }
      // Custo da maquininha e o líquido que cai na conta.
      if (!orders.fields.getByName('card_fee_percent')) {
        orders.fields.add(new NumberField({ name: 'card_fee_percent', required: false, min: 0 }))
      }
      if (!orders.fields.getByName('card_fee_amount')) {
        orders.fields.add(new NumberField({ name: 'card_fee_amount', required: false, min: 0 }))
      }
      if (!orders.fields.getByName('net_amount')) {
        orders.fields.add(new NumberField({ name: 'net_amount', required: false, min: 0 }))
      }
      // Código Pix que foi enviado ao cliente, para ele não receber duas vezes.
      if (!orders.fields.getByName('pix_sent_at')) {
        orders.fields.add(new DateField({ name: 'pix_sent_at', required: false }))
      }
      if (!orders.fields.getByName('pix_txid')) {
        orders.fields.add(new TextField({ name: 'pix_txid', required: false, max: 40 }))
      }

      app.save(orders)
      console.log('[0211] orders: campos de faturamento e cartão criados')
    } catch (e) {
      console.log('[0211] orders ERRO: ' + String(e))
    }

    // -------------------------------------------------- accounts_receivable
    try {
      const ar = app.findCollectionByNameOrId('accounts_receivable')

      // O título precisa saber de qual OS veio: é o que permite estornar.
      if (!ar.fields.getByName('order')) {
        ar.fields.add(
          new RelationField({
            name: 'order',
            required: false,
            collectionId: app.findCollectionByNameOrId('orders').id,
            maxSelect: 1,
            cascadeDelete: false,
          }),
        )
      }
      if (!ar.fields.getByName('installment_number')) {
        ar.fields.add(
          new NumberField({ name: 'installment_number', required: false, min: 0, onlyInt: true }),
        )
      }
      if (!ar.fields.getByName('installment_total')) {
        ar.fields.add(
          new NumberField({ name: 'installment_total', required: false, min: 0, onlyInt: true }),
        )
      }
      if (!ar.fields.getByName('order_code')) {
        ar.fields.add(new TextField({ name: 'order_code', required: false, max: 40 }))
      }
      app.save(ar)
      console.log('[0211] accounts_receivable: vínculo com a OS e parcelas')
    } catch (e) {
      console.log('[0211] accounts_receivable ERRO: ' + String(e))
    }

    // ------------------------------------------------------------- customers
    try {
      const cust = app.findCollectionByNameOrId('customers')
      // "Não é todos os clientes que recebe boleto" — boleto é liberado por
      // cliente, não para a base inteira.
      if (!cust.fields.getByName('allows_boleto')) {
        cust.fields.add(new BoolField({ name: 'allows_boleto', required: false }))
      }
      app.save(cust)
      console.log('[0211] customers: campo allows_boleto criado')
    } catch (e) {
      console.log('[0211] customers ERRO: ' + String(e))
    }

    // -------------------------------------------------------------- settings
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('pix_key')) {
        st.fields.add(new TextField({ name: 'pix_key', required: false, max: 200 }))
      }
      if (!st.fields.getByName('pix_receipt_name')) {
        st.fields.add(new TextField({ name: 'pix_receipt_name', required: false, max: 100 }))
      }
      if (!st.fields.getByName('pix_receipt_city')) {
        st.fields.add(new TextField({ name: 'pix_receipt_city', required: false, max: 60 }))
      }
      // Tabela de taxa da maquininha por número de parcelas, em JSON:
      // {"1":3.19,"2":5.09,"3":6.09,...}. Fica em settings para ele ajustar
      // quando a maquininha mudar de taxa, sem mexer em código.
      if (!st.fields.getByName('card_fee_table')) {
        st.fields.add(new TextField({ name: 'card_fee_table', required: false, max: 500 }))
      }
      app.save(st)
      console.log('[0211] settings: campos de Pix e taxa da maquininha')
    } catch (e) {
      console.log('[0211] settings ERRO: ' + String(e))
    }
  },
  (app) => {},
)
