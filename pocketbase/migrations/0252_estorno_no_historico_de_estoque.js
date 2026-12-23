/// <reference path="../pb_data/types.d.ts" />
// 0252 — ESTORNO no histórico de estoque
//
// PEDIDO (22/12/2026, voz): "eu adicionei uma unidade do 3255. Tenho que
// deletar ela agora. Como que eu faço?" — a entrada já gravada não tinha como
// desfazer. O estorno devolve a quantidade ao estoque e grava um movimento
// próprio (`estorno`) para ficar auditável, sem apagar nada.
//
// O tipo é um select; só acrescenta o valor novo.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('stock_movements')
    const f = col.fields.getByName('type')
    if (!f) return
    const vals = f.values
    let tem = false
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] === 'estorno') tem = true
    }
    if (!tem) {
      vals.push('estorno')
      f.values = vals
      app.save(col)
      console.log('[0252] estorno adicionado ao select type de stock_movements')
    }
  },
  (app) => {
    // não desfaz: apagar um valor de select com registros usando quebraria
  },
)
