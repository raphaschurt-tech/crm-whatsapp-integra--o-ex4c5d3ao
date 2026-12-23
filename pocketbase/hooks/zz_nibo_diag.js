// TEMPORARIO — mede a DRE de novembro (due_date) pelos dados do Nibo no CRM.
onBootstrap((e) => {
  e.next()
  try {
    function mes(r, alvo) {
      return String(r.getString('due_date') || '').slice(0, 7) === alvo
    }
    const alvo = '2026-11'
    function coleta(col) {
      const recs = $app.findRecordsByFilter(col, 'origin = "nibo"', '', 5000, 0)
      const porGrupo = {}
      let sem = 0
      let semQ = 0
      let transf = 0
      let total = 0
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (!mes(r, alvo)) continue
        const v = Number(r.get('amount') || 0)
        total += v
        const desc = String(r.getString('description') || '').toLowerCase()
        if (desc.indexOf('transfer') >= 0 || desc.indexOf('entre contas') >= 0) transf += v
        const cat = r.getString('category') || ''
        let g = ''
        if (cat) {
          try {
            g = $app.findRecordById('financial_categories', cat).getString('dre_group') || ''
          } catch (_) {}
        }
        if (!g) {
          sem += v
          semQ++
        } else {
          if (!porGrupo[g]) porGrupo[g] = 0
          porGrupo[g] += v
        }
      }
      return {
        total: Math.round(total),
        sem: Math.round(sem),
        semQ,
        transf: Math.round(transf),
        porGrupo,
      }
    }
    console.log('[NIBONOV] pagar ' + JSON.stringify(coleta('accounts_payable')))
    console.log('[NIBONOV] receber ' + JSON.stringify(coleta('accounts_receivable')))
  } catch (err) {
    console.log('[NIBONOV-ERR] ' + String(err).slice(0, 200))
  }
})
