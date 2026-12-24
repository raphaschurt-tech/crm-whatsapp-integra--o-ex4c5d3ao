// TEMPORARIO — forma dos raw_items e do que a nota guarda por item.
onBootstrap((e) => {
  e.next()
  try {
    const l = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-created', 3, 0)
    for (let i = 0; i < l.length; i++) {
      const r = l[i]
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
      const amostra = arr.slice(0, 2)
      console.log(
        '[RAW] nota=' +
          r.getString('nfe_number') +
          ' itens=' +
          arr.length +
          ' cfopSug=' +
          r.getString('cfop_entrada_sugerido') +
          ' chaves_item=' +
          JSON.stringify(amostra.length ? Object.keys(amostra[0]) : []),
      )
      console.log('[RAW-DET] ' + JSON.stringify(amostra).slice(0, 1200))
    }
  } catch (err) {
    console.log('[RAW-FATAL] ' + String(err).slice(0, 200))
  }
})
