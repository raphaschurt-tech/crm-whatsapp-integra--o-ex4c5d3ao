// 0273 — Campo da trava antilaco do botao de faturar.
//
// O hook `faturar_enfileira_fiscal.js` salva a propria OS e, ao salvar, e
// chamado de novo. Sem uma marca no registro ele reentra indefinidamente — foi
// o que derrubou o backend no teste de 24/12 19:23.
//
// `orders.fiscal_hook_em` guarda "<status>|<documento>" da ultima passagem do
// hook. Se o hook acordar com a mesma assinatura, sai imediatamente.
migrate(
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('orders')
      let existe = false
      try {
        existe = !!col.fields.getByName('fiscal_hook_em')
      } catch (_) {
        existe = false
      }
      if (!existe) {
        col.fields.add(new TextField({ name: 'fiscal_hook_em', max: 40 }))
        app.save(col)
        console.log('[0273] orders.fiscal_hook_em criado')
      } else {
        console.log('[0273] orders.fiscal_hook_em ja existe')
      }
    } catch (err) {
      console.log('[0273-ERR] ' + String(err).slice(0, 200))
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('orders')
      col.fields.removeByName('fiscal_hook_em')
      app.save(col)
    } catch (_) {}
  },
)
