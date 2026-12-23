// ---------------------------------------------------------------------------
// Relatorios da FASE 3 — Vendas, Estoque e Fiscal
//
// PEDIDO (23/12, Raphael): "pode executar fase 3".
//
// POR QUE AQUI E NAO NO FRONTEND:
// o custo do produto (products.cost) e campo HIDDEN desde a 0226 — a API nao
// devolve para ninguem. A propria 0226 diz: "quem precisar do custo usa as
// rotas de relatorio do proprio CRM, que rodam com superusuario". Entao o
// calculo de valor de estoque e margem mora aqui, e o front so recebe o numero
// agregado (nunca a lista de custos).
//
// TODAS as rotas exigem role = 'admin'.
//
// REGRA DO JSVM: cada callback roda em pool separado, sem enxergar funcao nem
// variavel de topo. Tudo inline, um alvo por rota.
//
// FONTES (conferidas no esquema):
//   orders: code, client_name, total, commercial_status, financial_status,
//           fiscal_status, created
//   order_items: order_id, sku, name, item_type, quantity_ordered, unit_price,
//                line_total, cost_total, cost_source
//   quotes: number, status, total, created
//   products: sku, name, stock_quantity, min_stock, cost (hidden), price,
//             abc_class
//   stock_movements: product_id, type, quantity, origin, created
//   nfe_processed: issue_date, status, total_amount, supplier_name, created
// ---------------------------------------------------------------------------

// ------------------------------------------------------------------ VENDAS
routerAdd(
  'GET',
  '/backend/v1/reports/vendas',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    let de = ''
    let ate = ''
    try {
      de = String(e.request.url.query().get('de') || '')
      ate = String(e.request.url.query().get('ate') || '')
    } catch (_) {}
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    try {
      const ops = $app.findRecordsByFilter('orders', 'id != ""', '-created', 5000, 0)

      let pedidos = 0
      let valorPedidos = 0
      let faturado = 0
      let pedidosFaturados = 0
      let cancelados = 0
      let valorCancelado = 0
      let receitaItens = 0
      let custoItens = 0
      let itensSemCusto = 0
      let itensTotal = 0
      let servicos = 0
      const porStatus = {}
      const porMes = {}
      const porProduto = {}

      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        const data = String(op.getString('created') || '').slice(0, 10)
        if (data < de || data > ate) continue

        const status = String(op.getString('commercial_status') || '')
        const total = Number(op.get('total') || 0)

        if (!porStatus[status]) porStatus[status] = { pedidos: 0, valor: 0 }
        porStatus[status].pedidos++
        porStatus[status].valor = Number((porStatus[status].valor + total).toFixed(2))

        if (status === 'cancelado') {
          cancelados++
          valorCancelado = Number((valorCancelado + total).toFixed(2))
          continue
        }

        pedidos++
        valorPedidos = Number((valorPedidos + total).toFixed(2))
        if (status === 'faturado' || status === 'entregue') {
          pedidosFaturados++
          faturado = Number((faturado + total).toFixed(2))
        }
        const mes = data.slice(0, 7)
        if (!porMes[mes]) porMes[mes] = { pedidos: 0, valor: 0 }
        porMes[mes].pedidos++
        porMes[mes].valor = Number((porMes[mes].valor + total).toFixed(2))

        let itens = []
        try {
          itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 300, 0, {
            o: op.id,
          })
        } catch (_) {
          itens = []
        }

        for (let k = 0; k < itens.length; k++) {
          const it = itens[k]
          if (it.getBool('is_courtesy')) continue
          const tipo = String(it.getString('item_type') || 'produto')
          let valor = Number(it.get('line_total') || 0)
          if (!valor) {
            valor = Number(it.get('quantity_ordered') || 0) * Number(it.get('unit_price') || 0)
          }
          if (tipo === 'servico') servicos++
          itensTotal++
          receitaItens = Number((receitaItens + valor).toFixed(2))

          const custo = Number(it.get('cost_total') || 0)
          if (custo > 0) {
            custoItens = Number((custoItens + custo).toFixed(2))
          } else {
            itensSemCusto++
          }

          const chave = String(it.getString('sku') || it.getString('name') || 'sem_sku')
          if (!porProduto[chave]) {
            porProduto[chave] = {
              sku: it.getString('sku') || '',
              nome: it.getString('name') || '',
              qtd: 0,
              receita: 0,
              custo: 0,
              semCusto: 0,
            }
          }
          const p = porProduto[chave]
          p.qtd = Number((p.qtd + Number(it.get('quantity_ordered') || 0)).toFixed(4))
          p.receita = Number((p.receita + valor).toFixed(2))
          if (custo > 0) p.custo = Number((p.custo + custo).toFixed(2))
          else p.semCusto++
        }
      }

      // orcamentos do periodo: quantos viraram venda
      const orc = {}
      try {
        const qs = $app.findRecordsByFilter('quotes', 'id != ""', '-created', 5000, 0)
        for (let i = 0; i < qs.length; i++) {
          const q = qs[i]
          const d = String(q.getString('created') || '').slice(0, 10)
          if (d < de || d > ate) continue
          const s = String(q.getString('status') || '')
          if (!orc[s]) orc[s] = { quantidade: 0, valor: 0 }
          orc[s].quantidade++
          orc[s].valor = Number((orc[s].valor + Number(q.get('total') || 0)).toFixed(2))
        }
      } catch (_) {}

      const topProdutos = Object.keys(porProduto)
        .map((k) => porProduto[k])
        .sort(function (a, b) {
          return b.receita - a.receita
        })
        .slice(0, 25)

      const porMesLista = Object.keys(porMes)
        .sort()
        .map((k) => ({ mes: k, pedidos: porMes[k].pedidos, valor: porMes[k].valor }))

      const margem =
        receitaItens > 0 ? Number(((receitaItens - custoItens) / receitaItens) * 100) : 0

      return e.json(200, {
        ok: true,
        periodo: { de: de, ate: ate },
        resumo: {
          pedidos: pedidos,
          valor_pedidos: valorPedidos,
          faturado: faturado,
          pedidos_faturados: pedidosFaturados,
          ticket_medio: pedidos > 0 ? Number((valorPedidos / pedidos).toFixed(2)) : 0,
          cancelados: cancelados,
          valor_cancelado: valorCancelado,
          receita_itens: receitaItens,
          custo_itens: custoItens,
          margem_percentual: margem,
          itens: itensTotal,
          itens_sem_custo: itensSemCusto,
          servicos: servicos,
        },
        por_status: porStatus,
        por_mes: porMesLista,
        top_produtos: topProdutos,
        orcamentos: orc,
        alerta:
          itensSemCusto > 0
            ? itensSemCusto +
              ' item(ns) sem custo gravado — o custo do item passou a ser guardado em 23/12/2026, entao venda anterior a essa data nao tem margem.'
            : '',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err).slice(0, 300) })
    }
  },
  $apis.requireAuth(),
)

