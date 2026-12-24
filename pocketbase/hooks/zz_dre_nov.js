// TEMPORARIO — detalhe item a item das categorias que divergem do onzset em novembro.
onBootstrap((e) => {
  e.next()
  try {
    const ALVO = '2026-11'
    const catalogo = {}
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 1000, 0)
      for (let i = 0; i < cats.length; i++) {
        catalogo[cats[i].id] = {
          nome: catalogo && cats[i].getString('name'),
          grupo: cats[i].getString('dre_group') || '',
        }
      }
    } catch (_) {}
    const alvos = [
      '13º Salário',
      'Fornecedores de Peças (NF-e)',
      'Clínica Médica',
      'Juros pagos',
      'Venda de Peças',
      'INSS Patronal',
      'ISS',
      'Pagamento de empréstimo',
      'Taxas e contribuições',
      'Rendimentos',
    ]
    function varrer(col, tipo) {
      const recs = $app.findRecordsByFilter(col, 'origin = "nibo"', '', 20000, 0)
      const out = []
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (String(r.getString('due_date') || '').slice(0, 7) !== ALVO) continue
        const catId = r.getString('category') || ''
        const c = catId ? catalogo[catId] : null
        const nome = c ? c.nome : '(sem categoria)'
        if (alvos.indexOf(nome) < 0) continue
        out.push(
          nome +
            ' | ' +
            Number(r.get('amount') || 0).toFixed(2) +
            ' | ' +
            r.getString('status') +
            ' | venc ' +
            String(r.getString('due_date') || '').slice(0, 10) +
            ' | pago ' +
            (String(r.getString('paid_at') || '').slice(0, 10) || '-') +
            ' | ' +
            String(r.getString('description') || '').slice(0, 40),
        )
      }
      const agg = {}
      for (let i = 0; i < out.length; i++) {
        const k = out[i].split(' | ')[0]
        agg[k] = (agg[k] || 0) + 1
      }
      console.log('[DRE3] ' + tipo + ' n=' + out.length)
      for (let i = 0; i < out.length; i++) console.log('[DRE3] ' + out[i])
    }
    varrer('accounts_payable', 'PAGAR')
    varrer('accounts_receivable', 'RECEBER')
    // categorias de telefonia existentes no CRM
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 1000, 0)
      const tel = []
      for (let i = 0; i < cats.length; i++) {
        const n = cats[i].getString('name')
        if (
          String(n).toLowerCase().indexOf('telef') >= 0 ||
          String(n).toLowerCase().indexOf('internet') >= 0
        ) {
          tel.push({
            id: cats[i].id,
            nome: n,
            grupo: cats[i].getString('dre_group') || '',
            ativo: cats[i].get('active'),
          })
        }
      }
      console.log('[DRE3] TEL ' + JSON.stringify(tel))
    } catch (_) {}
    // existe alguma categoria de transferencia?
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 1000, 0)
      const tr = []
      for (let i = 0; i < cats.length; i++) {
        const n = String(cats[i].getString('name')).toLowerCase()
        if (n.indexOf('transfer') >= 0 || n.indexOf('entre contas') >= 0)
          tr.push(cats[i].getString('name'))
      }
      console.log('[DRE3] TRANSF ' + JSON.stringify(tr))
    } catch (_) {}
  } catch (err) {
    console.log('[DRE3-ERR] ' + String(err).slice(0, 250))
  }
})
