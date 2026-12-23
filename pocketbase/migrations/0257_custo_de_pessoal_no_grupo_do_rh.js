migrate(
  (app) => {
    // 0257 — A CATEGORIA AMPLA DE PESSOAL NÃO É DESATIVADA: VIRA FOLHA DO GRUPO
    //
    // PEDIDO (23/12, Raphael): "nada pode desativar, não tem não pagar mais esses
    // custos, então obviamente não pode ser desativado, então pode deixar dentro
    // de RH".
    //
    // Ele está certo e eu errei ao sugerir desativar: "Pró-Labore e Salários" é
    // custo que continua acontecendo todo mês. Desativar só tiraria a categoria
    // da tela de lançamento e atrapalharia quem lança a folha.
    //
    // O QUE FAZ: move a categoria para dentro do grupo "Custos com Funcionários"
    // (o grupo de pessoal do RH). Continua ATIVA, pode receber lançamento, e não
    // perde nada do que já tem.
    //
    // POR QUE ESSA É A SOLUÇÃO DOS ERPS GRANDES (e não desativar):
    // no SAP (cost element group) e no TOTVS (grupo de despesa), o custo de
    // pessoal é lido pelo GRUPO: o grupo soma as naturezas (Salários, INSS, FGTS,
    // Vale Transporte...) e ninguém lança no grupo. A natureza larga "Pró-Labore
    // e Salários" não é apagada — fica dentro do grupo, na mesma prateleira das
    // outras. Quem impede lançar duas vezes é o relatório somar o grupo e a tela
    // de lançamento oferecer primeiro a folha específica.
    //
    // O QUE NÃO MUDA: is_active (segue true), dre_group (segue
    // despesa_operacional, da 0255), nome, lançamentos. Só o parent e a ordem.
    let col
    try {
      col = app.findCollectionByNameOrId('financial_categories')
    } catch (e0) {
      console.log('[0257-ERR-COLLECTION]', String(e0).slice(0, 150))
      return
    }

    let grupo = null
    try {
      const achados = app.findRecordsByFilter(
        'financial_categories',
        'name = {:n} && type = {:t}',
        '',
        1,
        0,
        { n: 'Custos com Funcionários', t: 'despesa' },
      )
      if (achados && achados.length > 0) grupo = achados[0]
    } catch (e1) {
      console.log('[0257-ERR-GRUPO]', String(e1).slice(0, 150))
    }

    if (!grupo) {
      console.log('[0257] grupo Custos com Funcionarios nao encontrado — nada feito')
      return
    }

    let cat = null
    try {
      const achados = app.findRecordsByFilter(
        'financial_categories',
        'name = {:n} && type = {:t}',
        '',
        1,
        0,
        { n: 'Pró-Labore e Salários', t: 'despesa' },
      )
      if (achados && achados.length > 0) cat = achados[0]
    } catch (e2) {
      console.log('[0257-ERR-CATEGORIA]', String(e2).slice(0, 150))
    }

    if (!cat) {
      console.log('[0257] Pró-Labore e Salários nao encontrada — nada feito')
      return
    }

    try {
      cat.set('parent', grupo.id)
      cat.set('sort_order', 13)
      // NÃO toca em is_active (segue true) nem em dre_group.
      app.save(cat)
      console.log(
        '[0257] Pró-Labore e Salários agora é folha de ' +
          grupo.getString('name') +
          ' (ativa=' +
          (cat.getBool('is_active') ? 'sim' : 'nao') +
          ', dre_group=' +
          String(cat.getString('dre_group') || '') +
          ')',
      )
    } catch (e3) {
      console.log('[0257-ERR-SAVE]', String(e3).slice(0, 150))
      return
    }

    // conferência: folhas do grupo agora
    try {
      const folhas = app.findRecordsByFilter(
        'financial_categories',
        'parent = {:p}',
        'sort_order,name',
        200,
        0,
        { p: grupo.id },
      )
      const nomes = []
      for (let i = 0; i < folhas.length; i++) nomes.push(folhas[i].getString('name'))
      console.log('[0257] folhas do grupo (' + folhas.length + '): ' + nomes.join(', '))
    } catch (e4) {
      console.log('[0257-ERR-LOG]', String(e4).slice(0, 150))
    }
  },
  (app) => {
    // Não desfaz: a árvore é dado de trabalho. Para voltar à raiz, o Raphael
    // mexe pela tela de Categorias.
  },
)
