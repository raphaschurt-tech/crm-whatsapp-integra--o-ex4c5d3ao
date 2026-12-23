// pocketbase/hooks/zz_nov_conta.js
// TEMPORARIO — mede o que o CRM tem em novembro/2026 para a conferencia da DRE.
onBootstrap((e) => {
  e.next()

  function mes(d) {
    return String(d || '').slice(0, 7)
  }

  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', '', 500, 0)
    const mapa = {}
    for (let i = 0; i < cats.length; i++) {
      mapa[cats[i].id] = {
        nome: cats[i].getString('name') || '',
        grupo: cats[i].getString('dre_group') || '',
      }
    }

    const contas = [
      ['accounts_payable', 'despesa'],
      ['accounts_receivable', 'receita'],
    ]

    for (let c = 0; c < contas.length; c++) {
      const col = contas[c][0]
      let linhas = []
      try {
        linhas = $app.findRecordsByFilter(col, 'id != ""', '-due_date', 20000, 0)
      } catch (err) {
        console.log('[NOV] ' + col + ' erro=' + String(err).slice(0, 120))
        continue
      }

      const porMes = {}
      let nov = 0
      let novPago = 0
      let novPend = 0
      let novValorPago = 0
      let novValorPend = 0
      const porGrupo = {}
      const semGrupo = { qtd: 0, valor: 0 }

      for (let i = 0; i < linhas.length; i++) {
        const r = linhas[i]
        const m = mes(r.getString('due_date'))
        porMes[m] = (porMes[m] || 0) + 1
        if (m !== '2026-11') continue

        const st = r.getString('status') || ''
        const v = Number(r.get('amount') || 0)
        nov++
        if (st === 'pago') {
          novPago++
          novValorPago += v
        } else if (st === 'pendente') {
          novPend++
          novValorPend += v
        }
        const cat = r.getString('category') || ''
        const info = mapa[cat] || { nome: '(sem categoria)', grupo: '' }
        if (!info.grupo) {
          semGrupo.qtd++
          semGrupo.valor += v
          continue
        }
        if (!porGrupo[info.grupo]) porGrupo[info.grupo] = { pago: 0, pendente: 0, qtd: 0 }
        if (st === 'pago') porGrupo[info.grupo].pago += v
        else porGrupo[info.grupo].pendente += v
        porGrupo[info.grupo].qtd++
      }

      console.log(
        '[NOV] ' +
          col +
          ': total=' +
          linhas.length +
          ' nov=' +
          nov +
          ' (pago ' +
          novPago +
          ' = ' +
          novValorPago.toFixed(2) +
          ', pendente ' +
          novPend +
          ' = ' +
          novValorPend.toFixed(2) +
          ')',
      )
      console.log('[NOV] ' + col + ' meses=' + JSON.stringify(porMes))
      console.log('[NOV] ' + col + ' grupos nov=' + JSON.stringify(porGrupo))
      console.log('[NOV] ' + col + ' sem grupo nov=' + JSON.stringify(semGrupo))
    }
  } catch (err) {
    console.log('[NOV-ERR] ' + String(err).slice(0, 200))
  }
})
