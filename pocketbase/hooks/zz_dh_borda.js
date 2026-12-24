// TEMPORARIO — data real de autorizacao (dhRecbto) das notas na borda do prazo.
onBootstrap((e) => {
  e.next()
  try {
    let l = []
    try {
      l = $app.findRecordsByFilter('nfe_processed', 'id != ""', 'issue_date', 300, 0)
    } catch (err) {
      console.log('[DH-ERR] ' + String(err).slice(0, 150))
      return
    }
    const hoje = new Date()
    const saida = []
    for (let i = 0; i < l.length; i++) {
      const r = l[i]
      const xml = String(r.getString('xml_payload') || '')
      let dh = ''
      // procura dhRecbto no protNFe
      let p = xml.indexOf('dhRecbto')
      if (p !== -1) {
        const trecho = xml.slice(p, p + 40)
        const m = trecho.match(/(\d{4}-\d{2}-\d{2})/)
        if (m) dh = m[1]
      }
      const issue = String(r.getString('issue_date') || '').slice(0, 10)
      const base = dh || issue
      let dias = -1
      if (base)
        dias = Math.floor((hoje.getTime() - new Date(base + 'T00:00:00Z').getTime()) / 86400000)
      // so as que estao perto da borda (75 dias ou mais) ou sem data
      if (dias >= 75 || dias < 0) {
        saida.push(
          String(r.getString('nfe_number') || '?') +
            '|issue=' +
            issue +
            '|dhRecbto=' +
            (dh || 'AUSENTE') +
            '|' +
            dias +
            'd|R$' +
            Number(r.get('total_amount') || 0).toFixed(2) +
            '|' +
            String(r.getString('status') || ''),
        )
      }
    }
    console.log('[DH] borda=' + JSON.stringify(saida))
  } catch (err) {
    console.log('[DH-FATAL] ' + String(err).slice(0, 200))
  }
})
