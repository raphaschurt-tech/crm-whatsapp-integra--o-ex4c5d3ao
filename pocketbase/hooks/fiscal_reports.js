// Relatorios pedidos pelo Raphael em 05/12 (voz).
//
// 1) Receita por CSOSN — o que precisa separado no DAS. Venda de peca que veio
//    com ST tem a receita APARTADA, senao o ICMS e pago duas vezes (o fornecedor
//    ja recolheu). Fonte: order_items da OS faturada + products.tax_code.
//
// 2) Gastos por categoria e fornecedor — hoje ele faz tudo misturado e nao
//    consegue ver quanto gasta com o que. Fonte: accounts_payable.
//
// 3) Clientes por recencia — quem nao compra ha 3, 6 e 12 meses, para captacao.
//    Fonte: customers.last_interaction_at.
//
// 4) OS — relatorio de conferencia do que foi feito no periodo.
//
// NOMES REAIS (conferidos no esquema, nao supostos):
//   orders: code, client_name, customer_id, total, commercial_status,
//           financial_status, fiscal_document, fiscal_status, vehicle,
//           vehicle_plate, vehicle_km
//   order_items: order_id, product_id, sku, name, unit_price,
//                quantity_ordered, line_total, item_type, service_description
//
// REGRA DO JSVM DO SKIP CLOUD: cada callback roda em pool separado, sem enxergar
// funcao nem variavel de topo. Tudo inline, um alvo por rota.

