// TEMPORARIO — fecha a conferencia: fornecedores item a item e os 13o salario.
onBootstrap((e) => {
  e.next()
  try {
    const ALVO = '2026-11'
    const catIdFornecedor = (() => {
      try {
        const c = $app.findFirstRecordByFilter(
          'financial_categories',
          'name = "Fornecedores de Peças (NF-e)"',
        )
        return c.id
      } catch (_) {
        return ''
      }
    })()
    const catId13 = (() => {
      try {
        const c = $app.findFirstRecordByFilter('financial_categories', 'name = "13º Salário"')
        return c.id
      } catch (_) {
        return ''
      }
    })()
    const recs = $app.findRecordsByFilter(
      'accounts_payable',
      'origin = "nibo"',
      'due_date',
      20000,
      0,
    )
    let somaForn = 0
    let soma13 = 0
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (String(r.getString('due_date') || '').slice(0, 7) !== ALVO) continue
      const cat = r.getString('category') || ''
      const v = Number(r.get('amount') || 0)
      const linha =
        'venc ' +
        String(r.getString('due_date') || '').slice(0, 10) +
        ' | ' +
        v.toFixed(2) +
        ' | ' +
        r.getString('status') +
        ' | pago ' +
        (String(r.getString('paid_at') || '').slice(0, 10) || '-') +
        ' | forn ' +
        String(r.getString('supplier_name') || '').slice(0, 28) +
        ' | ' +
        String(r.getString('description') || '').slice(0, 34)
      if (catIdFornecedor && cat === catIdFornecedor) {
        somaForn += v
        console.log('[DRE5] FORN ' + linha)
      }
      if (catId13 && cat === catId13) {
        soma13 += v
        console.log('[DRE5] D13 ' + linha)
      }
    }
    console.log(
      '[DRE5] somaForn=' +
        Math.round(somaForn * 100) / 100 +
        ' soma13=' +
        Math.round(soma13 * 100) / 100,
    )
    // quantas contas bancarias e a soma dos saldos (para a frase de caixa)
    const ba = $app.findRecordsByFilter('bank_accounts', 'id != ""', 'nickname', 200, 0)
    let saldo = 0
    let comSaldo = 0
    for (let i = 0; i < ba.length; i++) {
      const s = Number(ba[i].get('current_balance') || ba[i].get('balance') || 0)
      saldo += s
      if (s !== 0) comSaldo++
    }
    console.log(
      '[DRE5] contas=' +
        ba.length +
        ' comSaldo=' +
        comSaldo +
        ' saldo=' +
        Math.round(saldo * 100) / 100,
    )
  } catch (err) {
    console.log('[DRE5-ERR] ' + String(err).slice(0, 200))
  }
})
