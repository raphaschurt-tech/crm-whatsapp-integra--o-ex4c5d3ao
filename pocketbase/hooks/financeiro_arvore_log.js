// pocketbase/hooks/financeiro_arvore_log.js
// ---------------------------------------------------------------------------
// Log de conferencia: imprime o resumo da arvore de categorias do financeiro
// (grupos, subcategorias, subcategorias sem dre_group). So LE e escreve no log:
// nao cria, nao altera e nao apaga nenhum registro.
//
// Existe para conferir o resultado da 0256 sem acesso direto ao banco. Pode ser
// removido quando nao for mais util.
// ---------------------------------------------------------------------------
onBootstrap((e) => {
  e.next()

  try {
    const todas = $app.findRecordsByFilter(
      'financial_categories',
      'id != ""',
      'sort_order,name',
      500,
      0,
    )
    const porId = {}
    for (let i = 0; i < todas.length; i++) porId[todas[i].id] = todas[i]

    let grupos = 0
    let folhas = 0
    const semDre = []
    const soltas = []
    const contagem = {}

    for (let i = 0; i < todas.length; i++) {
      const c = todas[i]
      const pai = String(c.getString('parent') || '').trim()
      const dre = String(c.getString('dre_group') || '').trim()
      if (!pai) {
        grupos++
        soltas.push(c.getString('name'))
        if (!dre) semDre.push('[solta] ' + c.getString('name'))
      } else {
        folhas++
        if (!dre) semDre.push(c.getString('name'))
        const nomePai = porId[pai] ? porId[pai].getString('name') : '(?)'
        if (!contagem[nomePai]) contagem[nomePai] = 0
        contagem[nomePai]++
      }
    }

    const resumo = Object.keys(contagem)
      .sort()
      .map((k) => k + '=' + contagem[k])
      .join(' | ')

    const raizesSemFilho = Object.keys(porId)
      .map((k) => porId[k])
      .filter(
        (c) => String(c.getString('parent') || '').trim() === '' && !contagem[c.getString('name')],
      )
      .map((c) => {
        let usos = 0
        try {
          usos = $app.findRecordsByFilter('accounts_payable', 'category = {:c}', '', 500, 0, {
            c: c.id,
          }).length
        } catch (_) {}
        return (
          c.getString('name') +
          '[ativa=' +
          (c.get('is_active') ? 'sim' : 'nao') +
          ',usos=' +
          usos +
          ']'
        )
      })

    console.log(
      '[FIN-ARVORE] total=' +
        todas.length +
        ' grupos=' +
        grupos +
        ' folhas=' +
        folhas +
        ' | ' +
        resumo +
        ' | soltas=' +
        soltas.join(', ') +
        ' | sem dre_group=' +
        (semDre.length === 0 ? '0' : semDre.join(', ')),
    )
    console.log('[FIN-ARVORE-RAIZES] ' + raizesSemFilho.join(' | '))
  } catch (err) {
    console.log('[FIN-ARVORE-ERR]', String(err).slice(0, 200))
  }
})
