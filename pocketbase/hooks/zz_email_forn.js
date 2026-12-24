// TEMPORARIO — o que esta na caixa de entrada por fornecedor.
// Pedido do Raphael (24/12): "tem muita nota de fornecedores no email ... que
// tem ncm". Mede se as 106 marcadas como sem_xml sao nota sem XML anexado.
onBootstrap((e) => {
  e.next()
  try {
    const l = $app.findRecordsByFilter('nfe_email_inbox', 'id != ""', '-created', 3000, 0)
    console.log('[EMAIL] total=' + l.length)

    const porStatus = {}
    const porFornecedor = {}
    const semXmlAmostra = []

    for (let i = 0; i < l.length; i++) {
      const r = l[i]
      const st = String(r.getString('status') || '(vazio)')
      porStatus[st] = (porStatus[st] || 0) + 1

      // nome do fornecedor: tenta varios campos
      let forn = ''
      const campos = ['supplier_name', 'fornecedor', 'from_name', 'sender', 'from', 'subject']
      for (let c = 0; c < campos.length; c++) {
        let v = ''
        try {
          v = String(r.getString(campos[c]) || '')
        } catch (_) {}
        if (v && !forn) {
          // no subject/from, corta o excesso
          forn = v.slice(0, 40)
        }
      }
      if (!forn) forn = '(sem nome)'
      porFornecedor[forn] = (porFornecedor[forn] || 0) + 1

      if (st === 'sem_xml' && semXmlAmostra.length < 12) {
        let assunto = ''
        let de = ''
        try {
          assunto = String(r.getString('subject') || '').slice(0, 50)
        } catch (_) {}
        try {
          de = String(r.getString('from') || r.getString('sender') || '').slice(0, 40)
        } catch (_) {}
        let temAnexo = 'n/d'
        try {
          temAnexo = String(r.get('attachments') || '').slice(0, 60)
        } catch (_) {}
        semXmlAmostra.push(assunto + ' | de=' + de + ' | anexo=' + temAnexo)
      }
    }

    console.log('[EMAIL] por_status=' + JSON.stringify(porStatus))

    // top fornecedores
    const pares = []
    const chaves = Object.keys(porFornecedor)
    for (let i = 0; i < chaves.length; i++) {
      pares.push([chaves[i], porFornecedor[chaves[i]]])
    }
    pares.sort(function (a, b) {
      return b[1] - a[1]
    })
    const top = pares.slice(0, 15).map(function (x) {
      return x[0] + '=' + x[1]
    })
    console.log('[EMAIL] top_fornecedores=' + JSON.stringify(top))
    console.log('[EMAIL] fornecedores_distintos=' + chaves.length)
    console.log('[EMAIL] amostra_sem_xml=' + JSON.stringify(semXmlAmostra))

    // a fila de ingestao: o que tem la
    try {
      const q = $app.findRecordsByFilter('nfe_ingest_queue', 'id != ""', '-created', 100, 0)
      const qs = {}
      for (let i = 0; i < q.length; i++) {
        const s = q[i].getString('status') || '?'
        qs[s] = (qs[s] || 0) + 1
      }
      console.log('[EMAIL] ingest=' + q.length + ' status=' + JSON.stringify(qs))
    } catch (err) {
      console.log('[EMAIL] ingest ERR ' + String(err).slice(0, 80))
    }
  } catch (err) {
    console.log('[EMAIL-FATAL] ' + String(err).slice(0, 250))
  }
})
