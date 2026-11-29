migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('products')
    if (!col.fields.getByName('original_code')) {
      col.fields.add(new TextField({ name: 'original_code', max: 200 }))
      app.save(col)
    }
  },
  (app) => {
    const col = app.findCollectionByNameOrId('products')
    const f = col.fields.getByName('original_code')
    if (f) {
      col.fields.remove(f.id)
      app.save(col)
    }
  },
)
