migrate(
  (app) => {
    // 0247 — CURVA ABC (planilha abc_produto_2026.xls, enviada pelo Raphael 22/12/2026)
    //
    // Ele pediu para guardar a curva: "isso é um dado importante para você
    // salvar e as novas vendas você vai fazer o cruzamento com ela... a gente
    // vai precisar repor estoque, fazer produção". E para priorizar os A nas
    // fileiras 3-4-5 (nivel do olho, sem escada).
    //
    // Campos em products:
    //   abc_class    -> A (80% das vendas), B (ate 95%), C (resto)
    //   abc_qty_sold -> quantidade vendida no periodo da planilha (2026)
    //   abc_updated_at -> quando a curva foi importada
    const col = app.findCollectionByNameOrId('products')
    let changed = false
    if (!col.fields.getByName('abc_class')) {
      col.fields.add(new SelectField({ name: 'abc_class', values: ['A', 'B', 'C'], maxSelect: 1 }))
      changed = true
    }
    if (!col.fields.getByName('abc_qty_sold')) {
      col.fields.add(new NumberField({ name: 'abc_qty_sold' }))
      changed = true
    }
    if (!col.fields.getByName('abc_updated_at')) {
      col.fields.add(new TextField({ name: 'abc_updated_at' }))
      changed = true
    }
    if (changed) app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('products')
      if (col.fields.getByName('abc_class')) col.fields.removeByName('abc_class')
      if (col.fields.getByName('abc_qty_sold')) col.fields.removeByName('abc_qty_sold')
      if (col.fields.getByName('abc_updated_at')) col.fields.removeByName('abc_updated_at')
      app.save(col)
    } catch (_) {}
  },
)
