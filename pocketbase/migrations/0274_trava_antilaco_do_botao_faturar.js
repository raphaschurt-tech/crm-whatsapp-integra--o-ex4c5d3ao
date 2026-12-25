// 0274 — Campo da trava antilaco do botao de faturar.
//
// O hook `faturar_enfileira_fiscal.js` salva a propria OS e, ao salvar, e
// chamado de novo. Sem uma marca no registro ele reentra indefinidamente — foi
// o que derrubou o backend no teste de 24/12 19:23.
//
// `orders.fiscal_hook_em` guarda "<status>|<documento>" da ultima passagem do
// hook. Se o hook acordar com a mesma assinatura, sai imediatamente.
//
// NOTA DE NUMERACAO (25/12): este arquivo foi escrito como 0273 na arvore, mas
// o banco registrou como 0274 — o deploy pulou um ordinal porque o 0271 ja
// estava ocupado por outra migration. O arquivo foi renomeado para casar com o
// banco; sem isso o deploy reexecutaria a migration a cada publish.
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
        console.log('[0274] orders.fiscal_hook_em criado')
      } else {
        console.log('[0274] orders.fiscal_hook_em ja existe')
      }
    } catch (err) {
      console.log('[0274-ERR] ' + String(err).slice(0, 200))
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
