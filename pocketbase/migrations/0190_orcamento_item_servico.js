migrate(
  (app) => {
    // SERVICO NO ORCAMENTO (pedido do Raphael, 27/11)
    // Hoje o orcamento so aceita produto do catalogo. Ele precisa lancar mao de
    // obra junto — troca de bucha, montagem de bandeja, alinhamento — com
    // descricao livre, porque o servico varia de caso para caso.
    //
    // Desenho: o item de orcamento pode ser PRODUTO ou SERVICO.
    //   - item_type = 'produto' -> usa o campo product (relation), como hoje
    //   - item_type = 'servico' -> usa service_description (texto livre)
    // Nunca os dois: o valor vem de unit_price * quantity nos dois casos.
    const col = app.findCollectionByNameOrId('quote_items')

    if (!col.fields.getByName('item_type')) {
      col.fields.add(
        new SelectField({
          name: 'item_type',
          values: ['produto', 'servico'],
          maxSelect: 1,
        }),
      )
    }

    // Descricao livre do servico (o que ele digita na hora)
    if (!col.fields.getByName('service_description')) {
      col.fields.add(new TextField({ name: 'service_description', required: false }))
    }

    // Aponta para o cadastro de servico quando o servico escolhido ja existe
    // na lista (services). Fica vazio quando e digitacao livre.
    if (!col.fields.getByName('service')) {
      col.fields.add(
        new RelationField({
          name: 'service',
          collectionId: app.findCollectionByNameOrId('services').id,
          maxSelect: 1,
          required: false,
          cascadeDelete: false,
        }),
      )
    }

    app.save(col)

    // Todo item que ja existe e produto — marca, para o codigo novo nao
    // precisar adivinhar. O default cobre os novos.
    let marcados = 0
    try {
      const todos = app.findRecordsByFilter('quote_items', '', '-created', 100000, 0)
      for (const rec of todos) {
        if (!rec.get('item_type')) {
          rec.set('item_type', 'produto')
          app.save(rec)
          marcados++
        }
      }
    } catch (eMar) {
      console.log('[MIGR-0190-MARCAR-ERR]', String(eMar).slice(0, 200))
    }
    console.log('[MIGR-0190] itens marcados como produto: ' + marcados)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('quote_items')
    const nomes = ['item_type', 'service_description', 'service']
    for (const n of nomes) {
      const f = col.fields.getByName(n)
      if (f) col.fields.remove(f.id)
    }
    app.save(col)
  },
)
