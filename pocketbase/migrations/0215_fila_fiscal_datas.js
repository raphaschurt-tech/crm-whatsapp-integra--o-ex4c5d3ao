/// <reference path="../pb_data/types.d.ts" />
// 0215 — fiscal_queue precisa de created/updated
//
// A coleção foi criada na 0214 sem os campos autodate, então qualquer ordenação
// por `created` devolvia HTTP 400 ("Something went wrong"). Sem data não se sabe
// qual trabalho da fila é o mais antigo — e a ordem da fila importa.
migrate(
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('fiscal_queue')
      if (!col.fields.getByName('created')) {
        col.fields.add(new AutodateField({ name: 'created', onCreate: true, onUpdate: false }))
      }
      if (!col.fields.getByName('updated')) {
        col.fields.add(new AutodateField({ name: 'updated', onCreate: true, onUpdate: true }))
      }
      app.save(col)
      console.log('[0215] fiscal_queue: created/updated')
    } catch (e) {
      console.log('[0215] ERRO: ' + String(e))
    }
  },
  (app) => {},
)
