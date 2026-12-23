// pocketbase/hooks/financeiro_arvore_log.js
// ---------------------------------------------------------------------------
// Log de conferencia (temporario): resumo da arvore do financeiro e da
// categoria de pessoal. So LE e escreve no log — nao altera nada.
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

    const achar = (nome) => {
      for (let i = 0; i < todas.length; i++) {
        if (todas[i].getString('name') === nome) return todas[i]
      }
      return null
    }

    const alvo = achar('Pró-Labore e Salários')
    if (alvo) {
      const pai = String(alvo.getString('parent') || '').trim()
      console.log(
        '[FIN-0257] Pró-Labore e Salários -> pai=' +
          (pai ? porId[pai].getString('name') : '(raiz)') +
          ' ativa=' +
          (alvo.getBool('is_active') ? 'sim' : 'nao') +
          ' dre=' +
          String(alvo.getString('dre_group') || ''),
      )
    } else {
      console.log('[FIN-0257] categoria nao encontrada')
    }

    const grupo = achar('Custos com Funcionários')
    if (grupo) {
      const folhas = todas.filter((c) => String(c.getString('parent') || '') === grupo.id)
      console.log(
        '[FIN-0257] grupo Custos com Funcionarios: ' +
          folhas.length +
          ' folhas -> ' +
          folhas.map((f) => f.getString('name')).join(', '),
      )
    }

    // quantos lançamentos usam a categoria e se há lançamento fora de grupo
    let semGrupo = 0
    let folhasSemDre = 0
    for (let i = 0; i < todas.length; i++) {
      const c = todas[i]
      const pai = String(c.getString('parent') || '').trim()
      const dre = String(c.getString('dre_group') || '').trim()
      if (pai && !dre) folhasSemDre++
      if (!pai && !dre) semGrupo++
    }
    console.log(
      '[FIN-0257] total=' +
        todas.length +
        ' folhasSemDre=' +
        folhasSemDre +
        ' raizesSemDre=' +
        semGrupo,
    )
  } catch (err) {
    console.log('[FIN-0257-ERR]', String(err).slice(0, 200))
  }
})
