/// <reference path="../pb_data/types.d.ts" />
// 0191 — Fila de ingestão de NF-e (processamento em segundo plano)
//
// PROBLEMA: a rota /backend/v1/dfe/ingest chamava /backend/v1/nfe/upload de forma
// SINCRONA. O pipeline inteiro (parse, fornecedor, item a item, casamento com
// 6.140 produtos, contas a pagar por parcela) rodava dentro de UM pedido HTTP e
// estourava o tempo limite -> 500 e o worker parava o lote inteiro.
//
// SOLUÇÃO: uma fila. A rota só grava o XML e responde na hora. Um cron processa
// 1 nota por minuto, cada uma em seu próprio pedido, com retentativa.
migrate(
  (app) => {
    // ---------- nova coleção: fila de ingestão ----------
    let col = null
    try {
      col = app.findCollectionByNameOrId('nfe_ingest_queue')
    } catch (_) {
      col = null
    }

    if (!col) {
      col = new Collection()
      col.name = 'nfe_ingest_queue'
      col.type = 'base'
      col.listRule = null
      col.viewRule = null
      col.createRule = null
      col.updateRule = null
      col.deleteRule = null

      col.fields.add(new TextField({ name: 'access_key', max: 60 }))
      col.fields.add(new TextField({ name: 'nsu', max: 20 }))
      col.fields.add(new TextField({ name: 'source_channel', max: 40 }))
      col.fields.add(new TextField({ name: 'status', max: 20 }))
      col.fields.add(new NumberField({ name: 'attempts' }))
      col.fields.add(new TextField({ name: 'last_error', max: 2000 }))
      col.fields.add(new DateField({ name: 'processed_at' }))
      col.fields.add(new EditorField({ name: 'xml_payload' }))
      col.fields.add(new JSONField({ name: 'extra' }))
      col.fields.add(new AutodateField({ name: 'created', onCreate: true }))
      col.fields.add(new AutodateField({ name: 'updated', onCreate: true, onUpdate: true }))

      col.indexes = [
        'CREATE INDEX idx_nfeinq_status ON nfe_ingest_queue (status)',
        'CREATE INDEX idx_nfeinq_access_key ON nfe_ingest_queue (access_key)',
      ]

      app.save(col)
    }

    // ---------- marca d'agua do ponteiro do worker DF-e ----------
    // Campos para o worker conferir se a ultima entrega dele foi aceita na fila.
    let ptr = null
    try {
      ptr = app.findCollectionByNameOrId('dfe_pointer_state')
    } catch (_) {
      ptr = null
    }

    if (ptr) {
      let mudou = false
      try {
        if (!ptr.fields.getByName('last_queue_at')) {
          ptr.fields.add(new TextField({ name: 'last_queue_at', max: 40 }))
          mudou = true
        }
        if (!ptr.fields.getByName('queued_last')) {
          ptr.fields.add(new NumberField({ name: 'queued_last' }))
          mudou = true
        }
      } catch (_) {}
      if (mudou) {
        app.save(ptr)
      }
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('nfe_ingest_queue')
      if (col) app.delete(col)
    } catch (_) {}
  },
)
