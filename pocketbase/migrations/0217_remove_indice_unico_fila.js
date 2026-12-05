/// <reference path="../pb_data/types.d.ts" />
// 0217 — remove o índice único composto errado da fiscal_queue
//
// A 0214 criou `CREATE UNIQUE INDEX idx_fq_doc_number ON fiscal_queue
// (document_type, series, number)` e o PocketBase passou a recusar TODO registro
// com "Value must be unique" em cada campo, como se cada coluna tivesse de ser
// única sozinha. A regra de "não repetir número" já é feita na rota
// /fiscal/enfileirar (consulta antes de gravar), que devolve mensagem clara.
//
// Aqui o índice sai; ficam só os índices simples de busca.
migrate(
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('fiscal_queue')
      col.indexes = [
        'CREATE INDEX idx_fq_status ON fiscal_queue (status)',
        'CREATE INDEX idx_fq_order ON fiscal_queue (order)',
      ]
      app.save(col)
      console.log('[0217] fiscal_queue: indice unico composto removido')
    } catch (e) {
      console.log('[0217] ERRO: ' + String(e))
    }
  },
  (app) => {},
)