// ----------------------------------------------------------------- ESTOQUE
routerAdd(
  'GET',
  '/backend/v1/reports/estoque',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    let de = ''
    let ate = ''
    try {
      de = String(e.request.url.query().get('de') || '')
      ate = String(e.request.url.query().get('ate') || '')
    } catch (_) {}
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    try {
      const ps = $app.findRecordsByFilter('products', 'id != ""', '', 20000, 0)

      let total = 0
      let zerados = 0
      let abaixoMin = 0
      let semCusto = 0
      let semPreco = 0
      let valorCusto = 0
      let valorVenda = 0
      let qtdTotal = 0
      const abc = { A: 0, B: 0, C: 0, sem: 0 }
      const porFamilia = {}

      for (let i = 0; i < ps.length; i++) {
        const p = ps[i]
        const q = Number(p.get('stock_quantity') || 0)
        const c = Number(p.get('cost') || 0)
        const v = Number(p.get('price') || 0)
        const m = Number(p.get('min_stock') || 0)

        total++
        qtdTotal = Number((qtdTotal + q).toFixed(4))
        if (q <= 0) zerados++
        if (m > 0 && q < m) abaixoMin++
        if (c <= 0) semCusto++
        if (v <= 0) semPreco++
        valorCusto = Number((valorCusto + q * c).toFixed(2))
        valorVenda = Number((valorVenda + q * v).toFixed(2))

        const a = String(p.getString('abc_class') || '')
        if (a === 'A' || a === 'B' || a === 'C') abc[a]++
        else abc.sem++

        const fam = String(p.getString('sou_family') || '(sem familia)')
        if (!porFamilia[fam]) porFamilia[fam] = { itens: 0, valor: 0 }
        porFamilia[fam].itens++
        porFamilia[fam].valor = Number((porFamilia[fam].valor + q * c).toFixed(2))
      }

      // itens com estoque e valor (para a lista de maior valor)
      const maiorValor = []
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i]
        const q = Number(p.get('stock_quantity') || 0)
        const c = Number(p.get('cost') || 0)
        if (q <= 0) continue
        maiorValor.push({
          sku: p.getString('sku') || '',
          nome: p.getString('name') || '',
          qtd: q,
          custo: c,
          valor: Number((q * c).toFixed(2)),
        })
      }
      maiorValor.sort(function (a, b) {
        return b.valor - a.valor
      })

      // abaixo do minimo (lista curta, so para a tela)
      const alertaMin = []
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i]
        const q = Number(p.get('stock_quantity') || 0)
        const m = Number(p.get('min_stock') || 0)
        if (m > 0 && q < m && alertaMin.length < 200) {
          alertaMin.push({
            sku: p.getString('sku') || '',
            nome: p.getString('name') || '',
            qtd: q,
            minimo: m,
            falta: Number((m - q).toFixed(2)),
          })
        }
      }

      // movimentos do periodo
      const mov = {}
      try {
        const ms = $app.findRecordsByFilter('stock_movements', 'id != ""', '-created', 5000, 0)
        for (let i = 0; i < ms.length; i++) {
          const mv = ms[i]
          const d = String(mv.getString('created') || '').slice(0, 10)
          if (d < de || d > ate) continue
          const t = String(mv.getString('type') || '')
          if (!mov[t]) mov[t] = { quantidade: 0, movimentos: 0 }
          mov[t].quantidade = Number(
            (mov[t].quantidade + Number(mv.get('quantity') || 0)).toFixed(4),
          )
          mov[t].movimentos++
        }
      } catch (_) {}

      const familias = Object.keys(porFamilia)
        .map((k) => ({ familia: k, itens: porFamilia[k].itens, valor: porFamilia[k].valor }))
        .sort(function (a, b) {
          return b.valor - a.valor
        })
        .slice(0, 20)

      return e.json(200, {
        ok: true,
        periodo: { de: de, ate: ate },
        resumo: {
          itens: total,
          quantidade: qtdTotal,
          valor_custo: valorCusto,
          valor_venda: valorVenda,
          zerados: zerados,
          abaixo_minimo: abaixoMin,
          sem_custo: semCusto,
          sem_preco: semPreco,
        },
        abc: abc,
        maior_valor: maiorValor.slice(0, 30),
        abaixo_minimo: alertaMin,
        familias: familias,
        movimentos: mov,
        alerta:
          semCusto > 0
            ? semCusto +
              ' produto(s) sem custo cadastrado — eles entram no estoque com valor zero, entao o valor a custo esta subestimado.'
            : '',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err).slice(0, 300) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ FISCAL
routerAdd(
  'GET',
  '/backend/v1/reports/fiscal',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    let de = ''
    let ate = ''
    try {
      de = String(e.request.url.query().get('de') || '')
      ate = String(e.request.url.query().get('ate') || '')
    } catch (_) {}
    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    if (!de) de = agoraBrt.toISOString().slice(0, 8) + '01'
    if (!ate) ate = agoraBrt.toISOString().slice(0, 10)

    try {
      const nfes = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 5000, 0)

      let total = 0
      let valorTotal = 0
      let pendentes = 0
      let valorPendente = 0
      let erros = 0
      let semFornecedor = 0
      let comDivergencia = 0
      const porStatus = {}
      const porMes = {}
      const porFornecedor = {}

      for (let i = 0; i < nfes.length; i++) {
        const n = nfes[i]
        const d = String(n.getString('issue_date') || n.getString('created') || '').slice(0, 10)
        if (d < de || d > ate) continue

        const st = String(n.getString('status') || '(vazio)')
        const v = Number(n.get('total_amount') || 0)
        total++
        valorTotal = Number((valorTotal + v).toFixed(2))

        if (!porStatus[st]) porStatus[st] = { notas: 0, valor: 0 }
        porStatus[st].notas++
        porStatus[st].valor = Number((porStatus[st].valor + v).toFixed(2))

        if (st === 'pendente_reconciliacao') {
          pendentes++
          valorPendente = Number((valorPendente + v).toFixed(2))
        }
        if (st === 'erro') erros++

        const forn = String(n.getString('supplier_name') || '').trim()
        if (!forn) semFornecedor++

        const pend = Number(n.get('pending_items_count') || 0)
        if (pend > 0) comDivergencia++

        const mes = d.slice(0, 7)
        if (!porMes[mes]) porMes[mes] = { notas: 0, valor: 0 }
        porMes[mes].notas++
        porMes[mes].valor = Number((porMes[mes].valor + v).toFixed(2))

        const chaveF = forn || '(sem fornecedor)'
        if (!porFornecedor[chaveF]) porFornecedor[chaveF] = { notas: 0, valor: 0 }
        porFornecedor[chaveF].notas++
        porFornecedor[chaveF].valor = Number((porFornecedor[chaveF].valor + v).toFixed(2))
      }

      const fornecedores = Object.keys(porFornecedor)
        .map((k) => ({
          fornecedor: k,
          notas: porFornecedor[k].notas,
          valor: porFornecedor[k].valor,
        }))
        .sort(function (a, b) {
          return b.valor - a.valor
        })
        .slice(0, 20)

      const porMesLista = Object.keys(porMes)
        .sort()
        .map((k) => ({ mes: k, notas: porMes[k].notas, valor: porMes[k].valor }))

      return e.json(200, {
        ok: true,
        periodo: { de: de, ate: ate },
        resumo: {
          notas: total,
          valor: valorTotal,
          pendentes_reconciliacao: pendentes,
          valor_pendente: valorPendente,
          erros: erros,
          sem_fornecedor: semFornecedor,
          com_divergencia_item: comDivergencia,
        },
        por_status: porStatus,
        por_mes: porMesLista,
        fornecedores: fornecedores,
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err).slice(0, 300) })
    }
  },
  $apis.requireAuth(),
)
