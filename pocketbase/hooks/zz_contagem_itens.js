// TEMPORARIO — contagem precisa: total de itens gravados x com NCM.
onBootstrap((e) => {
  e.next()
  try {
    const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
    let totalItens = 0
    let comNcm = 0
    let semNcm = 0
    const piores = []
    for (let n = 0; n < notas.length; n++) {
      const r = notas[n]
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
      let cN = 0
      for (let i = 0; i < arr.length; i++) {
        totalItens++
        const ncm = String(arr[i].ncm == null ? '' : arr[i].ncm).replace(/\D/g, '')
        if (ncm.length === 8) {
          comNcm++
          cN++
        } else {
          semNcm++
        }
      }
      if (arr.length - cN > 0 && piores.length < 8) {
        piores.push(
          String(r.getString('nfe_number') || '?') +
            ' itens=' +
            arr.length +
            ' com_ncm=' +
            cN +
            ' ex_ncm=' +
            JSON.stringify(arr[0] && arr[0].ncm),
        )
      }
    }
    console.log(
      '[CONTAGEM] notas=' +
        notas.length +
        ' itens=' +
        totalItens +
        ' com_ncm=' +
        comNcm +
        ' sem_ncm=' +
        semNcm,
    )
    console.log('[CONTAGEM] piores=' + JSON.stringify(piores))
  } catch (err) {
    console.log('[CONTAGEM-FATAL] ' + String(err).slice(0, 200))
  }
})