// ---------------------------------------------------------------- 1. DAS
routerAdd(
  'GET',
  '/backend/v1/reports/receita-por-csosn',
  (e) => {
    let de = ''
    let ate = ''
    try {
      de = String(e.request.url.query().get('de') || '')
      ate = String(e.request.url.query().get('ate') || '')
    } catch (_) {}
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    const porCodigo = {}
    const porProduto = {}
    let total = 0
    let semCodigoValor = 0
    let semCodigoItens = 0
    let nOs = 0

    try {
      const ops = $app.findRecordsByFilter(
        'orders',
        'commercial_status != "cancelado"',
        '-created',
        3000,
        0,
      )
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        const data = String(op.getString('created') || '').slice(0, 10)
        if (data < de || data > ate) continue

        let itens = []
        try {
          itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 300, 0, {
            o: op.id,
          })
        } catch (_) {
          itens = []
        }
        if (itens.length > 0) nOs++

        for (let k = 0; k < itens.length; k++) {
          const it = itens[k]
          const tipo = String(it.getString('item_type') || 'produto')
          if (tipo === 'servico') continue
          if (it.getBool('is_courtesy')) continue

          const qtd = Number(it.get('quantity_ordered') || 0)
          const unit = Number(it.get('unit_price') || 0)
          let valor = Number(it.get('line_total') || 0)
          if (!valor) valor = Number((qtd * unit).toFixed(2))
          if (valor <= 0) continue

          let prod = null
          const prodId = it.getString('product_id')
          if (prodId) {
            try {
              prod = $app.findRecordById('products', prodId)
            } catch (_) {}
          }

          const codigo = prod ? String(prod.getString('tax_code') || '') : ''
          const chave = codigo || 'sem_codigo'
          if (!porCodigo[chave]) porCodigo[chave] = { valor: 0, itens: 0 }
          porCodigo[chave].valor = Number((porCodigo[chave].valor + valor).toFixed(2))
          porCodigo[chave].itens += 1
          total = Number((total + valor).toFixed(2))

          if (!codigo) {
            semCodigoValor = Number((semCodigoValor + valor).toFixed(2))
            semCodigoItens += 1
          } else {
            const sku = it.getString('sku') || (prod ? prod.getString('sku') : '')
            const chaveP = codigo + '||' + sku
            if (!porProduto[chaveP]) {
              porProduto[chaveP] = {
                sku: sku,
                nome: it.getString('name') || (prod ? prod.getString('name') : ''),
                codigo: codigo,
                tem_st: prod ? Boolean(prod.getBool('has_st')) : false,
                fonte: prod ? prod.getString('tax_source') || '' : '',
                valor: 0,
                qtd: 0,
              }
            }
            porProduto[chaveP].valor = Number((porProduto[chaveP].valor + valor).toFixed(2))
            porProduto[chaveP].qtd = Number((porProduto[chaveP].qtd + qtd).toFixed(4))
          }
        }
      }
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const nomes = {
      102: 'Venda normal do Simples (tributada, sem ST)',
      500: 'ICMS ja recolhido por ST — separar no DAS',
      400: 'Nao tributada',
      103: 'Isencao na faixa de receita',
      900: 'Outros',
      sem_codigo: 'SEM CLASSIFICACAO — produto sem codigo vindo de nota',
    }
    const linhas = []
    const chaves = Object.keys(porCodigo)
    for (let i = 0; i < chaves.length; i++) {
      const c = chaves[i]
      const v = porCodigo[c]
      linhas.push({
        codigo: c === 'sem_codigo' ? '' : c,
        descricao: nomes[c] || c,
        itens: v.itens,
        valor: v.valor,
        percentual: total > 0 ? Number(((v.valor / total) * 100).toFixed(2)) : 0,
      })
    }
    linhas.sort(function (a, b) {
      return b.valor - a.valor
    })

    const produtos = []
    const chavesP = Object.keys(porProduto)
    for (let i = 0; i < chavesP.length; i++) produtos.push(porProduto[chavesP[i]])
    produtos.sort(function (a, b) {
      return b.valor - a.valor
    })

    return e.json(200, {
      ok: true,
      periodo: { de: de, ate: ate },
      total: total,
      ordens: nOs,
      linhas: linhas,
      produtos: produtos.slice(0, 200),
      alerta:
        semCodigoItens > 0
          ? semCodigoItens +
            ' item(ns) sem codigo tributario, somando R$ ' +
            semCodigoValor.toFixed(2) +
            '. Sao produtos que ainda nao receberam nota de entrada com CSOSN.'
          : '',
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------- 2. Gastos
routerAdd(
  'GET',
  '/backend/v1/reports/gastos',
  (e) => {
    let de = ''
    let ate = ''
    try {
      de = String(e.request.url.query().get('de') || '')
      ate = String(e.request.url.query().get('ate') || '')
    } catch (_) {}
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    // Nome legivel das categorias (o campo guarda o id).
    const nomesCat = {}
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 300, 0)
      for (let i = 0; i < cats.length; i++) {
        nomesCat[cats[i].id] = cats[i].getString('name') || cats[i].id
      }
    } catch (_) {}

    const porCategoria = {}
    const porFornecedor = {}
    let total = 0

    try {
      const contas = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 3000, 0)
      for (let i = 0; i < contas.length; i++) {
        const c = contas[i]
        const venc = String(c.getString('due_date') || '').slice(0, 10)
        if (venc < de || venc > ate) continue
        const valor = Number(c.get('amount') || 0)
        if (valor <= 0) continue
        total = Number((total + valor).toFixed(2))

        const catId = String(c.getString('category') || '')
        const cat = catId ? nomesCat[catId] || catId : 'sem categoria'
        if (!porCategoria[cat]) porCategoria[cat] = { valor: 0, contas: 0 }
        porCategoria[cat].valor = Number((porCategoria[cat].valor + valor).toFixed(2))
        porCategoria[cat].contas += 1

        const forn = String(
          c.getString('supplier_name') || c.getString('description') || 'nao identificado',
        ).slice(0, 60)
        if (!porFornecedor[forn]) porFornecedor[forn] = { valor: 0, contas: 0 }
        porFornecedor[forn].valor = Number((porFornecedor[forn].valor + valor).toFixed(2))
        porFornecedor[forn].contas += 1
      }
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const cat = []
    const ck = Object.keys(porCategoria)
    for (let i = 0; i < ck.length; i++) {
      cat.push({
        categoria: ck[i],
        valor: porCategoria[ck[i]].valor,
        contas: porCategoria[ck[i]].contas,
        percentual: total > 0 ? Number(((porCategoria[ck[i]].valor / total) * 100).toFixed(2)) : 0,
      })
    }
    cat.sort(function (a, b) {
      return b.valor - a.valor
    })

    const forn = []
    const fk = Object.keys(porFornecedor)
    for (let i = 0; i < fk.length; i++) {
      forn.push({
        fornecedor: fk[i],
        valor: porFornecedor[fk[i]].valor,
        contas: porFornecedor[fk[i]].contas,
        percentual: total > 0 ? Number(((porFornecedor[fk[i]].valor / total) * 100).toFixed(2)) : 0,
      })
    }
    forn.sort(function (a, b) {
      return b.valor - a.valor
    })

    return e.json(200, {
      ok: true,
      periodo: { de: de, ate: ate },
      total: total,
      categorias: cat,
      fornecedores: forn.slice(0, 60),
    })
  },
  $apis.requireAuth(),
)

// --------------------------------------------- 3. Clientes por recencia
routerAdd(
  'GET',
  '/backend/v1/reports/clientes-recencia',
  (e) => {
    const buckets = {
      ate_90: { rotulo: '0 a 3 meses', clientes: [] },
      '90_180': { rotulo: '3 a 6 meses', clientes: [] },
      '180_365': { rotulo: '6 a 12 meses', clientes: [] },
      mais_365: { rotulo: 'mais de 12 meses', clientes: [] },
      nunca: { rotulo: 'nunca comprou', clientes: [] },
    }
    const totais = {
      ate_90: 0,
      '90_180': 0,
      '180_365': 0,
      mais_365: 0,
      nunca: 0,
    }
    const hoje = new Date(Date.now() - 3 * 3600 * 1000)

    try {
      const clientes = $app.findRecordsByFilter(
        'customers',
        'is_internal = false && deleted = false',
        '-last_interaction_at',
        20000,
        0,
      )

      for (let i = 0; i < clientes.length; i++) {
        const c = clientes[i]
        const iso = String(c.getString('last_interaction_at') || '').trim()
        let faixa = 'nunca'
        if (iso) {
          const d = new Date(iso)
          const dias = Math.floor((hoje.getTime() - d.getTime()) / 86400000)
          if (!isNaN(dias)) {
            if (dias <= 90) faixa = 'ate_90'
            else if (dias <= 180) faixa = '90_180'
            else if (dias <= 365) faixa = '180_365'
            else faixa = 'mais_365'
          }
        }
        totais[faixa]++
        // Guarda so os primeiros 300 de cada faixa para a tela nao pesar.
        if (buckets[faixa].clientes.length < 300) {
          buckets[faixa].clientes.push({
            id: c.id,
            nome: c.getString('name') || '',
            telefone: c.getString('phone') || '',
            ultima: iso ? iso.slice(0, 10) : '',
            souis: c.getString('souis_code') || '',
          })
        }
      }

      const resumo = []
      const chaves = Object.keys(buckets)
      for (let i = 0; i < chaves.length; i++) {
        resumo.push({
          faixa: chaves[i],
          rotulo: buckets[chaves[i]].rotulo,
          quantidade: totais[chaves[i]],
          amostra: buckets[chaves[i]].clientes.length,
        })
      }

      return e.json(200, {
        ok: true,
        total_clientes: clientes.length,
        resumo: resumo,
        detalhe: buckets,
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------ 4. OS
routerAdd(
  'GET',
  '/backend/v1/reports/os',
  (e) => {
    let de = ''
    let ate = ''
    try {
      de = String(e.request.url.query().get('de') || '')
      ate = String(e.request.url.query().get('ate') || '')
    } catch (_) {}
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    const lista = []
    let total = 0
    try {
      const ops = $app.findRecordsByFilter('orders', 'id != ""', '-created', 2000, 0)
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        const data = String(op.getString('created') || '').slice(0, 10)
        if (data < de || data > ate) continue

        let nProd = 0
        let nServ = 0
        let valorCalc = 0
        try {
          const itens = $app.findRecordsByFilter(
            'order_items',
            'order_id = {:o}',
            'created',
            300,
            0,
            {
              o: op.id,
            },
          )
          for (let k = 0; k < itens.length; k++) {
            const it = itens[k]
            const tipo = String(it.getString('item_type') || 'produto')
            if (tipo === 'servico') nServ++
            else nProd++
            let v = Number(it.get('line_total') || 0)
            if (!v) v = Number(it.get('quantity_ordered') || 0) * Number(it.get('unit_price') || 0)
            valorCalc += v
          }
        } catch (_) {}

        const valorOs = Number(op.get('total') || 0) || Number(valorCalc.toFixed(2))
        total += valorOs

        lista.push({
          os: op.getString('code') || op.id,
          data: data,
          cliente: op.getString('client_name') || '',
          veiculo: op.getString('vehicle') || '',
          placa: op.getString('vehicle_plate') || '',
          km: op.get('vehicle_km') || '',
          produtos: nProd,
          servicos: nServ,
          valor: Number(valorOs.toFixed(2)),
          comercial: op.getString('commercial_status') || '',
          financeiro: op.getString('financial_status') || '',
          documento: op.getString('fiscal_document') || '',
          fiscal: op.getString('fiscal_status') || '',
        })
      }
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    lista.sort(function (a, b) {
      return a.data < b.data ? 1 : -1
    })

    return e.json(200, {
      ok: true,
      periodo: { de: de, ate: ate },
      total: Number(total.toFixed(2)),
      quantidade: lista.length,
      os: lista,
    })
  },
  $apis.requireAuth(),
)
