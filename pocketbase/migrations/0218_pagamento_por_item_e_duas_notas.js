/// <reference path="../pb_data/types.d.ts" />
// 0218 — Formas de pagamento por item + duas notas na mesma OS + tributação por produto
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Formas de pagamento: transferência eu acho que tem que apagar. E débito.
//    Crédito em uma vez, tem que colocar lá — crédito à vista. Aí crédito
//    parcelado: duas vezes, três vezes, quatro vezes. E aí eu vou te passar os
//    valores. Crédito em duas, três e quatro SEM JUROS, que é o que a gente paga,
//    pra calcular isso na conciliação bancária."
//
//   "Boleto: sete dias, dez dias, quatorze, vinte e oito. E quatorze/vinte e oito
//    e quarenta e dois. Essas são as modalidades de boleto, que na hora que a
//    gente seleciona aqui, na remessa já vai enviar pro banco corretamente."
//
//   "Documentos: eu teria que conseguir selecionar nota fiscal de produto E nota
//    fiscal de serviço. Os dois. O que não dá pra selecionar é romaneio E nota
//    fiscal. A não ser se criar romaneio serviço, romaneio produto. Seria quatro
//    modalidades: só produto, só serviço, romaneio pros dois, ou as duas notas."
//
//   "Como é que eu faço pra saber qual é a quantidade de cada produto que vai ser
//    pago em débito, à vista e crédito quatro vezes? Eu preciso saber isso."
//    -> por isso o pagamento é POR ITEM, e não um só para a OS inteira: a taxa da
//       maquininha é diferente em cada modalidade, e o líquido tem que somar certo.
//
//   "Uma tributação dentro do cadastro de produto: certos produtos são isentos,
//    outros tem redução de 18% do valor do imposto e alguns outros tem ST."
migrate(
  (app) => {
    // ------------------------------------------------ 1. produto: tributação
    try {
      const prod = app.findCollectionByNameOrId('products')
      if (!prod.fields.getByName('tax_status')) {
        prod.fields.add(
          new SelectField({
            name: 'tax_status',
            required: false,
            maxSelect: 1,
            values: ['tributado', 'isento', 'nao_tributado', 'st', 'reducao_18', 'reducao_7'],
          }),
        )
      }
      if (!prod.fields.getByName('tax_note')) {
        prod.fields.add(new TextField({ name: 'tax_note', required: false, max: 200 }))
      }
      app.save(prod)
      console.log('[0218] products: tax_status + tax_note')
    } catch (e) {
      console.log('[0218] products ERRO: ' + String(e))
    }

    // ------------------------ 2. OS: duas notas + divisão de pagamento por item
    try {
      const ord = app.findCollectionByNameOrId('orders')

      // fiscal_document passa a aceitar as DUAS notas na mesma OS.
      const campoFiscal = ord.fields.getByName('fiscal_document')
      if (campoFiscal) {
        campoFiscal.values = ['romaneio', 'nfse', 'nfe', 'nfse_nfe']
      }

      if (!ord.fields.getByName('payment_split')) {
        // JSON: [{ item_id, sku, qty, method, installments, percent, amount }]
        ord.fields.add(new TextField({ name: 'payment_split', required: false, max: 20000 }))
      }
      if (!ord.fields.getByName('boleto_term_days')) {
        ord.fields.add(new NumberField({ name: 'boleto_term_days', required: false, min: 0 }))
      }
      if (!ord.fields.getByName('boleto_terms')) {
        // Ex.: "14/28" ou "14/28/42" — os vencimentos escolhidos.
        ord.fields.add(new TextField({ name: 'boleto_terms', required: false, max: 100 }))
      }
      app.save(ord)
      console.log('[0218] orders: payment_split + boleto + fiscal_document nfse_nfe')
    } catch (e) {
      console.log('[0218] orders ERRO: ' + String(e))
    }

    // ------------------------------- 3. tabela de taxas e prazos de boleto
    try {
      const st = app.findCollectionByNameOrId('settings')

      if (!st.fields.getByName('card_fee_table')) {
        st.fields.add(new TextField({ name: 'card_fee_table', required: false, max: 2000 }))
      }
      if (!st.fields.getByName('boleto_terms')) {
        // Modalidades de boleto que ele usa, separadas por vírgula.
        st.fields.add(new TextField({ name: 'boleto_terms', required: false, max: 300 }))
      }
      if (!st.fields.getByName('payment_methods')) {
        // Quais formas de pagamento a tela mostra (transferência sai da lista).
        st.fields.add(new TextField({ name: 'payment_methods', required: false, max: 500 }))
      }
      app.save(st)
      console.log('[0218] settings: card_fee_table / boleto_terms / payment_methods')
    } catch (e) {
      console.log('[0218] settings ERRO: ' + String(e))
    }
  },
  (app) => {},
)
