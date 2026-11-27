/// <reference path="../pb_data/types.d.ts" />
// 0191 — Fila de ingestão de NF-e (processamento em segundo plano)
//
// PROBLEMA: /backend/v1/dfe/ingest chamava /backend/v1/nfe/upload de forma
// SINCRONA. Todo o pipeline (parse, fornecedor, item a item, casamento com
// 6.140 produtos, contas a pagar por parcela) rodava dentro de UM pedido HTTP
// e estourava o tempo limite -> 500 e o worker parava o lote inteiro.
//
// SOLUÇÃO: uma fila. A rota grava o XML e responde na hora; um cron processa
// 1 nota por minuto, cada uma em seu próprio pedido, com retentativa.
migrate(
  (app) => {
    let existe = false
    try {
      app.findCollectionByNameOrId('nfe_ingest_queue')
      existe = true
    } catch (_) {
      existe = false
    }

    if (!existe) {
      const fila = new Collection({
        name: 'nfe_ingest_queue',
        type: 'base',
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          { name: 'access_key', type: 'text', max: 60 },
          { name: 'nsu', type: 'text', max: 20 },
          { name: 'source_channel', type: 'text', max: 40 },
          { name: 'status', type: 'text', max: 20 },
          { name: 'attempts', type: 'number' },
          { name: 'last_error', type: 'text', max: 2000 },
          { name: 'processed_at', type: 'date' },
          { name: 'xml_payload', type: 'editor' },
          { name: 'extra', type: 'json' },
          { name: 'created', type: 'autodate', onCreate: true },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_nfeinq_status ON nfe_ingest_queue (status)',
          'CREATE INDEX idx_nfeinq_access_key ON nfe_ingest_queue (access_key)',
        ],
      })
      app.save(fila)
    }

    // ---------- campos de controle no ponteiro do worker DF-e ----------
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
      if (mudou) app.save(ptr)
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('nfe_ingest_queue')
      if (col) app.delete(col)
    } catch (_) {}
  },
)
