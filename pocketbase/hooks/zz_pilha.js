// TEMPORARIO — o que esta parado no email e na fila do worker.
// Pergunta do Raphael (24/12): "tem muita nota de fornecedores no email e no
// worker que tem ncm e ..." — mede o volume parado antes de dizer o que da para
// recuperar.
onBootstrap((e) => {
  e.next()
  try {
    function contar(col) {
      try {
        return $app.findRecordsByFilter(col, 'id != ""', '', 50000, 0).length
      } catch (err) {
        return 'ERR:' + String(err).slice(0, 40)
      }
    }

    // 1) caixa de entrada de e-mail
    console.log('[PILHA] nfe_email_inbox=' + contar('nfe_email_inbox'))
    try {
      const l = $app.findRecordsByFilter('nfe_email_inbox', 'id != ""', '-created', 2000, 0)
      const st = {}
      for (let i = 0; i < l.length; i++) {
        const s = l[i].getString('status') || '(vazio)'
        st[s] = (st[s] || 0) + 1
      }
      console.log('[PILHA] email_por_status=' + JSON.stringify(st))
    } catch (err) {
      console.log('[PILHA] email_status ERR ' + String(err).slice(0, 100))
    }

    // 2) fila de ingestao (XML esperando processar)
    console.log('[PILHA] nfe_ingest_queue=' + contar('nfe_ingest_queue'))
    try {
      const l = $app.findRecordsByFilter('nfe_ingest_queue', 'id != ""', '-created', 2000, 0)
      const st = {}
      for (let i = 0; i < l.length; i++) {
        const s = l[i].getString('status') || '(vazio)'
        st[s] = (st[s] || 0) + 1
      }
      console.log('[PILHA] ingest_por_status=' + JSON.stringify(st))
    } catch (err) {
      console.log('[PILHA] ingest_status ERR ' + String(err).slice(0, 100))
    }

    // 3) fila de precos
    console.log('[PILHA] nfe_price_queue=' + contar('nfe_price_queue'))

    // 4) quantos eventos o worker ja trouxe e quantas notas viraram nfe_processed
    try {
      const h = $app.findRecordsByFilter('dfe_history', 'id != ""', '-created', 5000, 0)
      console.log('[PILHA] dfe_history=' + h.length)
    } catch (err) {
      console.log('[PILHA] dfe_history ERR ' + String(err).slice(0, 80))
    }
    try {
      const ev = $app.findRecordsByFilter('dfe_events', 'id != ""', '-created', 5000, 0)
      console.log('[PILHA] dfe_events=' + ev.length)
    } catch (err) {
      console.log('[PILHA] dfe_events ERR ' + String(err).slice(0, 80))
    }

    // 5) estado do ponteiro do worker
    try {
      const p = $app.findFirstRecordByFilter('dfe_pointer_state', "id != ''")
      if (p) {
        console.log(
          '[PILHA] ponteiro=' +
            JSON.stringify({
              ultimo_nsu: p.getString('last_nsu') || '',
              max_nsu: p.getString('max_nsu') || '',
              status: p.getString('worker_status') || '',
              ultima: p.getString('last_poll_at') || '',
            }),
        )
      }
    } catch (err) {
      console.log('[PILHA] ponteiro ERR ' + String(err).slice(0, 80))
    }

    // 6) resumo: quantas notas processadas por canal e quantas com itens
    try {
      const l = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
      const ch = {}
      let comItens = 0
      for (let i = 0; i < l.length; i++) {
        const c = l[i].getString('source_channel') || '(vazio)'
        ch[c] = (ch[c] || 0) + 1
        let raw = null
        try {
          raw = l[i].get('raw_items')
        } catch (_) {}
        let n = 0
        try {
          if (Array.isArray(raw)) n = raw.length
          else if (typeof raw === 'string' && raw.trim()) n = JSON.parse(raw).length
        } catch (_) {}
        if (n > 0) comItens++
      }
      console.log(
        '[PILHA] nfe_processed=' +
          l.length +
          ' com_itens=' +
          comItens +
          ' canal=' +
          JSON.stringify(ch),
      )
    } catch (err) {
      console.log('[PILHA] processed ERR ' + String(err).slice(0, 100))
    }
  } catch (err) {
    console.log('[PILHA-FATAL] ' + String(err).slice(0, 250))
  }
})
