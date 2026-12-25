// 0273 — Botao de faturar ligado na fila fiscal: o campo da serie de teste e a
// classificacao da transferencia da Denise.
//
// NOTA DE NUMERACAO (25/12): escrito como 0272 na arvore, o banco registrou
// como 0273. Renomeado para casar com o banco (ver comentario em 0274).
//
// 1) settings.fiscal_serie_teste (bool, padrao TRUE)
//    Enquanto ele estiver true, o que o botao de faturar enfileirar sai na
//    SERIE 2 e nao consome a numeracao de producao (4082 NF-e / 4 NFS-e).
//    Decisao do Raphael em 24/12: "quero emitir nota de teste em ambiente de
//    teste primeiro". Quando ele autorizar a nota real, basta desmarcar.
//
// 2) A transferencia da Denise Guilherme Jardim (09/11, R$ 12.665,00)
//    Palavras do Raphael (24/12): "denise foi um favor que fiz a um amigo que
//    nao poderia ter feito, nao e venda nem despesa; tem um valor que entrou no
//    cartao de mais de 12 mil no dia 09/11 e somente repassei o dinheiro para
//    ele".
//    Confirmado em 25/12 que o segundo lancamento (R$ 580,00 em 27/11) e da
//    mesma natureza: "a 580 e a mesma coisa da outra".
//    Nao e receita, nao e despesa, nao da baixa em titulo. E transferencia —
//    mesma regra da categoria "Transferencia entre contas": registra o caixa e
//    fica fora da DRE.
migrate(
  (app) => {
    const resumo = { campo_serie_teste: false, denise_ok: 0, denise_valor: 0, denise_nao_achado: 0 }

    // ---------- 1) campo da serie de teste em settings
    try {
      const col = app.findCollectionByNameOrId('settings')
      let existe = false
      try {
        existe = !!col.fields.getByName('fiscal_serie_teste')
      } catch (_) {
        existe = false
      }
      if (!existe) {
        col.fields.add(new BoolField({ name: 'fiscal_serie_teste' }))
        app.save(col)
        resumo.campo_serie_teste = true
        console.log('[0273] settings.fiscal_serie_teste criado')
      }
    } catch (err) {
      console.log('[0273-ERR] campo fiscal_serie_teste: ' + String(err).slice(0, 180))
    }

    // liga a serie de teste (padrao desta fase: emitir teste, nao producao)
    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_serie_teste', true)
      app.save(st)
    } catch (err) {
      console.log('[0273-ERR] ligar fiscal_serie_teste: ' + String(err).slice(0, 180))
    }

    // ---------- 2) categorias de transferencia (criadas na 0268)
    let idTransfDespesa = ''
    let idTransfReceita = ''
    try {
      const cats = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < cats.length; i++) {
        const c = cats[i]
        if (!c.getBool('is_transferencia')) continue
        if (c.getString('type') === 'despesa') idTransfDespesa = c.id
        if (c.getString('type') === 'receita') idTransfReceita = c.id
      }
    } catch (_) {}

    const nota =
      'Favor a um amigo: valor entrou no cartao e foi integralmente repassado a ele. ' +
      'Nao e venda nem despesa (informado pelo Raphael em 24/12/2026).'

    const cols = ['accounts_receivable', 'accounts_payable']
    for (let ci = 0; ci < cols.length; ci++) {
      const colNome = cols[ci]
      let recs = []
      try {
        recs = app.findRecordsByFilter(colNome, 'id != ""', 'due_date', 50000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const forn = String(r.getString('supplier_name') || r.getString('customer_name') || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
        if (forn.indexOf('denise') < 0) continue

        const alvo = colNome === 'accounts_receivable' ? idTransfReceita : idTransfDespesa
        if (!alvo) {
          resumo.denise_nao_achado++
          continue
        }
        const obs = String(r.getString('notes') || '').trim()
        r.set('category', alvo)
        r.set('notes', (obs ? obs + ' | ' : '') + nota)
        try {
          app.save(r)
          resumo.denise_ok++
          resumo.denise_valor += Number(r.get('amount') || 0)
        } catch (_) {}
      }
    }
    resumo.denise_valor = Math.round(resumo.denise_valor * 100) / 100

    console.log('[0273-RESUMO] ' + JSON.stringify(resumo))
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('settings')
      col.fields.removeByName('fiscal_serie_teste')
      app.save(col)
    } catch (_) {}
    void app
  },
)
