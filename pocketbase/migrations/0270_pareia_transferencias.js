// 0270 — Fecha a classificacao das transferencias entre contas.
//
// A 0268 criou a categoria e classificou o lado que o Nibo descreve como
// "Transferência entre contas". Mas a transferencia tem DOIS lados e o Nibo
// descreve cada um de um jeito: o dinheiro que sai aparece como "Transferência
// entre contas" (ou "PAGAMENTO PIX-PIX_DEB 00496593000129 RPA...") e o dinheiro
// que entra na outra conta aparece como "PIX RECEBIDO RPA IND03/11 ...".
//
// Resultado medido depois da 0268: em novembro ainda sobravam R$ 40.653,21 em
// contas a receber sem categoria — que sao exatamente a outra ponta dos pares
// ja classificados do lado a pagar.
//
// Aqui a classificacao e' por PAR, nao por adivinhacao de texto: um recebimento
// sem categoria vira transferencia somente quando existe um pagamento JA
// classificado como transferencia com o MESMO valor (tolerancia de 2 centavos) e
// data a no maximo 3 dias. Sem par, nada e' tocado.
//
// As duas pontas ficam sem grupo de DRE: registram o caixa e nao viram receita
// nem despesa — exatamente a decisao do Raphael (24/12/2026).
migrate(
  (app) => {
    const resumo = { pares: 0, valor: 0, recebimentos_sozinhos: 0 }

    // categorias de transferencia
    let idReceita = ''
    let idDespesa = ''
    try {
      const cats = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < cats.length; i++) {
        const c = cats[i]
        if (!c.getBool('is_transferencia')) continue
        if (c.getString('type') === 'receita') idReceita = c.id
        if (c.getString('type') === 'despesa') idDespesa = c.id
      }
    } catch (err) {
      console.log('[0270-ERR] categorias: ' + String(err).slice(0, 160))
    }
    if (!idReceita || !idDespesa) {
      console.log('[0270] categorias de transferencia nao encontradas; nada a fazer')
      return
    }

    // pagamentos ja classificados como transferencia (a outra ponta do par)
    const pagosTransferencia = []
    try {
      const pay = app.findRecordsByFilter(
        'accounts_payable',
        'category = {:c}',
        'due_date',
        5000,
        0,
        { c: idDespesa },
      )
      for (let i = 0; i < pay.length; i++) {
        pagosTransferencia.push({
          v: Number(pay[i].get('amount') || 0),
          d: new Date(String(pay[i].getString('due_date') || '').slice(0, 10)).getTime(),
        })
      }
    } catch (err) {
      console.log('[0270-ERR] pagamentos: ' + String(err).slice(0, 160))
    }

    // recebimentos sem categoria: casa por valor + data com um pagamento de transferencia
    try {
      const rec = app.findRecordsByFilter('accounts_receivable', 'id != ""', 'due_date', 20000, 0)
      for (let i = 0; i < rec.length; i++) {
        const r = rec[i]
        if (r.getString('category')) continue
        const v = Number(r.get('amount') || 0)
        const d = new Date(String(r.getString('due_date') || '').slice(0, 10)).getTime()
        let achou = false
        for (let j = 0; j < pagosTransferencia.length; j++) {
          const p = pagosTransferencia[j]
          if (Math.abs(p.v - v) > 0.02) continue
          if (Math.abs(p.d - d) > 3 * 86400000) continue
          achou = true
          break
        }
        if (!achou) {
          resumo.recebimentos_sozinhos++
          continue
        }
        r.set('category', idReceita)
        try {
          app.save(r)
          resumo.pares++
          resumo.valor += v
        } catch (_) {}
      }
    } catch (err) {
      console.log('[0270-ERR] recebimentos: ' + String(err).slice(0, 160))
    }

    resumo.valor = Math.round(resumo.valor * 100) / 100
    console.log('[0270-TRANSF] ' + JSON.stringify(resumo))
  },
  (app) => {
    // Nao desfaz: a classificacao por par e' factual (mesmo valor, mesma data).
  },
)
