// TEMPORARIO — parte 2 da conferencia da DRE de novembro: realizado x previsto
// e o detalhe item a item do que diverge do relatorio onzset.
onBootstrap((e) => {
  e.next()
  try {
    const ALVO = '2026-11'
    const catalogo = {}
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 1000, 0)
      for (let i = 0; i < cats.length; i++) {
        catalogo[cats[i].id] = {
          nome: cats[i].getString('name'),
          grupo: cats[i].getString('dre_group') || '',
        }
      }
    } catch (_) {}

    function medir(col) {
      const recs = $app.findRecordsByFilter(col, 'origin = "nibo"', '', 20000, 0)
      const porGrupo = {}
      const porStatus = {}
      let transfR = 0
      let transfP = 0
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (String(r.getString('due_date') || '').slice(0, 7) !== ALVO) continue
        const v = Number(r.get('amount') || 0)
        const st = r.getString('status') || ''
        porStatus[st] = Math.round(((porStatus[st] || 0) + v) * 100) / 100
        const catId = r.getString('category') || ''
        const c = catId ? catalogo[catId] : null
        const g = c && c.grupo ? c.grupo : 'SEM_GRUPO'
        const k = g + '|' + st
        porGrupo[k] = Math.round(((porGrupo[k] || 0) + v) * 100) / 100
        const d = String(r.getString('description') || '').toLowerCase()
        if (d.indexOf('transfer') >= 0 || d.indexOf('entre contas') >= 0) {
          if (st === 'pago') transfP += v
          else transfR += v
        }
      }
      return {
        porStatus,
        porGrupo,
        transfPago: Math.round(transfP * 100) / 100,
        transfPend: Math.round(transfR * 100) / 100,
      }
    }
    console.log('[DRE2] PAGAR ' + JSON.stringify(medir('accounts_payable')))
    console.log('[DRE2] RECEBER ' + JSON.stringify(medir('accounts_receivable')))

    // detalhe dos itens que divergem do onzset, por categoria do CRM
    const alvos = [
      '13º Salário',
      'INSS Patronal',
      'Clínica Médica',
      'Taxas e contribuições',
      'Marketing',
      'Fornecedores de Peças (NF-e)',
      'Pagamento de empréstimo',
      'Venda de Peças',
      'Juros pagos',
      'Sistema',
    ]
    const linhas = []
    function varrer(col, tipo) {
      const recs = $app.findRecordsByFilter(col, 'origin = "nibo"', '', 20000, 0)
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (String(r.getString('due_date') || '').slice(0, 7) !== ALVO) continue
        const catId = r.getString('category') || ''
        const c = catId ? catalogo[catId] : null
        const nome = c ? c.nome : '(sem categoria)'
        if (alvos.indexOf(nome) < 0) continue
        linhas.push({
          t: tipo,
          cat: nome,
          v: Math.round(Number(r.get('amount') || 0) * 100) / 100,
          st: r.getString('status'),
          venc: String(r.getString('due_date') || '').slice(0, 10),
          pago: String(r.getString('paid_at') || '').slice(0, 10),
          d: String(r.getString('description') || '').slice(0, 55),
        })
      }
    }
    varrer('accounts_payable', 'pagar')
    varrer('accounts_receivable', 'receber')
    linhas.sort((a, b) => (a.cat + a.venc).localeCompare(b.cat + b.venc))
    console.log('[DRE2] ITENS ' + JSON.stringify(linhas))
    console.log('[DRE2] itensQtd=' + linhas.length)
  } catch (err) {
    console.log('[DRE2-ERR] ' + String(err).slice(0, 250))
  }
})
