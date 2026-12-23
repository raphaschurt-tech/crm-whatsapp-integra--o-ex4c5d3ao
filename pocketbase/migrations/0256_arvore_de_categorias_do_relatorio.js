migrate(
  (app) => {
    // 0256 — PLANO DE CONTAS SEGUINDO A ARVORE DO RELATORIO ONZSET
    //
    // PEDIDO (23/12, Raphael): "Cria as categorias que faltam no financeiro,
    // seguindo a arvore do relatorio onzset". Fase 1 ja publicada na 0255
    // (campo dre_group, custo no item do pedido).
    //
    // REGRA DESTA MIGRATION — NAO DUPLICAR:
    // o CRM ja tem categorias que cumprem o papel de uma linha do relatorio com
    // outro nome. Essas sao REAPROVEITADAS (e so reposicionadas na arvore), e
    // nao criadas de novo. Duas categorias para a mesma despesa estragariam a
    // DRE na hora do lancamento. Exemplos:
    //   relatorio "Fornecedores"          -> CRM "Fornecedores de Pecas (NF-e)"
    //   relatorio "Consumo de Energia"    -> CRM "Energia Eletrica"
    //   relatorio "Consumo de agua"       -> CRM "Agua e Saneamento"
    //   relatorio "Telefonia e Internet"  -> CRM "Internet e Telefonia"
    //   relatorio "Servicos Terceirizados"-> CRM "Servicos de Terceiros e Manutencao"
    //   relatorio "ICMS"                  -> CRM "ICMS (DARE)"
    //   relatorio "INSS"                  -> CRM "INSS Patronal"
    //   relatorio "Pró-Labore"            -> CRM "Pró-labore"
    //
    // ARVORE (grupo > categoria), como no relatorio de nov/2026:
    //   Receita bruta (soltas): Receita com Vendas*, Rendimentos, Adiantamento
    //     de Duplicatas  (*papel ja cumprido por "Venda de Pecas" + "Prestacao
    //     de Servicos"; NAO criei "Receita com Vendas" para nao somar duas vezes)
    //   Deducoes: Estorno para Clientes, ICMS, COFINS, ISS, PIS
    //   Custos Operacionais: Fornecedores, Frete, Combustivel
    //   Impostos: Simples Nacional (DAS), IRRF, IRPJ, CSLL, Parcelamentos, Outros
    //   Custos com Funcionarios: Salarios, Adiantamento Salarial, 13o, INSS,
    //     FGTS, Pro-labore, Vale Transporte, Rescisao, Ferias, Extras,
    //     Ajuda de Custo, Comissao
    //   Despesas Administrativas: Consumo de Energia, Documentacao, Telefonia e
    //     Internet, Consumo de agua
    //   Despesa com Ocupacao: Aluguel e Condominio, IPTU, Reparos e Manutencao
    //   Despesas com Servicos: Clinica Medica, Sistema, Honorarios Contabeis,
    //     Marketing, Servicos Terceirizados, Seguros, Processo Judicial,
    //     Consultoria Empresarial, Assessoria Juridica
    //   Outras Receitas e Despesas Operacionais: Pagamentos nao identificados,
    //     Despesas Variaveis, Outras despesas
    //   Despesas Financeiras: Cartao de Credito, Juros pagos, Tarifa bancaria,
    //     Taxas e contribuicoes
    //   Investimentos: Distribuicao de Lucro
    //   Atividade de Financiamento: Pagamento de emprestimo, Obtencao de emprestimo
    //
    // O grupo nao recebe lancamento (a tela so oferece categoria folha), entao
    // os grupos ficam sem dre_group: quem carrega o grupo da DRE e a folha.

    let col
    try {
      col = app.findCollectionByNameOrId('financial_categories')
    } catch (e0) {
      console.log('[0256-ERR-COLLECTION]', String(e0).slice(0, 150))
      return
    }

    const criadas = []

    function buscar(nome, tipo) {
      try {
        const achados = app.findRecordsByFilter(
          'financial_categories',
          'name = {:n} && type = {:t}',
          '',
          1,
          0,
          { n: nome, t: tipo },
        )
        if (achados && achados.length > 0) return achados[0]
      } catch (_) {}
      return null
    }

    // acha pelo primeiro nome equivalente que existir; se nenhum existir, cria
    // com o nome padrao (o do relatorio)
    function achaOuCria(equivalentes, tipo, parentId, ordem, cor, dre) {
      let reg = null
      for (let i = 0; i < equivalentes.length; i++) {
        reg = buscar(equivalentes[i], tipo)
        if (reg) break
      }
      let novo = false
      if (!reg) {
        reg = new Record(col)
        reg.set('name', equivalentes[0])
        reg.set('type', tipo)
        reg.set('is_active', true)
        novo = true
      }
      if (parentId !== undefined) reg.set('parent', parentId || '')
      if (ordem !== undefined) reg.set('sort_order', ordem)
      if (novo && cor) reg.set('color', cor)
      if (dre !== undefined) reg.set('dre_group', dre)
      try {
        app.save(reg)
        if (novo) criadas.push(reg.getString('name'))
        return reg.id
      } catch (eS) {
        console.log('[0256-SAVE-ERR] ' + equivalentes[0] + ': ' + String(eS).slice(0, 150))
        return ''
      }
    }

    function grupo(nome, ordem, cor) {
      // dre_group do GRUPO nao e tocado: grupo nao recebe lancamento (a tela
      // so oferece a folha). O que a 0255 sugeriu para Impostos e Custos com
      // Funcionarios fica como esta.
      const id = achaOuCria([nome], 'despesa', '', ordem, cor, undefined)
      return id
    }

    // ---------- RECEITA BRUTA (soltas, sem grupo) ----------
    // "Venda de Pecas" e "Prestacao de Servicos" ja existem e ficam como estao.
    achaOuCria(['Rendimentos'], 'receita', '', 31, '#10b981', 'receita_bruta')
    achaOuCria(['Adiantamento de Duplicatas'], 'receita', '', 32, '#059669', 'receita_bruta')

    // ---------- DEDUCOES ----------
    const gDed = grupo('Deduções', 40, '#dc2626')
    achaOuCria(['Estorno para Clientes'], 'despesa', gDed, 1, '#dc2626', 'deducao')
    achaOuCria(['ICMS', 'ICMS (DARE)'], 'despesa', gDed, 2, '#dc2626', 'deducao')
    achaOuCria(['COFINS'], 'despesa', gDed, 3, '#dc2626', 'deducao')
    achaOuCria(['ISS'], 'despesa', gDed, 4, '#dc2626', 'deducao')
    achaOuCria(['PIS'], 'despesa', gDed, 5, '#dc2626', 'deducao')

    // ---------- CUSTOS OPERACIONAIS ----------
    const gCusto = grupo('Custos Operacionais', 50, '#64748b')
    achaOuCria(
      ['Fornecedores', 'Fornecedores de Peças (NF-e)'],
      'despesa',
      gCusto,
      1,
      '#64748b',
      'custo_variavel',
    )
    achaOuCria(['Frete'], 'despesa', gCusto, 2, '#64748b', 'custo_variavel')
    achaOuCria(['Combustível'], 'despesa', gCusto, 3, '#64748b', 'custo_variavel')

    // ---------- IMPOSTOS (grupo ja existe desde a 0204) ----------
    const gImp = achaOuCria(['Impostos'], 'despesa', '', 110, '#b91c1c', undefined)
    achaOuCria(['IRPJ'], 'despesa', gImp, 7, '#b91c1c', 'imposto')
    achaOuCria(['CSLL'], 'despesa', gImp, 8, '#b91c1c', 'imposto')

    // ---------- CUSTOS COM FUNCIONARIOS (grupo ja existe desde a 0204) ----------
    const gPes = achaOuCria(['Custos com Funcionários'], 'despesa', '', 60, '#8b5cf6', undefined)
    achaOuCria(['Extras'], 'despesa', gPes, 10, '#8b5cf6', 'despesa_operacional')
    achaOuCria(['Ajuda de Custo'], 'despesa', gPes, 11, '#8b5cf6', 'despesa_operacional')
    achaOuCria(['Comissão'], 'despesa', gPes, 12, '#8b5cf6', 'despesa_operacional')

    // ---------- DESPESAS ADMINISTRATIVAS ----------
    const gAdm = grupo('Despesas Administrativas', 80, '#0ea5e9')
    achaOuCria(
      ['Consumo de Energia', 'Energia Elétrica'],
      'despesa',
      gAdm,
      1,
      '#0ea5e9',
      'despesa_operacional',
    )
    achaOuCria(['Documentação'], 'despesa', gAdm, 2, '#0ea5e9', 'despesa_operacional')
    achaOuCria(
      ['Telefonia e Internet', 'Internet e Telefonia'],
      'despesa',
      gAdm,
      3,
      '#0ea5e9',
      'despesa_operacional',
    )
    achaOuCria(
      ['Consumo de água', 'Água e Saneamento'],
      'despesa',
      gAdm,
      4,
      '#0ea5e9',
      'despesa_operacional',
    )

    // ---------- DESPESA COM OCUPACAO ----------
    const gOcu = grupo('Despesa com Ocupação', 90, '#f97316')
    achaOuCria(['Aluguel e Condomínio'], 'despesa', gOcu, 1, '#f97316', 'despesa_operacional')
    achaOuCria(['IPTU'], 'despesa', gOcu, 2, '#f97316', 'despesa_operacional')
    achaOuCria(['Reparos e Manutenção'], 'despesa', gOcu, 3, '#f97316', 'despesa_operacional')

    // ---------- DESPESAS COM SERVICOS ----------
    const gSer = grupo('Despesas com Serviços', 70, '#a855f7')
    achaOuCria(['Clínica Médica'], 'despesa', gSer, 1, '#a855f7', 'despesa_operacional')
    achaOuCria(['Sistema'], 'despesa', gSer, 2, '#a855f7', 'despesa_operacional')
    achaOuCria(['Honorários Contábeis'], 'despesa', gSer, 3, '#a855f7', 'despesa_operacional')
    achaOuCria(['Marketing'], 'despesa', gSer, 4, '#a855f7', 'despesa_operacional')
    achaOuCria(
      ['Serviços Terceirizados', 'Serviços de Terceiros e Manutenção'],
      'despesa',
      gSer,
      5,
      '#a855f7',
      'despesa_operacional',
    )
    achaOuCria(['Seguros'], 'despesa', gSer, 6, '#a855f7', 'despesa_operacional')
    achaOuCria(['Processo Judicial'], 'despesa', gSer, 7, '#a855f7', 'despesa_operacional')
    achaOuCria(['Consultoria Empresarial'], 'despesa', gSer, 8, '#a855f7', 'despesa_operacional')
    achaOuCria(['Assessoria Jurídica'], 'despesa', gSer, 9, '#a855f7', 'despesa_operacional')

    // ---------- OUTRAS RECEITAS E DESPESAS OPERACIONAIS ----------
    const gOut = grupo('Outras Receitas e Despesas Operacionais', 100, '#94a3b8')
    achaOuCria(
      ['Pagamentos não identificados'],
      'despesa',
      gOut,
      1,
      '#94a3b8',
      'despesa_operacional',
    )
    achaOuCria(['Despesas Variáveis'], 'despesa', gOut, 2, '#94a3b8', 'despesa_operacional')
    achaOuCria(['Outras despesas'], 'despesa', gOut, 3, '#94a3b8', 'despesa_operacional')

    // ---------- DESPESAS FINANCEIRAS ----------
    const gFin = grupo('Despesas Financeiras', 120, '#ef4444')
    achaOuCria(['Cartão de Crédito'], 'despesa', gFin, 1, '#ef4444', 'despesa_financeira')
    achaOuCria(['Juros pagos'], 'despesa', gFin, 2, '#ef4444', 'despesa_financeira')
    achaOuCria(['Tarifa bancária'], 'despesa', gFin, 3, '#ef4444', 'despesa_financeira')
    achaOuCria(['Taxas e contribuições'], 'despesa', gFin, 4, '#ef4444', 'despesa_financeira')

    // ---------- INVESTIMENTOS ----------
    const gInv = grupo('Investimentos', 130, '#14b8a6')
    achaOuCria(['Distribuição de Lucro'], 'despesa', gInv, 1, '#14b8a6', 'investimento')

    // ---------- ATIVIDADE DE FINANCIAMENTO ----------
    const gFci = grupo('Atividade de Financiamento', 140, '#7c3aed')
    achaOuCria(['Pagamento de empréstimo'], 'despesa', gFci, 1, '#7c3aed', 'financiamento')
    achaOuCria(['Obtenção de empréstimo'], 'despesa', gFci, 2, '#7c3aed', 'financiamento')

    // ---------- relatorio final no log (para conferir sem abrir o banco) ----------
    try {
      const todas = app.findRecordsByFilter(
        'financial_categories',
        'id != ""',
        'sort_order,name',
        500,
        0,
      )
      let semGrupo = 0
      let semDre = 0
      for (let i = 0; i < todas.length; i++) {
        const c = todas[i]
        const temPai = String(c.getString('parent') || '').trim() !== ''
        if (!String(c.getString('dre_group') || '').trim()) {
          semDre++
          if (temPai) semGrupo++
        }
      }
      console.log('[0256] criadas=' + criadas.length + ' (' + criadas.join(', ') + ')')
      console.log(
        '[0256] total=' +
          todas.length +
          ' | folhas sem dre_group=' +
          semGrupo +
          ' | sem dre_group (inclui grupos)=' +
          semDre,
      )
    } catch (eL) {
      console.log('[0256-ERR-LOG]', String(eL).slice(0, 150))
    }
  },
  (app) => {
    // Nao desfaz: a arvore e dado de trabalho. Apagar categoria com lancamento
    // vinculado e proibido pela guarda do sistema; desfazer o esquema nao
    // devolveria a arvore anterior. Para remover, o Raphael faz pela tela.
  },
)
