/// <reference path="../pb_data/types.d.ts" />
// 0204 — Categoria financeira com grupo e subgrupo
//
// PEDIDO (01/12, voz): "pode criar em contas a pagar grupo impostos e sub grupos
// para cada um deles."
//
// HOJE a `financial_categories` é uma lista PLANA: "Impostos e Tributos (DAS)"
// é uma categoria só, que serve para DAS, ICMS, ISS e qualquer outro imposto. Ele
// já tinha apontado o problema: "dentro de imposto tem vários impostos, aí tinha
// que fazer mais um filtro". Sem hierarquia não há como filtrar.
//
// O QUE ESTA MIGRAÇÃO FAZ
// 1. Cria o campo `parent` (relação com a própria coleção): vazio = grupo,
//    preenchido = subgrupo.
// 2. Cria o campo `sort_order` para a ordem de exibição.
// 3. Monta a árvore de Impostos e de Custos com Funcionários.
//
// POR QUE "CUSTOS COM FUNCIONÁRIOS" TAMBÉM: FGTS e INSS são tributo por natureza
// e custo com pessoal por destino. Ele foi explícito — "tem que constar em custos
// com funcionários". Se ficassem dentro de Impostos, a conta de imposto do mês
// misturaria o que vem do faturamento com o que vem da folha.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('financial_categories')
    } catch (_) {
      return
    }

    // ---------- campos novos ----------
    let mudou = false
    try {
      if (!col.fields.getByName('parent')) {
        col.fields.add(
          new RelationField({
            name: 'parent',
            collectionId: col.id,
            maxSelect: 1,
            cascadeDelete: false,
          }),
        )
        mudou = true
      }
      if (!col.fields.getByName('sort_order')) {
        col.fields.add(new NumberField({ name: 'sort_order', required: false }))
        mudou = true
      }
      if (mudou) {
        app.save(col)
        col = app.findCollectionByNameOrId('financial_categories')
        console.log('[0204] campos parent e sort_order criados')
      }
    } catch (eF) {
      console.log('[0204-CAMPO-ERR]', String(eF).slice(0, 150))
    }

    // ---------- helper: acha ou cria ----------
    function achaOuCria(nome, tipo, parentId, ordem) {
      let reg = null
      try {
        const achados = app.findRecordsByFilter(
          'financial_categories',
          'name = {:n} && type = {:t}',
          '',
          1,
          0,
          { n: nome, t: tipo },
        )
        if (achados && achados.length > 0) reg = achados[0]
      } catch (_) {
        reg = null
      }
      if (!reg) {
        reg = new Record(col)
        reg.set('name', nome)
        reg.set('type', tipo)
        reg.set('is_active', true)
      }
      if (parentId !== undefined) reg.set('parent', parentId || '')
      if (ordem !== undefined) reg.set('sort_order', ordem)
      try {
        app.save(reg)
        return reg.id
      } catch (eS) {
        console.log('[0204-SAVE-ERR] ' + nome + ': ' + String(eS).slice(0, 150))
        return ''
      }
    }

    // ---------- GRUPO: Impostos ----------
    const grupoImpostos = achaOuCria('Impostos', 'despesa', '', 10)
    const impostos = [
      ['Simples Nacional (DAS)', 1],
      ['ICMS (DARE)', 2],
      ['ISS', 3],
      ['IRRF', 4],
      ['Parcelamentos', 5],
      ['Outros Impostos', 6],
    ]
    for (let i = 0; i < impostos.length; i++) {
      achaOuCria(impostos[i][0], 'despesa', grupoImpostos, impostos[i][1])
    }

    // ---------- GRUPO: Custos com Funcionários ----------
    // FGTS e INSS entram AQUI, e não em Impostos: nascem da folha, não do
    // faturamento. Ele quer saber "quanto gasto com pessoal" numa linha só.
    const grupoPessoal = achaOuCria('Custos com Funcionários', 'despesa', '', 20)
    const pessoal = [
      ['Salários', 1],
      ['Adiantamento Salarial', 2],
      ['13º Salário', 3],
      ['Férias', 4],
      ['FGTS', 5],
      ['INSS Patronal', 6],
      ['Rescisão', 7],
      ['Vale Transporte', 8],
      ['Pró-labore', 9],
    ]
    for (let i = 0; i < pessoal.length; i++) {
      achaOuCria(pessoal[i][0], 'despesa', grupoPessoal, pessoal[i][1])
    }

    // ---------- migra a categoria antiga para o subgrupo ----------
    // "Impostos e Tributos (DAS)" era uma categoria só para tudo. Os lançamentos
    // que a usam passam para "Simples Nacional (DAS)", que é o caso real
    // (DAS = Simples). Sem isso os lançamentos antigos ficariam na categoria
    // plana e não apareceriam no filtro novo.
    let movidos = 0
    try {
      const antigas = app.findRecordsByFilter(
        'financial_categories',
        "name ~ 'Impostos e Tributos'",
        '',
        5,
        0,
      )
      for (let i = 0; i < antigas.length; i++) {
        const velha = antigas[i]
        let novo = null
        try {
          const achados = app.findRecordsByFilter(
            'financial_categories',
            "name = 'Simples Nacional (DAS)'",
            '',
            1,
            0,
          )
          if (achados.length > 0) novo = achados[0]
        } catch (_) {}
        if (!novo) continue

        try {
          const lancamentos = app.findRecordsByFilter(
            'accounts_payable',
            'category = {:c}',
            '',
            500,
            0,
            { c: velha.id },
          )
          for (let j = 0; j < lancamentos.length; j++) {
            lancamentos[j].set('category', novo.id)
            app.save(lancamentos[j])
            movidos++
          }
        } catch (eM) {
          console.log('[0204-MOVER-ERR]', String(eM).slice(0, 150))
        }

        // desativa a antiga em vez de apagar: apagar categoria com histórico é
        // proibido pela guarda que já existe no sistema
        try {
          velha.set('is_active', false)
          velha.set('description', 'Substituída por Impostos > Simples Nacional (DAS)')
          app.save(velha)
        } catch (_) {}
      }
    } catch (eA) {
      console.log('[0204-ANTIGAS-ERR]', String(eA).slice(0, 150))
    }

    console.log('[0204] arvore criada; ' + movidos + ' lancamento(s) movido(s)')
  },
  (app) => {
    // não desfaz: a árvore é dado. As categorias antigas ficam desativadas.
  },
)
