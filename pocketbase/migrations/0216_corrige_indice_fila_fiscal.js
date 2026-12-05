/// <reference path="../pb_data/types.d.ts" />
// 0216 — o índice único da fiscal_queue estava errado
//
// A 0214 criou:
//   CREATE UNIQUE INDEX idx_fq_doc_number ON fiscal_queue (document_type, series, number)
//
// e o PocketBase recusou todo registro com "Value must be unique" em CADA campo,
// como se cada coluna tivesse de ser única sozinha. O índice precisa ser uma
// chave composta explícita no schema (indexes usando o formato do PocketBase).
migrate(
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('fiscal_queue')
      col.indexes = [
        'CREATE INDEX idx_fq_status ON fiscal_queue (status)',
        'CREATE INDEX idx_fq_order ON fiscal_queue (order)',
        'CREATE UNIQUE INDEX idx_fq_doc_number ON fiscal_queue (document_type, series, number)',
      ]
      app.save(col)
      console.log('[0216] fiscal_queue: indices recriados')
    } catch (e) {
      console.log('[0216] ERRO: ' + String(e))
    }
  },
  (app) => {},
)
