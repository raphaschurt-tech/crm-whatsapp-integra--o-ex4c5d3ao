// TEMPORARIO — valida o de-para da conferencia com uma nota real.
onBootstrap((e) => {
  e.next()
  try {
    let notas = []
    try {
      notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 5, 0)
    } catch (_) {}
    for (let n = 0; n < notas.length; n++) {
      const nfe = notas[n]
      let raw = null
      try {
        raw = nfe.get('raw_items')
      } catch (_) {}
      let arr = []
      try {
        if (Array.isArray(raw)) {
          if (raw.length > 0 && typeof raw[0] === 'number') {
            arr = JSON.parse(String.fromCharCode.apply(null, raw))
          } else arr = raw
        } else if (typeof raw === 'string' && raw.trim()) arr = JSON.parse(raw)
      } catch (_) {}
      if (!arr.length) {
        console.log('[DEPARA] nota ' + nfe.getString('nfe_number') + ' sem itens')
        continue
      }
      const cnpj = String(nfe.getString('supplier_cnpj') || '').replace(/\D/g, '')
      let casou = 0
      const exemplos = []
      for (let i = 0; i < arr.length; i++) {
        const c = String(arr[i].cProd || '')
        if (!c) continue
        let pid = ''
        let como = ''
        try {
          const map = $app.findRecordsByFilter(
            'nfe_product_mappings',
            'supplier_cnpj = {:c} && supplier_code = {:cc}',
            '',
            2,
            0,
            { c: cnpj, cc: c },
          )
          if (map.length === 1) {
            pid = map[0].getString('product')
            como = 'de-para'
          }
        } catch (err) {
          como = 'ERR:' + String(err).slice(0, 30)
        }
        if (!pid) {
          const campos = ['supplier_code', 'reduced_code', 'original_code', 'sku']
          for (let f = 0; f < campos.length; f++) {
            try {
              const r = $app.findRecordsByFilter('products', campos[f] + ' = {:c}', '', 2, 0, {
                c: c,
              })
              if (r.length === 1) {
                pid = r[0].id
                como = campos[f]
                break
              }
            } catch (_) {}
          }
        }
        if (pid) casou++
        if (exemplos.length < 3) exemplos.push(c + '=' + (pid ? como : 'NAO ACHOU'))
      }
      console.log(
        '[DEPARA] nota ' +
          nfe.getString('nfe_number') +
          ' itens=' +
          arr.length +
          ' casou=' +
          casou +
          ' ex=' +
          JSON.stringify(exemplos),
      )
    }
  } catch (err) {
    console.log('[DEPARA-FATAL] ' + String(err).slice(0, 200))
  }
})
