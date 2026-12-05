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
//    Fonte: customers.last_interaction_at + orders.
//
// 4) OS impressa — relatorio de conferencia do que foi feito na semana.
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
    // Padrao: mes corrente (horario de Brasilia).
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    let linhas = []
    const porCodigo = {}
    const porProduto = {}
    let total = 0
    let semCodigoValor = 0
    let semCodigoItens = 0

    try {
      const ops = $app.findRecordsByFilter('orders', 'status != "cancelado"', '-created', 2000, 0)
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        const data = String(op.getString('created') || '').slice(0, 10)
        if (data < de || data > ate) continue

        let itens = []
        try {
          itens = $app.findRecordsByFilter('order_items', 'order = {:o}', 'created', 200, 0, {
            o: op.id,
          })
        } catch (_) {
          itens = []
        }

        for (let k = 0; k < itens.length; k++) {
          const it = itens[k]
          const prodId = it.getString('product')
          if (!prodId) continue
          let prod = null
          try {
            prod = $app.findRecordById('products', prodId)
          } catch (_) {
            continue
          }
          const qtd = Number(it.get('quantity') || 0)
          const unit = Number(it.get('unit_price') || 0)
          const valor = Number((qtd * unit).toFixed(2))
          if (valor <= 0) continue

          const codigo = String(prod.getString('tax_code') || '')
          const chave = codigo || 'sem_codigo'
          if (!porCodigo[chave]) porCodigo[chave] = { valor: 0, itens: 0 }
          porCodigo[chave].valor = Number((porCodigo[chave].valor + valor).toFixed(2))
          porCodigo[chave].itens += 1
          total = Number((total + valor).toFixed(2))

          if (!codigo) {
            semCodigoValor = Number((semCodigoValor + valor).toFixed(2))
            semCodigoItens += 1
          } else {
            const chaveP = codigo + '||' + prod.getString('sku')
            if (!porProduto[chaveP]) {
              porProduto[chaveP] = {
                sku: prod.getString('sku'),
                nome: prod.getString('name'),
                codigo: codigo,
                tem_st: Boolean(prod.getBool('has_st')),
                fonte: prod.getString('tax_source') || '',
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

    const produtos = Object.keys(porProduto).map(function (k) {
      return porProduto[k]
    })
    produtos.sort(function (a, b) {
      return b.valor - a.valor
    })

    return e.json(200, {
      ok: true,
      periodo: { de: de, ate: ate },
      total: total,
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

// ------------------------------------------------------- 2. Gastos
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

        const cat = String(c.getString('category') || 'sem_categoria')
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

    const cat = Object.keys(porCategoria).map(function (k) {
      return {
        categoria: k,
        valor: porCategoria[k].valor,
        contas: porCategoria[k].contas,
        percentual: total > 0 ? Number(((porCategoria[k].valor / total) * 100).toFixed(2)) : 0,
      }
    })
    cat.sort(function (a, b) {
      return b.valor - a.valor
    })
    const forn = Object.keys(porFornecedor).map(function (k) {
      return {
        fornecedor: k,
        valor: porFornecedor[k].valor,
        contas: porFornecedor[k].contas,
        percentual: total > 0 ? Number(((porFornecedor[k].valor / total) * 100).toFixed(2)) : 0,
      }
    })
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

// ------------------------------------------- 3. Clientes por recencia
routerAdd(
  'GET',
  '/backend/v1/reports/clientes-recencia',
  (e) => {
    // Corte em dias: 90 (3 meses), 180 (6 meses), 365 (12 meses).
    const cortes = [90, 180, 365]
    const buckets = {
      ate_90: { rotulo: '0 a 3 meses', clientes: [] },
      '90_180': { rotulo: '3 a 6 meses', clientes: [] },
      '180_365': { rotulo: '6 a 12 meses', clientes: [] },
      mais_365: { rotulo: 'mais de 12 meses', clientes: [] },
      nunca: { rotulo: 'nunca comprou', clientes: [] },
    }

    const hoje = new Date(Date.now() - 3 * 3600 * 1000)

    try {
      const clientes = $app.findRecordsByFilter(
        'customers',
        'is_internal = false && deleted = false',
        '-last_interaction_at',
        12000,
        0,
      )

      for (let i = 0; i < clientes.length; i++) {
        const c = clientes[i]
        const iso = String(c.getString('last_interaction_at') || '').trim()
        const item = {
          id: c.id,
          nome: c.getString('name') || '',
          telefone: c.getString('phone') || '',
          ultima: iso ? iso.slice(0, 10) : '',
          sosuis: c.getString('souis_code') || '',
        }
        if (!iso) {
          if (buckets.nunca.clientes.length < 400) buckets.nunca.clientes.push(item)
          continue
        }
        const d = new Date(iso)
        const dias = Math.floor((hoje.getTime() - d.getTime()) / 86400000)
        if (isNaN(dias)) {
          if (buckets.nunca.clientes.length < 400) buckets.nunca.clientes.push(item)
        } else if (dias <= cortes[0]) {
          if (buckets.ate_90.clientes.length < 400) buckets.ate_90.clientes.push(item)
        } else if (dias <= cortes[1]) {
          if (buckets['90_180'].clientes.length < 400) buckets['90_180'].clientes.push(item)
        } else if (dias <= cortes[2]) {
          if (buckets['180_365'].clientes.length < 400) buckets['180_365'].clientes.push(item)
        } else {
          if (buckets.mais_365.clientes.length < 400) buckets.mais_365.clientes.push(item)
        }
      }

      const resumo = []
      const chaves = Object.keys(buckets)
      for (let i = 0; i < chaves.length; i++) {
        const b = buckets[chaves[i]]
        resumo.push({
          faixa: chaves[i],
          rotulo: b.rotulo,
          quantidade: b.clientes.length,
          limite_atingido: b.clientes.length >= 400,
        })
      }

      return e.json(200, { ok: true, resumo: resumo, detalhe: buckets })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// --------------------------------------------- 4. Relatorio de OS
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
    try {
      const ops = $app.findRecordsByFilter('orders', 'id != ""', '-created', 1000, 0)
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        const data = String(op.getString('created') || '').slice(0, 10)
        if (data < de || data > ate) continue

        let nItens = 0
        let valor = 0
        try {
          const itens = $app.findRecordsByFilter('order_items', 'order = {:o}', 'created', 200, 0, {
            o: op.id,
          })
          nItens = itens.length
          for (let k = 0; k < itens.length; k++) {
            valor += Number(itens[k].get('quantity') || 0) * Number(itens[k].get('unit_price') || 0)
          }
        } catch (_) {}

        lista.push({
          os: op.getString('code') || op.id,
          data: data,
          cliente: op.getString('customer_name') || '',
          veiculo:
            (op.getString('vehicle') || '') +
            (op.getString('vehicle_plate') ? ' - ' + op.getString('vehicle_plate') : ''),
          km: op.getString('vehicle_km') || '',
          itens: nItens,
          valor: Number(valor.toFixed(2)),
          status: op.getString('status') || '',
          fiscal: op.getString('fiscal_document') || '',
          fiscal_status: op.getString('fiscal_status') || '',
        })
      }
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const total = lista.reduce(function (s, x) {
      return s + x.valor
    }, 0)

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
