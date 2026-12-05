/// <reference path="../pb_data/types.d.ts" />
// 0210 — Quantidade efetivamente atendida na linha da OS
//
// Quando a OS é faturada, a peça saiu. `quantity_reserved` volta a 0 (a reserva
// foi consumida) e sobrava a pergunta: "quantas unidades desta linha foram
// entregues de verdade?" — importante para faturar parcial e para conferir a
// OS depois.
//
// `quantity_fulfilled` guarda isso. Fica 0 enquanto a OS está aberta.
migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('order_items')
    } catch (_) {
      return
    }
    if (col.fields.getByName('quantity_fulfilled')) return

    col.fields.add(new NumberField({ name: 'quantity_fulfilled', required: false, min: 0 }))
    app.save(col)
    console.log('[0210] campo quantity_fulfilled criado em order_items')
  },
  (app) => {},
)
