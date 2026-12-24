// TEMPORARIO — por qual campo o codigo da nota casa com o produto.
onBootstrap((e) => {
  e.next()
  try {
    const codigos = ['509582', '863462', '1211837']
    for (let c = 0; c < codigos.length; c++) {
      const cod = codigos[c]
      const campos = ['supplier_code', 'reduced_code', 'original_code', 'sku', 'barcode']
      const achados = {}
      for (let f = 0; f < campos.length; f++) {
        try {
          const l = $app.findRecordsByFilter('products', campos[f] + ' = {:c}', '', 3, 0, {
            c: cod,
          })
          achados[campos[f]] = l.length
        } catch (err) {
          achados[campos[f]] = 'ERR'
        }
      }
      console.log('[CASA] ' + cod + ' -> ' + JSON.stringify(achados))
    }

    // quantos produtos tem supplier_code preenchido
    try {
      const a = $app.findRecordsByFilter('products', 'supplier_code != ""', '', 5, 0)
      console.log('[CASA] supplier_code_preenchido_amostra=' + a.length)
    } catch (err) {
      console.log('[CASA-FALHA] ' + String(err).slice(0, 150))
    }
  } catch (err) {
    console.log('[CASA-FATAL] ' + String(err).slice(0, 200))
  }
})
