/// <reference path="../pb_data/types.d.ts" />
// 0234 — Faturar parcial: a OS fica aberta com o que sobra
//
// PEDIDO DO RAPHAEL (14/12/2026, voz):
//   "o cliente vai levar uma parte das peças, outras não ficaram prontas ainda,
//    e ele vai acertar só uma parte. Nesse caso, seria faturar parcialmente: aí
//    selecionaria o que ele ia pagar, e ficaria a OS aberta do restante."
//
// O que muda:
//   orders.commercial_status ganha o valor 'parcial'
//   orders.partial_billed_at      quando foi a última fatura parcial
//   orders.partial_billed_count   quantas vezes já faturou parte
//
// O controle de quanto de cada item já foi faturado já existe:
// order_items.quantity_fulfilled. É por ele que se sabe o que sobrou.

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('orders')

    // 1. o status 'parcial' no select
    try {
      const f = col.fields.getByName('commercial_status')
      if (f) {
        const vals = Array.isArray(f.values) ? f.values.slice() : []
        if (vals.indexOf('parcial') < 0) {
          vals.push('parcial')
          f.values = vals
          app.save(col)
        }
      }
    } catch (eSt) {
      console.log('[MIG-0234-STATUS]', String(eSt).slice(0, 160))
    }

    // 2. os campos de controle
    let mudou = false
    if (!col.fields.getByName('partial_billed_at')) {
      col.fields.add(new DateField({ name: 'partial_billed_at' }))
      mudou = true
    }
    if (!col.fields.getByName('partial_billed_count')) {
      col.fields.add(new NumberField({ name: 'partial_billed_count' }))
      mudou = true
    }
    if (mudou) app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('orders')
      const rem = ['partial_billed_at', 'partial_billed_count']
      for (let i = 0; i < rem.length; i++) {
        if (col.fields.getByName(rem[i])) col.fields.removeByName(rem[i])
      }
      const f = col.fields.getByName('commercial_status')
      if (f && Array.isArray(f.values)) {
        f.values = f.values.filter(function (v) {
          return v !== 'parcial'
        })
      }
      app.save(col)
    } catch (_) {}
  },
)
