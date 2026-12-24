// TEMPORARIO — confere se a semente de 0265 gravou no banco (romaneio incluso).
onBootstrap((e) => {
  e.next()
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    const out = {}
    const campos = [
      'fiscal_nfe_last_souis',
      'fiscal_next_nfe',
      'fiscal_nfe_serie',
      'fiscal_nfse_last_souis',
      'fiscal_next_nfse',
      'fiscal_nfse_serie',
      'romaneio_last',
      'romaneio_next',
    ]
    for (let i = 0; i < campos.length; i++) {
      let v = null
      try {
        v = st.get(campos[i])
      } catch (_) {
        v = 'AUSENTE'
      }
      out[campos[i]] = v === null || v === undefined || String(v) === '' ? 'VAZIO' : v
    }
    console.log('[SEMENTE-CONF] ' + JSON.stringify(out))
  } catch (err) {
    console.log('[SEMENTE-CONF] ERRO ' + String(err).slice(0, 200))
  }
})
