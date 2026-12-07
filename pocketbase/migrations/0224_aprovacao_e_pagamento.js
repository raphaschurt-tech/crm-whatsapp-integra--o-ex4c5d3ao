/// <reference path="../pb_data/types.d.ts" />
// 0224 — APROVACAO PELO LINK, PAGAMENTO E ENTREGA
//
// PEDIDO DO RAPHAEL (06/12/2026, voz):
//   "o cliente aprovou, eu queria saber como que ele ia aprovar. Como voce
//    identifica que ele aprovou?... E ele aprovou, ai tudo bem, ai manda sozinho
//    a OS, que a OS imprime."
//   "ele coloca a forma de pagamento no orcamento e no final la o botao aprovar."
//   "vai ter que ter um botao tambem dizendo 'definir depois e aprovar', porque as
//    vezes o cliente nao sabe como vai pagar naquele momento."
//   "as vezes o cliente pagou mas a peca dele ainda ta la" -> pago != entregue
//
// CAMPOS NOVOS
//   quotes.define_later .......... aprovou sem escolher forma de pagamento
//   quotes.approved_at ........... quando o cliente aprovou
//   quotes.approved_how ......... 'link' | 'interno'
//   quotes.rejected_at ........... quando recusou
//   quotes.rejection_reason ...... o que ele escreveu ao recusar
//   orders.payment_confirmed_at .. quando o dinheiro entrou
//   orders.payment_provider ...... 'mercadopago' | 'manual'
//   orders.payment_provider_id ... id da cobranca no gateway
//   orders.delivered_at .......... quando a peca saiu
//   orders.ready_notified_at ..... quando avisamos "esta pronto"
migrate(
  (app) => {
    const quotes = app.findCollectionByNameOrId('quotes')
    if (!quotes.fields.getByName('define_later')) {
      quotes.fields.add(new BoolField({ name: 'define_later' }))
    }
    if (!quotes.fields.getByName('approved_at')) {
      quotes.fields.add(new DateField({ name: 'approved_at' }))
    }
    if (!quotes.fields.getByName('approved_how')) {
      quotes.fields.add(new TextField({ name: 'approved_how', max: 20 }))
    }
    if (!quotes.fields.getByName('rejected_at')) {
      quotes.fields.add(new DateField({ name: 'rejected_at' }))
    }
    if (!quotes.fields.getByName('rejection_reason')) {
      quotes.fields.add(new TextField({ name: 'rejection_reason', max: 500 }))
    }
    app.save(quotes)

    const orders = app.findCollectionByNameOrId('orders')
    if (!orders.fields.getByName('payment_confirmed_at')) {
      orders.fields.add(new DateField({ name: 'payment_confirmed_at' }))
    }
    if (!orders.fields.getByName('payment_provider')) {
      orders.fields.add(new TextField({ name: 'payment_provider', max: 30 }))
    }
    if (!orders.fields.getByName('payment_provider_id')) {
      orders.fields.add(new TextField({ name: 'payment_provider_id', max: 80 }))
    }
    if (!orders.fields.getByName('delivered_at')) {
      orders.fields.add(new DateField({ name: 'delivered_at' }))
    }
    if (!orders.fields.getByName('ready_notified_at')) {
      orders.fields.add(new DateField({ name: 'ready_notified_at' }))
    }
    app.save(orders)

    console.log('[0224] aprovacao pelo link + pagamento/entrega/aviso criados')
  },
  (app) => {
    const quotes = app.findCollectionByNameOrId('quotes')
    const qn = ['define_later', 'approved_at', 'approved_how', 'rejected_at', 'rejection_reason']
    for (let i = 0; i < qn.length; i++) {
      const f = quotes.fields.getByName(qn[i])
      if (f) quotes.fields.removeById(f.id)
    }
    app.save(quotes)

    const orders = app.findCollectionByNameOrId('orders')
    const on = [
      'payment_confirmed_at',
      'payment_provider',
      'payment_provider_id',
      'delivered_at',
      'ready_notified_at',
    ]
    for (let i = 0; i < on.length; i++) {
      const f = orders.fields.getByName(on[i])
      if (f) orders.fields.removeById(f.id)
    }
    app.save(orders)
  },
)
