// TEMPORARIO — o NCM existe no XML gravado das notas?
// Se existir, da para repopular os itens sem depender de nota nova.
onBootstrap((e) => {
  e.next()
  try {
    const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
    let xmlCom = 0
    let xmlSem = 0
    let ncmNoXml = 0
    let ncmNosItens = 0
    let itensTotal = 0
    const amostra = []

    for (let n = 0; n < notas.length; n++) {
      const r = notas[n]
      const xml = String(r.getString('xml_payload') || '')
      const temXml = xml.length > 100
      if (temXml) xmlCom++
      else xmlSem++

      // conta ocorrencias de <NCM> no XML
      let ocorrencias = 0
      let pos = 0
      while (true) {
        const i = xml.indexOf('<NCM>', pos)
        if (i === -1) break
        ocorrencias++
        pos = i + 5
      }
      ncmNoXml += ocorrencias

      let raw = null
      try {
        raw = r.get('raw_items')
      } catch (_) {}
      let arr = []
      try {
        if (Array.isArray(raw)) {
          if (raw.length > 0 && typeof raw[0] === 'number') {
            arr = JSON.parse(String.fromCharCode.apply(null, raw))
          } else arr = raw
        } else if (typeof raw === 'string' && raw.trim()) arr = JSON.parse(raw)
      } catch (_) {}
      itensTotal += arr.length
      for (let i = 0; i < arr.length; i++) {
        if (String(arr[i].ncm || '').replace(/\D/g, '').length === 8) ncmNosItens++
      }

      if (amostra.length < 8) {
        amostra.push(
          String(r.getString('nfe_number') || '?') +
            ' xml=' +
            (temXml ? 'SIM' : 'NAO') +
            ' ncm_no_xml=' +
            ocorrencias +
            ' itens=' +
            arr.length +
            ' ncm_nos_itens=' +
            arr.filter(function (x) {
              return String(x.ncm || '').replace(/\D/g, '').length === 8
            }).length,
        )
      }
    }

    console.log(
      '[XML-NCM] notas=' +
        notas.length +
        ' com_xml=' +
        xmlCom +
        ' sem_xml=' +
        xmlSem +
        ' itens_gravados=' +
        itensTotal +
        ' ncm_nos_itens=' +
        ncmNosItens +
        ' ncm_no_xml=' +
        ncmNoXml,
    )
    console.log('[XML-NCM] amostra=' + JSON.stringify(amostra))
  } catch (err) {
    console.log('[XML-NCM-FATAL] ' + String(err).slice(0, 250))
  }
})
