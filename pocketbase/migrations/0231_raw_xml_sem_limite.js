migrate(
  (app) => {
    // ==========================================================
    // 0231 — raw_xml dos eventos da SEFAZ sem limite de 5000 chars
    // ----------------------------------------------------------
    // O QUE ACONTECIA (log real da maquina dele, 30/11 a 10/12):
    //   [DFE-EVENT-ERR 500]
    //   {"data":{"raw_xml":{"code":"validation_max_text_constraint",
    //     "message":"Must be no more than 5000 character(s)."}}}
    //   [DFE-BATCH-STOP] Ponteiro permanece em ultNSU=9417
    //
    // PROVADO EM PRODUCAO em 10/12/2026: POST /api/collections/dfe_events/records
    // com raw_xml de 16.000 chars responde 400 com esse mesmo erro. O mesmo vale
    // para dfe_history.
    //
    // O procEventoNFe de um evento real da SEFAZ tem ~4.900 chars — passa
    // raspando. Qualquer evento um pouco maior (CC-e com texto, evento com
    // protocolo) estoura, o CRM recusa, o worker para o lote e o ponteiro NAO
    // anda. Foi isso que travou o ciclo por 11 dias.
    //
    // Correcao: max=0 (sem limite) nos dois campos que recebem XML cru.
    // Espelha o que ja existe em nfe_processed.xml_payload (max 1.000.000).
    // ==========================================================
    const alvos = [
      { colecao: 'dfe_events', campo: 'raw_xml' },
      { colecao: 'dfe_history', campo: 'raw_xml' },
    ]

    for (let i = 0; i < alvos.length; i++) {
      const alvo = alvos[i]
      try {
        const col = app.findCollectionByNameOrId(alvo.colecao)
        const f = col.fields.getByName(alvo.campo)
        if (!f) {
          console.log('[MIGRATION-0231] campo ausente: ' + alvo.colecao + '.' + alvo.campo)
          continue
        }
        const antes = f.max
        col.fields.removeByName(alvo.campo)
        col.fields.add(new TextField({ name: alvo.campo, max: 0 }))
        app.save(col)
        console.log(
          '[MIGRATION-0231] ' +
            alvo.colecao +
            '.' +
            alvo.campo +
            ' max ' +
            String(antes) +
            ' -> 0 (sem limite)',
        )
      } catch (err) {
        console.log('[MIGRATION-0231-ERR] ' + alvo.colecao + ': ' + String(err))
      }
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('dfe_events')
      col.fields.removeByName('raw_xml')
      col.fields.add(new TextField({ name: 'raw_xml', max: 5000 }))
      app.save(col)
    } catch (_) {}
    try {
      const col2 = app.findCollectionByNameOrId('dfe_history')
      col2.fields.removeByName('raw_xml')
      col2.fields.add(new TextField({ name: 'raw_xml', max: 5000 }))
      app.save(col2)
    } catch (_) {}
  },
)
