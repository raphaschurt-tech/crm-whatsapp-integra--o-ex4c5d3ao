migrate(
  (app) => {
    // 0251 — ENTRADA POR FOTO DA OS (pedido do Raphael, 22/12/2026, noite:
    //   "pode: B — entrada pela foto da OS, com a trava de duplicidade").
    //
    // A OS vem FISICA junto com a peca (nao existe OS digital para capturar).
    // Ele fotografa e anexa na sessao de entrada. A foto fica guardada na
    // sessao, junto com os itens bipados, como PROVA do que chegou.
    //
    // A TRAVA DE DUPLICIDADE tem duas pontas:
    //   1. mesma OS (origin='os' + reference) ja finalizada -> avisa e nao deixa
    //      abrir outra sessao igual sem confirmar;
    //   2. ao finalizar, produto que ja tem movimentacao de entrada com a mesma
    //      referencia -> NAO soma de novo, sai no relatorio como "ja lancado".
    const col = app.findCollectionByNameOrId('stock_entry_sessions')
    let changed = false

    if (!col.fields.getByName('photo')) {
      col.fields.add(
        new FileField({
          name: 'photo',
          maxSelect: 1,
          maxSize: 8 * 1024 * 1024,
          mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
        }),
      )
      changed = true
    }
    if (!col.fields.getByName('photo_at')) {
      col.fields.add(new TextField({ name: 'photo_at' }))
      changed = true
    }
    if (!col.fields.getByName('duplicata_de')) {
      // code da sessao anterior quando ele confirmou abrir mesmo assim
      col.fields.add(new TextField({ name: 'duplicata_de' }))
      changed = true
    }
    if (changed) app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('stock_entry_sessions')
      if (col.fields.getByName('photo')) col.fields.removeByName('photo')
      if (col.fields.getByName('photo_at')) col.fields.removeByName('photo_at')
      if (col.fields.getByName('duplicata_de')) col.fields.removeByName('duplicata_de')
      app.save(col)
    } catch (_) {}
  },
)
