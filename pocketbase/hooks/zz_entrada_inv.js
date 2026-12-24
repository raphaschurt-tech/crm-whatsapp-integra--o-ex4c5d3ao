// TEMPORARIO — estado do fluxo de entrada (OS x nota) em 24/12.
onBootstrap((e) => {
  e.next()
  try {
    let s = null
    try {
      s = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    if (s) {
      const chaves = [
        'stock_auto_entry_enabled',
        'dfe_auto_launch',
        'nfe_email_auto_launch',
        'souis_sync_paused',
      ]
      const r = {}
      for (let i = 0; i < chaves.length; i++) {
        let v = null
        try {
          v = s.get(chaves[i])
        } catch (_) {}
        r[chaves[i]] = v === undefined || v === null ? 'AUSENTE' : v
      }
      console.log('[ENTINV] settings=' + JSON.stringify(r))
    }

    function cont(col, filtro) {
      try {
        return $app.findRecordsByFilter(col, filtro || 'id != ""', '', 30000, 0).length
      } catch (err) {
        return 'ERR'
      }
    }

    // sessoes de entrada por origem e status
    const sess = {}
    try {
      const l = $app.findRecordsByFilter('stock_entry_sessions', 'id != ""', '-created', 500, 0)
      for (let i = 0; i < l.length; i++) {
        const o = l[i].getString('origin') || '(vazio)'
        const st = l[i].getString('status') || '(vazio)'
        const k = o + '/' + st
        sess[k] = (sess[k] || 0) + 1
      }
      console.log('[ENTINV] sessoes=' + JSON.stringify(sess) + ' total=' + l.length)
      const comNota = l.filter(function (x) {
        return String(x.getString('nfe') || '') !== ''
      }).length
      const comRef = l.filter(function (x) {
        return String(x.getString('reference') || '') !== ''
      }).length
      console.log('[ENTINV] sessoes_com_nota=' + comNota + ' sessoes_com_reference=' + comRef)
      const ex = l.slice(0, 6).map(function (x) {
        return (
          String(x.getString('code') || '') +
          '|' +
          String(x.getString('origin') || '') +
          '|ref=' +
          String(x.getString('reference') || '(vazia)') +
          '|nfe=' +
          (String(x.getString('nfe') || '') ? 'SIM' : 'nao') +
          '|' +
          String(x.getString('status') || '')
        )
      })
      console.log('[ENTINV] sessoes_exemplo=' + JSON.stringify(ex))
    } catch (err) {
      console.log('[ENTINV] sessoes ERR ' + String(err).slice(0, 100))
    }

    // movimentos de estoque por origem
    const mov = {}
    try {
      const l = $app.findRecordsByFilter('stock_movements', 'id != ""', '-created', 5000, 0)
      for (let i = 0; i < l.length; i++) {
        const o = l[i].getString('origin') || '(vazio)'
        const t = l[i].getString('type') || '(vazio)'
        const k = o + '/' + t
        mov[k] = (mov[k] || 0) + 1
      }
      console.log('[ENTINV] movimentos=' + JSON.stringify(mov) + ' total=' + l.length)
    } catch (err) {
      console.log('[ENTINV] mov ERR ' + String(err).slice(0, 100))
    }

    // canal de origem das notas
    const ch = {}
    try {
      const l = $app.findRecordsByFilter('nfe_processed', 'id != ""', '', 3000, 0)
      for (let i = 0; i < l.length; i++) {
        const c = l[i].getString('source_channel') || '(vazio)'
        ch[c] = (ch[c] || 0) + 1
      }
      console.log('[ENTINV] nfe_source_channel=' + JSON.stringify(ch))
      // quantas ja foram lancadas no estoque pela nota
      console.log(
        '[ENTINV] nfe_souis_stock_status=' +
          JSON.stringify({
            lancadas: l.filter(function (x) {
              return String(x.getString('souis_stock_status') || '') !== ''
            }).length,
            total: l.length,
          }),
      )
    } catch (err) {
      console.log('[ENTINV] nfe ERR ' + String(err).slice(0, 100))
    }

    // fila de comandos por tipo
    try {
      const l = $app.findRecordsByFilter('dfe_command_queue', 'id != ""', '-created', 200, 0)
      const f = {}
      for (let i = 0; i < l.length; i++) {
        const k = (l[i].getString('command') || '?') + '/' + (l[i].getString('status') || '?')
        f[k] = (f[k] || 0) + 1
      }
      console.log('[ENTINV] dfe_queue=' + JSON.stringify(f))
    } catch (_) {}

    console.log(
      '[ENTINV] itens_sessao=' + cont('stock_entry_items') + ' produtos=' + cont('products'),
    )
  } catch (err) {
    console.log('[ENTINV-FATAL] ' + String(err).slice(0, 200))
  }
})
