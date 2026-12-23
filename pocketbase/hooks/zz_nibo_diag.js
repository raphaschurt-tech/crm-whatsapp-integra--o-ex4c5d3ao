// TEMPORARIO — diagnostico do primeiro sync do Nibo. Apagar depois de ler.
// Loga, uma vez, no boot: quantos lancamentos vieram do Nibo por mes, por
// dre_group e quantos ficaram sem categoria / sem contato.
onBootstrap((e) => {
  e.next()
  try {
    const ap = $app.findRecordsByFilter('accounts_payable', 'origin = "nibo"', '', 20000, 0)
    const ar = $app.findRecordsByFilter('accounts_receivable', 'origin = "nibo"', '', 20000, 0)

    function resumo(recs, nome) {
      const porMes = {}
      const porGrupo = {}
      const semCat = []
      let total = 0
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        total += Number(r.get('amount') || 0)
        const m = String(r.getString('due_date') || '').slice(0, 7)
        if (!porMes[m]) porMes[m] = { qtd: 0, valor: 0 }
        porMes[m].qtd++
        porMes[m].valor += Number(r.get('amount') || 0)

        const catId = r.getString('category') || ''
        let g = 'sem_categoria'
        let cn = ''
        if (catId) {
          try {
            const c = $app.findRecordById('financial_categories', catId)
            cn = c.getString('name') || ''
            g = c.getString('dre_group') || 'grupo_vazio'
          } catch (_) {
            g = 'categoria_inexistente'
          }
        } else {
          semCat.push({
            id: r.id,
            desc: r.getString('description') || '',
            valor: Number(r.get('amount') || 0),
            forn: r.getString('supplier_name') || '',
            venc: String(r.getString('due_date') || '').slice(0, 10),
          })
        }
        if (!porGrupo[g]) porGrupo[g] = { qtd: 0, valor: 0 }
        porGrupo[g].qtd++
        porGrupo[g].valor += Number(r.get('amount') || 0)
      }
      return {
        nome,
        qtd: recs.length,
        total: Math.round(total * 100) / 100,
        porMes,
        porGrupo,
        semCat: semCat.slice(0, 15),
        semCatQtd: semCat.length,
      }
    }

    console.log('[NIBODIAG] ' + JSON.stringify(resumo(ap, 'pagar')))
    console.log('[NIBODIAG] ' + JSON.stringify(resumo(ar, 'receber')))

    // links criados
    let links = []
    try {
      links = $app.findRecordsByFilter('nibo_links', 'id != ""', '', 5000, 0)
    } catch (_) {}
    const lt = {}
    for (let i = 0; i < links.length; i++) {
      const t = links[i].getString('tipo')
      lt[t] = (lt[t] || 0) + 1
    }
    console.log('[NIBODIAG] links ' + JSON.stringify(lt))
  } catch (e) {
    console.log('[NIBODIAG-ERR] ' + String(e).slice(0, 300))
  }
})
