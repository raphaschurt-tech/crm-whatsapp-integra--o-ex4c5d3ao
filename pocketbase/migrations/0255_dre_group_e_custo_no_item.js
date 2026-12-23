migrate(
  (app) => {
    // 0255 — FASE 1 DOS RELATORIOS: o dado que falta para a DRE fechar sozinha.
    //
    // Aprovado pelo Raphael em 22/12/2026 ("aprovo a fase 1").
    //
    // O QUE ESTA MIGRATION FAZ (so estrutura + preenchimento; nenhuma tela):
    //
    // 1) financial_categories ganha o campo `dre_group`: o grupo da DRE a que a
    //    categoria pertence. Estrutura tirada do fechamento que o Raphael
    //    mandou (Relatorio Executivo RPA nov/2026, onzset):
    //      receita_bruta        -> receita com vendas, rendimentos
    //      deducao              -> ICMS, COFINS, ISS, PIS, estorno para clientes
    //      custo_variavel       -> fornecedores, frete, combustivel
    //      despesa_operacional  -> pessoal, servicos, administrativas, ocupacao
    //      despesa_financeira   -> cartao, juros pagos, tarifa bancaria, taxas
    //      imposto              -> IRPJ, CSLL, IRRF
    //      investimento         -> distribuicao de lucro
    //      financiamento        -> pagamento / obtencao de emprestimo
    //    A receita liquida, o EBITDA, o lucro liquido, a margem de contribuicao
    //    e o ponto de equilibrio saem dos grupos — nao sao campo.
    //
    // 2) order_items ganha `unit_cost`, `cost_total` e `cost_source`: o custo
    //    do produto NO MOMENTO da venda. Sem isso, margem por produto/cliente
    //    usaria o custo de hoje e enganaria o relatorio do mes passado.
    //
    // 3) SUGESTAO de classificacao das categorias que ja existem (dre_group
    //    vazio), olhando o nome. Nao apaga nem desativa nada. O Raphael revisa e
    //    corrige na tela quando quiser — o que estiver fora vira "sem grupo".
    //
    // 4) Custo nos itens antigos: preenchido com o custo ATUAL do produto e
    //    marcado `cost_source = 'custo_atual_23-12-2026'`, para o relatorio
    //    saber que aquele numero nao e o custo da data da venda.
    //
    // O QUE NAO MUDA: campo de valor, regra de acesso ou tela. So entra campo
    // novo (vazio) e preenchimento marcado.
    const GRUPOS = [
      'receita_bruta',
      'deducao',
      'custo_variavel',
      'despesa_operacional',
      'despesa_financeira',
      'imposto',
      'investimento',
      'financiamento',
    ]

    // ---------- 1) financial_categories.dre_group
    try {
      const cats = app.findCollectionByNameOrId('financial_categories')
      if (!cats.fields.getByName('dre_group')) {
        cats.fields.add(new SelectField({ name: 'dre_group', values: GRUPOS, maxSelect: 1 }))
        app.save(cats)
        console.log('[0255] financial_categories.dre_group criado')
      }
    } catch (e1) {
      console.log('[0255-ERR-CATEGORIA]', String(e1).slice(0, 200))
    }

    // ---------- 2) order_items: custo no momento da venda
    try {
      const itens = app.findCollectionByNameOrId('order_items')
      let mudou = false
      if (!itens.fields.getByName('unit_cost')) {
        itens.fields.add(new NumberField({ name: 'unit_cost' }))
        mudou = true
      }
      if (!itens.fields.getByName('cost_total')) {
        itens.fields.add(new NumberField({ name: 'cost_total' }))
        mudou = true
      }
      if (!itens.fields.getByName('cost_source')) {
        itens.fields.add(new TextField({ name: 'cost_source', max: 60 }))
        mudou = true
      }
      if (mudou) {
        app.save(itens)
        console.log('[0255] order_items.unit_cost/cost_total/cost_source criados')
      }
    } catch (e2) {
      console.log('[0255-ERR-ITEM]', String(e2).slice(0, 200))
    }

    // ---------- 3) sugestao de grupo para as categorias que ja existem
    // (nomes conferidos no banco: seed da 0096 + arvore da 0204)
    const SUGESTAO = {
      'Venda de Peças': 'receita_bruta',
      'Prestação de Serviços': 'receita_bruta',
      'Outras Receitas': 'receita_bruta',
      'Simples Nacional (DAS)': 'deducao',
      'Impostos e Tributos (DAS)': 'deducao',
      ICMS: 'deducao',
      'ICMS (DARE)': 'deducao',
      ISS: 'deducao',
      IRRF: 'imposto',
      Parcelamentos: 'imposto',
      'Outros Impostos': 'imposto',
      Impostos: 'imposto',
      'Fornecedores de Peças (NF-e)': 'custo_variavel',
      'Custos com Funcionários': 'despesa_operacional',
      Salários: 'despesa_operacional',
      'Pró-Labore e Salários': 'despesa_operacional',
      'Pró-labore': 'despesa_operacional',
      'Adiantamento Salarial': 'despesa_operacional',
      '13º Salário': 'despesa_operacional',
      Férias: 'despesa_operacional',
      FGTS: 'despesa_operacional',
      'INSS Patronal': 'despesa_operacional',
      Rescisão: 'despesa_operacional',
      'Vale Transporte': 'despesa_operacional',
      'Aluguel e Condomínio': 'despesa_operacional',
      'Energia Elétrica': 'despesa_operacional',
      'Água e Saneamento': 'despesa_operacional',
      'Internet e Telefonia': 'despesa_operacional',
      'Serviços de Terceiros e Manutenção': 'despesa_operacional',
    }

    let marcadas = 0
    try {
      const todas = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < todas.length; i++) {
        const c = todas[i]
        if (String(c.getString('dre_group') || '').trim()) continue
        const nome = String(c.getString('name') || '').trim()
        const g = SUGESTAO[nome]
        if (!g) continue
        c.set('dre_group', g)
        app.save(c)
        marcadas++
      }
      console.log('[0255] categorias com grupo sugerido: ' + marcadas)
    } catch (e3) {
      console.log('[0255-ERR-SUGESTAO]', String(e3).slice(0, 200))
    }

    // ---------- 4) custo nos itens de pedido antigos (marcado como custo atual)
    let itensMarcados = 0
    try {
      let off = 0
      for (let k = 0; k < 60; k++) {
        // sem filtro em campo recem-criado: percorre e decide em JS
        const lote = app.findRecordsByFilter('order_items', 'id != ""', 'created', 200, off)
        if (!lote || lote.length === 0) break
        for (let i = 0; i < lote.length; i++) {
          const it = lote[i]
          if (String(it.getString('cost_source') || '').trim()) continue
          if (String(it.getString('item_type') || 'produto') === 'servico') continue
          const pid = it.getString('product_id')
          if (!pid) continue
          let custo = 0
          try {
            custo = Number(app.findRecordById('products', pid).get('cost') || 0)
          } catch (_) {
            custo = 0
          }
          if (!(custo > 0)) continue
          const qtd = Number(it.get('quantity_ordered') || 0)
          it.set('unit_cost', custo)
          it.set('cost_total', Number((custo * qtd).toFixed(2)))
          it.set('cost_source', 'custo_atual_23-12-2026')
          app.save(it)
          itensMarcados++
        }
        off += 200
      }
      console.log('[0255] itens antigos com custo atual: ' + itensMarcados)
    } catch (e4) {
      console.log('[0255-ERR-CUSTO-ANTIGO]', String(e4).slice(0, 200))
    }
  },
  (app) => {
    // Desfaz so o esquema. Os valores preenchidos (dre_group, custo) ficam nos
    // registros: sao dado de trabalho, nao configuracao.
    try {
      const cats = app.findCollectionByNameOrId('financial_categories')
      if (cats.fields.getByName('dre_group')) {
        cats.fields.removeByName('dre_group')
        app.save(cats)
      }
    } catch (_) {}
    try {
      const itens = app.findCollectionByNameOrId('order_items')
      if (itens.fields.getByName('unit_cost')) itens.fields.removeByName('unit_cost')
      if (itens.fields.getByName('cost_total')) itens.fields.removeByName('cost_total')
      if (itens.fields.getByName('cost_source')) itens.fields.removeByName('cost_source')
      app.save(itens)
    } catch (_) {}
  },
)
