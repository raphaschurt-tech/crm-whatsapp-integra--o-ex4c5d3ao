// TEMPORARIO — formato do codigo de servico (ctrib_nac) dos servicos.
// O XSD 1.02 exige cTribNac com 6 digitos (pattern [0-9]{6}).
onBootstrap((e) => {
  e.next()
  try {
    let l = []
    try {
      l = $app.findRecordsByFilter('services', 'id != ""', '', 500, 0)
    } catch (err) {
      console.log('[CTRIB] ERR ' + String(err).slice(0, 150))
      return
    }
    console.log('[CTRIB] servicos=' + l.length)
    const linhas = []
    let comPontos = 0
    let seisDigitos = 0
    let vazios = 0
    let outro = 0
    for (let i = 0; i < l.length; i++) {
      const s = l[i]
      let c = ''
      try {
        c = String(s.getString('ctrib_nac') || '').trim()
      } catch (_) {}
      const soNums = c.replace(/\D/g, '')
      let classe = 'outro'
      if (!c) {
        vazios++
        classe = 'vazio'
      } else if (c.indexOf('.') !== -1 || c.indexOf('-') !== -1 || c.indexOf('/') !== -1) {
        comPontos++
        classe = 'pontuado(' + soNums.length + 'dig)'
      } else if (soNums.length === 6) {
        seisDigitos++
        classe = 'ok'
      } else {
        outro++
        classe = 'outro(' + soNums.length + 'dig)'
      }
      if (linhas.length < 15) {
        linhas.push(String(s.getString('name') || '?').slice(0, 28) + ' = "' + c + '" -> ' + classe)
      }
    }
    console.log(
      '[CTRIB] ok_6dig=' +
        seisDigitos +
        ' pontuado=' +
        comPontos +
        ' vazio=' +
        vazios +
        ' outro=' +
        outro,
    )
    console.log('[CTRIB] amostra=' + JSON.stringify(linhas))
  } catch (err) {
    console.log('[CTRIB-FATAL] ' + String(err).slice(0, 200))
  }
})
