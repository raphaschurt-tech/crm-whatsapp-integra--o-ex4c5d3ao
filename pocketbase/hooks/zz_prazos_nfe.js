// TEMPORARIO — prazos de manifestacao das notas de entrada (24/12).
onBootstrap((e) => {
  e.next()
  try {
    let l = []
    try {
      l = $app.findRecordsByFilter('nfe_processed', 'id != ""', 'issue_date', 300, 0)
    } catch (err) {
      console.log('[INVPRAZO-ERR] ' + String(err).slice(0, 150))
      return
    }
    const hoje = new Date()
    const faixas = { '0-10': 0, '11-30': 0, '31-60': 0, '61-89': 0, '90+': 0, semData: 0 }
    const fora = []
    let valorFora = 0
    let valorTotal = 0
    for (let i = 0; i < l.length; i++) {
      const r = l[i]
      const d = String(r.getString('issue_date') || '').slice(0, 10)
      const v = Number(r.get('total_amount') || 0)
      valorTotal += v
      if (!d) {
        faixas.semData++
        continue
      }
      const dias = Math.floor((hoje.getTime() - new Date(d + 'T00:00:00Z').getTime()) / 86400000)
      if (dias <= 10) faixas['0-10']++
      else if (dias <= 30) faixas['11-30']++
      else if (dias <= 60) faixas['31-60']++
      else if (dias < 90) faixas['61-89']++
      else {
        faixas['90+']++
        valorFora += v
        if (fora.length < 20)
          fora.push(
            String(r.getString('nfe_number') || '?') +
              '|' +
              String(r.getString('supplier_name') || '?').slice(0, 22) +
              '|R$' +
              v.toFixed(2) +
              '|' +
              dias +
              'd|' +
              String(r.getString('manifestacao_status') || 'vazio'),
          )
      }
    }
    console.log('[INVPRAZO] faixas=' + JSON.stringify(faixas))
    console.log(
      '[INVPRAZO] notas=' +
        l.length +
        ' valor_total=' +
        valorTotal.toFixed(2) +
        ' valor_fora_do_prazo=' +
        valorFora.toFixed(2),
    )
    console.log('[INVPRAZO] fora=' + JSON.stringify(fora))
  } catch (err) {
    console.log('[INVPRAZO-FATAL] ' + String(err).slice(0, 200))
  }
})
