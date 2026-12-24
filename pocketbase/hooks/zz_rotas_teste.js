// TEMPORARIO — exercita as rotas novas de dentro do servidor (mesma logica).
onBootstrap((e) => {
  e.next()
  try {
    // simula a rota "painel": percorre as notas e calcula dias/faixa
    const lista = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
    const hoje = new Date()
    const h = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()))
    let fora = 0
    let borda = 0
    let manifestavel = 0
    const amostra = []
    for (let i = 0; i < lista.length; i++) {
      const r = lista[i]
      let base = String(r.getString('issue_date') || '').slice(0, 10)
      const xml = String(r.getString('xml_payload') || '')
      const p = xml.indexOf('dhRecbto')
      if (p !== -1) {
        const m = xml.slice(p, p + 40).match(/(\d{4}-\d{2}-\d{2})/)
        if (m) base = m[1]
      }
      if (!base) continue
      const dias = Math.floor((h.getTime() - new Date(base + 'T00:00:00Z').getTime()) / 86400000)
      if (dias > 90) fora++
      else {
        manifestavel++
        if (dias >= 61) borda++
      }
      if (amostra.length < 3 && dias >= 60) {
        amostra.push(r.getString('nfe_number') + ':' + dias + 'd:' + base)
      }
    }
    console.log(
      '[ROTAS] painel fora=' +
        fora +
        ' manifestavel=' +
        manifestavel +
        ' na_borda=' +
        borda +
        ' amostra=' +
        JSON.stringify(amostra),
    )

    // a trava de prazo: tenta enfileirar a mais antiga e ve que recusa
    try {
      let maisAntiga = null
      for (let i = 0; i < lista.length; i++) {
        const d = String(lista[i].getString('issue_date') || '').slice(0, 10)
        if (d && d < '2026-08-01') maisAntiga = lista[i]
      }
      if (maisAntiga) {
        const d = String(maisAntiga.getString('issue_date') || '').slice(0, 10)
        const dias = Math.floor((h.getTime() - new Date(d + 'T00:00:00Z').getTime()) / 86400000)
        console.log(
          '[ROTAS] trava_prazo nota=' +
            maisAntiga.getString('nfe_number') +
            ' dias=' +
            dias +
            ' bloqueada=' +
            (dias > 90 ? 'SIM' : 'NAO'),
        )
      }
    } catch (err) {
      console.log('[ROTAS] trava ERR ' + String(err).slice(0, 120))
    }

    // rota opcoes: OS finalizadas por origem
    try {
      const s = $app.findRecordsByFilter('stock_entry_sessions', 'id != ""', '-created', 100, 0)
      const porOrigem = {}
      for (let i = 0; i < s.length; i++) {
        const k = (s[i].getString('origin') || '?') + '/' + (s[i].getString('status') || '?')
        porOrigem[k] = (porOrigem[k] || 0) + 1
      }
      console.log('[ROTAS] sessoes=' + JSON.stringify(porOrigem))
    } catch (err) {
      console.log('[ROTAS] sessoes ERR ' + String(err).slice(0, 120))
    }
  } catch (err) {
    console.log('[ROTAS-FATAL] ' + String(err).slice(0, 200))
  }
})
