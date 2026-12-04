/// <reference path="../pb_data/types.d.ts" />
// 0208 — Número obrigatório que vale ZERO é recusado pelo PocketBase
//
// PROVADO EM TESTE (04/12, chamada real a /backend/v1/orders/convert):
//   {"success":false,"error":"Erro na transação de conversão da OS:
//    quantity_reserved: cannot be blank."}
//
// A causa não é o hook: no PocketBase, um campo `number` com `required: true`
// recusa o valor 0, porque trata zero como "vazio". Isso quebra três casos
// LEGÍTIMOS da OS que ele desenhou:
//
//   quantity_reserved = 0  -> produto sem estoque (só 1 unidade e outra OS já
//                             reservou). A OS abre e avisa, não trava.
//   unit_price        = 0  -> linha de CORTESIA (ele pediu linha de R$ 0,00)
//   line_total        = 0  -> o total dessa mesma cortesia
//
// Por isso os três deixam de ser obrigatórios. Quem garante que existe valor é
// o código que cria a linha, não a restrição do banco.
migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('order_items')
    } catch (_) {
      return
    }

    const alvos = ['quantity_reserved', 'unit_price', 'line_total']
    for (let i = 0; i < alvos.length; i++) {
      const f = col.fields.getByName(alvos[i])
      if (f && f.required) {
        f.required = false
        console.log('[0208] ' + alvos[i] + ' deixa de ser obrigatorio (zero e valor valido)')
      }
    }
    app.save(col)
  },
  (app) => {},
)
