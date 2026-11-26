migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('products')
    if (!col.fields.getByName('images')) {
      col.fields.add(
        new FileField({
          name: 'images',
          maxSelect: 6,
          maxSize: 5242880,
          mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
          thumbs: ['400x400'],
        }),
      )
      app.save(col)
    }
  },
  (app) => {
    const col = app.findCollectionByNameOrId('products')
    const f = col.fields.getByName('images')
    if (f) {
      col.fields.remove(f.id)
      app.save(col)
    }
  },
)
