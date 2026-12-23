// TEMPORARIO — o que sobrou sem categoria depois do de-para por apelidos.
onBootstrap((e) => {
  e.next()
  try {
    const ap = $app.findRecordsByFilter(
      'accounts_payable',
      'origin = "nibo" && category = ""',
      '',
      3000,
      0,
    )
    const ar = $app.findRecordsByFilter(
      'accounts_receivable',
      'origin = "nibo" && category = ""',
      '',
      3000,
      0,
    )
    const cont = {}
    function conta(recs, tipo) {
      for (let i = 0; i < recs.length; i++) {
        const d = String(recs[i].getString('description') || '').slice(0, 45)
        const k = tipo + '|' + d
        if (!cont[k]) cont[k] = { t: tipo, d: d, q: 0, v: 0 }
        cont[k].q++
        cont[k].v += Number(recs[i].get('amount') || 0)
      }
    }
    conta(ap, 'pagar')
    conta(ar, 'receber')
    const top = Object.keys(cont)
      .map((k) => ({ t: cont[k].t, d: cont[k].d, q: cont[k].q, v: Math.round(cont[k].v) }))
      .sort((a, b) => b.v - a.v)
      .slice(0, 30)
    console.log('[NIBOSS] pagarSem=' + ap.length + ' receberSem=' + ar.length)
    console.log('[NIBOSS] ' + JSON.stringify(top))
  } catch (err) {
    console.log('[NIBOSS-ERR] ' + String(err).slice(0, 200))
  }
})
