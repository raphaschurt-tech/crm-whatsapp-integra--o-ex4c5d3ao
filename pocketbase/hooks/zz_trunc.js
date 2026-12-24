// TEMPORARIO — por nota: itens gravados x NCM no XML (para saber se o XML
// guardado esta truncado ou se o NCM se perde na gravacao).
onBootstrap((e) => {
  e.next()
  try {
    const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
    console.log('[TRUNC] notas=' + notas.length)
    let xmlTruncado = 0
    let xmlCompleto = 0
    const amostra = []
    for (let n = 0; n < notas.length; n++) {
      const r = notas[n]
      const xml = String(r.getString('xml_payload') || '')
      // conta <det e <NCM> no XML
      let dets = 0
      let pos = 0
      while (true) {
        const i = xml.indexOf('<det ', pos)
        if (i === -1) break
        dets++
        pos = i + 5
      }
      let ncms = 0
      pos = 0
      while (true) {
        const i = xml.indexOf('<NCM>', pos)
        if (i === -1) break
        ncms++
        pos = i + 5
      }
      // itens gravados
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
      let gravadosComNcm = 0
      for (let i = 0; i < arr.length; i++) {
        if (String(arr[i].ncm || '').replace(/\D/g, '').length === 8) gravadosComNcm++
      }
      const temFim = xml.indexOf('</infNFe>') !== -1
      if (!temFim || (dets > 0 && ncms === 0)) xmlTruncado++
      else xmlCompleto++
      if (amostra.length < 12) {
        amostra.push(
          String(r.getString('nfe_number') || '?') +
            ' dets=' +
            dets +
            ' ncm_xml=' +
            ncms +
            ' gravados=' +
            arr.length +
            ' gravados_com_ncm=' +
            gravadosComNcm +
            ' fim=' +
            (temFim ? 'ok' : 'TRUNCADO') +
            ' tam=' +
            xml.length,
        )
      }
    }
    console.log('[TRUNC] truncados=' + xmlTruncado + ' completos=' + xmlCompleto)
    console.log('[TRUNC] amostra=' + JSON.stringify(amostra))
  } catch (err) {
    console.log('[TRUNC-FATAL] ' + String(err).slice(0, 200))
  }
})
