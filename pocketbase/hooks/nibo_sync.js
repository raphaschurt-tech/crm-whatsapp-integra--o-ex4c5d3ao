// POST /backend/v1/nibo/sync
//
// Traz do Nibo para o CRM: contas a pagar e a receber agendadas, com a baixa
// (data do pagamento), e o de-para de categorias e fornecedores por nome.
//
// PEDIDO (23/12/2026): "conectar com api do nibo e termos todos os dados
// atualizados" + "quero tambem mandar do CRM para o Nibo".
//
// Nibo: https://api.nibo.com.br/empresas/v1 , header "ApiToken" (NAO e
// Authorization). OData com $filter/$orderby/$top/$skip. Toda consulta devolve
// no maximo 500 itens e a paginacao exige $orderby.
//
// REGRA DO JSVM: tudo inline dentro do callback, sem funcao nem variavel de topo.
routerAdd(
  'POST',
  '/backend/v1/nibo/sync',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {}

    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    if (!st) return e.json(400, { ok: false, error: 'Settings nao encontrado.' })
    if (st.get('nibo_sync_paused') === true) {
      return e.json(200, { ok: true, pausado: true, mensagem: 'Sync do Nibo pausado.' })
    }
    // A chave do Nibo vem do segredo de ambiente (NIBO_API_TOKEN), nao do banco
    // e nem da tela: a orientacao da onzset (23/12) e que ela nao fique em
    // codigo, print nem acessivel a IA. O CRM le sozinho.
    const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
    if (!token) {
      return e.json(400, {
        ok: false,
        error: 'Chave do Nibo ausente: configure o segredo NIBO_API_TOKEN no ambiente do CRM.',
      })
    }

    // quantos meses para tras (mes corrente + anteriores)
    let meses = Number(body.meses || 2)
    if (!(meses >= 1 && meses <= 12)) meses = 2

    const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
    const mesesLista = []
    for (let i = 0; i < meses; i++) {
      const d = new Date(agoraBrt.getUTCFullYear(), agoraBrt.getUTCMonth() - i, 1)
      mesesLista.push({
        ano: d.getUTCFullYear(),
        mes: d.getUTCMonth() + 1,
        competencia:
          String(d.getUTCFullYear()) + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'),
      })
    }

    const base = 'https://api.nibo.com.br/empresas/v1'
    const headers = { ApiToken: token, 'Content-Type': 'application/json' }

    function chamar(rota, filtro, orderby) {
      let out = []
      let skip = 0
      for (let p = 0; p < 20; p++) {
        let url =
          base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent(orderby)
        if (filtro) url += '&$filter=' + encodeURIComponent(filtro)
        let res = null
        try {
          res = $http.send({ url: url, method: 'GET', headers: headers, timeout: 45 })
        } catch (err) {
          return { erro: String(err).slice(0, 200), itens: out }
        }
        if (res.statusCode !== 200) {
          return { erro: 'HTTP ' + res.statusCode + ' em ' + rota, itens: out }
        }
        const j = res.json || {}
        const itens = j.items || []
        for (let i = 0; i < itens.length; i++) out.push(itens[i])
        if (itens.length < 500) break
        skip += 500
      }
      return { erro: '', itens: out }
    }

    // ---- mapa de categorias do CRM (por nome normalizado) e de-para existente
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    const catPorNome = {}
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < cats.length; i++) {
        catPorNome[norm(cats[i].getString('name'))] = cats[i].id
      }
    } catch (_) {}

    const linkCat = {} // nibo_id -> crm_id
    const linkForn = {} // nibo_id -> crm_id
    try {
      const links = $app.findRecordsByFilter('nibo_links', 'id != ""', '', 2000, 0)
      for (let i = 0; i < links.length; i++) {
        const l = links[i]
        const tipo = l.getString('tipo')
        if (tipo === 'categoria') linkCat[l.getString('nibo_id')] = l.getString('crm_id')
        if (tipo === 'fornecedor') linkForn[l.getString('nibo_id')] = l.getString('crm_id')
      }
    } catch (_) {}

    // ---- categorias e fornecedores do Nibo (para o de-para por nome)
    const catsNibo = {}
    try {
      const r = chamar('/categories', '', 'name')
      for (let i = 0; i < r.itens.length; i++) {
        const c = r.itens[i]
        catsNibo[String(c.id || c.categoryId || '')] = String(c.name || c.categoryName || '')
      }
    } catch (_) {}

    const fornNibo = {}
    try {
      const r = chamar('/suppliers', '', 'name')
      for (let i = 0; i < r.itens.length; i++) {
        const f = r.itens[i]
        fornNibo[String(f.id || '')] = String(f.name || '')
      }
    } catch (_) {}

    // ---- nomes do Nibo que querem dizer o mesmo que uma categoria do CRM
    // (o resto do de-para e por nome exato; so entra aqui o que e' equivalente)
    const apelidos = {
      'receita com vendas': 'Venda de Peças',
      fornecedores: 'Fornecedores de Peças (NF-e)',
      icms: 'ICMS (DARE)',
      inss: 'INSS Patronal',
      'juros pagos': 'Juros pagos',
      'consumo de agua': 'Água e Saneamento',
      'consumo de energia': 'Energia Elétrica',
      consultoria: 'Consultoria Empresarial',
      'servicos terceirizados': 'Serviços de Terceiros e Manutenção',
      'simples nacional': 'Simples Nacional (DAS)',
      telefone: 'Internet e Telefonia',
      'telefonia e internet': 'Internet e Telefonia',
      'seguro de vida itau': 'Seguros',
      'compra de equipamento': 'Investimentos',
    }
    function catDoNibo(nomeNibo) {
      const chave = norm(nomeNibo)
      if (catPorNome[chave]) return catPorNome[chave]
      const alvo = apelidos[chave]
      if (alvo) return catPorNome[norm(alvo)] || ''
      return ''
    }

    // ---- de-para automatico de categoria (nome igual)
    let categoriasLinkadas = 0
    try {
      const ids = Object.keys(catsNibo)
      for (let i = 0; i < ids.length; i++) {
        const nid = ids[i]
        if (linkCat[nid]) continue
        const cid = catDoNibo(catsNibo[nid])
        if (!cid) continue
        const rec = new Record($app.findCollectionByNameOrId('nibo_links'))
        rec.set('tipo', 'categoria')
        rec.set('crm_id', cid)
        rec.set('nibo_id', nid)
        rec.set(
          'nome_crm',
          String($app.findRecordById('financial_categories', cid).getString('name') || ''),
        )
        rec.set('nome_nibo', catsNibo[nid])
        try {
          $app.save(rec)
          linkCat[nid] = cid
          categoriasLinkadas++
        } catch (_) {}
      }
    } catch (_) {}

    // ---- contas do Nibo (para vincular bank_accounts por nome)
    const contasNibo = {}
    try {
      const r = chamar('/accounts', '', 'name')
      for (let i = 0; i < r.itens.length; i++) {
        const a = r.itens[i]
        contasNibo[String(a.id || '')] = String(a.name || '')
      }
    } catch (_) {}

    // ---- contatos do CRM por nome (para o de-para de fornecedor e cliente)
    const fornecedorPorNome = {}
    const clientePorNome = {}
    try {
      const cls = $app.findRecordsByFilter('customers', 'deleted != true', 'name', 20000, 0)
      for (let i = 0; i < cls.length; i++) {
        const c = cls[i]
        const chave = norm(c.getString('name'))
        if (!chave) continue
        fornecedorPorNome[chave] = c.id
        clientePorNome[chave] = c.id
      }
    } catch (_) {}

    let contatosLinkados = 0
    try {
      const idsF = Object.keys(fornNibo)
      for (let i = 0; i < idsF.length; i++) {
        const nid = idsF[i]
        if (linkForn[nid]) continue
        const cid = fornecedorPorNome[norm(fornNibo[nid])]
        if (!cid) continue
        const rec = new Record($app.findCollectionByNameOrId('nibo_links'))
        rec.set('tipo', 'fornecedor')
        rec.set('crm_id', cid)
        rec.set('nibo_id', nid)
        rec.set('nome_nibo', fornNibo[nid])
        try {
          $app.save(rec)
          linkForn[nid] = cid
          contatosLinkados++
        } catch (_) {}
      }
    } catch (_) {}

    // ---- o pull por mes
    const resumo = {
      meses: mesesLista.map((m) => m.competencia),
      pagar: { lidos: 0, criados: 0, atualizados: 0, sem_categoria: 0, sem_fornecedor: 0 },
      receber: { lidos: 0, criados: 0, atualizados: 0, sem_categoria: 0, sem_fornecedor: 0 },
      categorias_linkadas: categoriasLinkadas,
      contatos_linkados: contatosLinkados,
      vinculos_restaurados: 0,
      erros: [],
    }

    // De-para de conta bancária: nibo_account_id (bank_accounts) -> id no CRM.
    // Serve para PREENCHER o vínculo (na criação, ou em registro sem vínculo
    // quando o Nibo manda a conta). O sync NUNCA apaga nem troca um
    // bank_account_id preenchido (guard 30/12/2026 — o reimport das 09:00
    // limpou todos os vínculos e o cartão Saldo foi a R$ 0).
    const contaPorNibo = {}
    try {
      const bas = $app.findRecordsByFilter('bank_accounts', 'id != ""', '', 200, 0)
      for (let i = 0; i < bas.length; i++) {
        const nid = String(bas[i].getString('nibo_account_id') || '').trim()
        if (nid) contaPorNibo[nid] = bas[i].id
      }
    } catch (_) {}

    function upsertSchedule(col, item, baixas) {
      const sid = String(item.scheduleId || '')
      if (!sid) return
      const valor = Number(item.value || 0)
      const pago = item.isPaid === true
      const catNibo = item.category && item.category.id ? String(item.category.id) : ''
      const fornNibo = item.stakeholder && item.stakeholder.id ? String(item.stakeholder.id) : ''
      const crmCat = catNibo
        ? linkCat[catNibo] || catDoNibo(item.category && item.category.name) || ''
        : ''
      const nomeForn =
        item.stakeholder && item.stakeholder.name ? String(item.stakeholder.name) : ''

      // TRANSFERENCIA ENTRE CONTAS (decisao do Raphael, 24/12/2026): dinheiro que
      // sai de uma conta da empresa e entra em outra. Tem que ficar registrado no
      // caixa, mas NAO e' receita nem despesa: a categoria existe sem grupo de DRE
      // exatamente para nao distorcer o resultado.
      const ehTransf =
        norm(nomeForn).indexOf('rpa') >= 0 &&
        (norm(item.description).indexOf('pix-pix_deb') >= 0 ||
          norm(item.description).indexOf('transferencia') >= 0)
      const catTransf =
        catPorNome[norm('Transferência entre contas')] ||
        catPorNome[norm('transferencia entre contas')] ||
        ''
      let crmCatFinal = crmCat
      if (
        catTransf &&
        (norm(item.description).indexOf('transferencia entre contas') >= 0 || ehTransf)
      ) {
        crmCatFinal = catTransf
      }
      let existente = null
      try {
        const achou = $app.findRecordsByFilter(col, 'nibo_schedule_id = {:s}', '', 1, 0, { s: sid })
        if (achou.length > 0) existente = achou[0]
      } catch (_) {}

      const rec = existente || new Record($app.findCollectionByNameOrId(col))
      const novo = !existente
      rec.set(
        'description',
        String(
          item.description || (item.category && item.category.name) || 'Lancamento do Nibo',
        ).slice(0, 200),
      )
      rec.set('amount', valor)
      rec.set('due_date', String(item.dueDate || '').slice(0, 10) + ' 12:00:00.000Z')
      rec.set('status', pago ? 'pago' : 'pendente')
      rec.set('supplier_name', nomeForn.slice(0, 200))
      if (col === 'accounts_payable') {
        const crmForn = fornNibo ? linkForn[fornNibo] || '' : ''
        if (crmForn) rec.set('supplier', crmForn)
      } else {
        const crmCli = fornNibo ? linkForn[fornNibo] || '' : ''
        if (crmCli) rec.set('customer', crmCli)
      }
      if (crmCatFinal) rec.set('category', crmCatFinal)
      // GUARD DO VÍNCULO (30/12/2026): o vínculo com conta bancária só se
      // escreve na CRIAÇÃO, ou para PREENCHER um registro sem vínculo quando o
      // Nibo de fato manda a conta (accountId). NUNCA apaga nem troca vínculo
      // preenchido no reimport.
      const accNibo = String(
        item.accountId ||
          (item.account && item.account.id) ||
          (baixas[sid] && baixas[sid].accountId) ||
          '',
      )
      const contaCrm = accNibo ? contaPorNibo[accNibo] || '' : ''
      if (existente) {
        if (!String(existente.getString('bank_account_id') || '').trim() && contaCrm) {
          rec.set('bank_account_id', contaCrm)
          resumo.vinculos_restaurados++
        }
        // com vínculo: não toca — o valor herdado do registro existente fica.
      } else if (contaCrm) {
        rec.set('bank_account_id', contaCrm)
      }
      rec.set('origin', 'nibo')
      rec.set('nibo_schedule_id', sid)
      rec.set('nibo_sync_status', 'importado')
      rec.set('nibo_synced_at', new Date().toISOString().replace('T', ' ').slice(0, 19) + '.000Z')
      if (pago) {
        const b = baixas[sid]
        if (b && b.date) {
          rec.set('paid_at', String(b.date).slice(0, 10) + ' 12:00:00.000Z')
        }
      }
      try {
        $app.save(rec)
        if (novo) resumo[col === 'accounts_payable' ? 'pagar' : 'receber'].criados++
        else resumo[col === 'accounts_payable' ? 'pagar' : 'receber'].atualizados++
      } catch (err) {
        resumo.erros.push(String(err).slice(0, 120))
        return
      }
      const alvo = resumo[col === 'accounts_payable' ? 'pagar' : 'receber']
      if (!crmCatFinal) alvo.sem_categoria++
      if (!nomeForn) alvo.sem_fornecedor++
      void fornNibo
    }

    for (let mi = 0; mi < mesesLista.length; mi++) {
      const m = mesesLista[mi]
      const filtro = 'year(dueDate) eq ' + m.ano + ' AND month(dueDate) eq ' + m.mes

      // debitos (contas a pagar agendadas)
      let rDeb = { erro: '', itens: [] }
      try {
        rDeb = chamar('/schedules/debit', filtro, 'dueDate')
      } catch (err) {
        rDeb = { erro: String(err).slice(0, 150), itens: [] }
      }
      if (rDeb.erro) resumo.erros.push(rDeb.erro)

      // baixas (data do pagamento)
      const baixasDeb = {}
      try {
        const b = chamar(
          '/payments',
          'year(date) eq ' + m.ano + ' AND month(date) eq ' + m.mes,
          'date',
        )
        for (let i = 0; i < b.itens.length; i++) {
          const p = b.itens[i]
          const s = String(p.scheduleId || '')
          if (s && !baixasDeb[s])
            baixasDeb[s] = { date: p.date, value: p.value, accountId: String(p.accountId || '') }
        }
      } catch (_) {}

      for (let i = 0; i < rDeb.itens.length; i++) {
        resumo.pagar.lidos++
        upsertSchedule('accounts_payable', rDeb.itens[i], baixasDeb)
      }

      // creditos (contas a receber agendadas)
      let rCre = { erro: '', itens: [] }
      try {
        rCre = chamar('/schedules/credit', filtro, 'dueDate')
      } catch (err) {
        rCre = { erro: String(err).slice(0, 150), itens: [] }
      }
      if (rCre.erro) resumo.erros.push(rCre.erro)

      const baixasCre = {}
      try {
        const b = chamar(
          '/receipts',
          'year(date) eq ' + m.ano + ' AND month(date) eq ' + m.mes,
          'date',
        )
        for (let i = 0; i < b.itens.length; i++) {
          const p = b.itens[i]
          const s = String(p.scheduleId || '')
          if (s && !baixasCre[s])
            baixasCre[s] = { date: p.date, value: p.value, accountId: String(p.accountId || '') }
        }
      } catch (_) {}

      for (let i = 0; i < rCre.itens.length; i++) {
        resumo.receber.lidos++
        upsertSchedule('accounts_receivable', rCre.itens[i], baixasCre)
      }
    }

    // marca o estado do sync nas configuracoes
    try {
      st.set('nibo_last_sync_at', new Date().toISOString().replace('T', ' ').slice(0, 19) + '.000Z')
      st.set('nibo_last_sync_status', resumo.erros.length > 0 ? 'parcial' : 'ok')
      st.set(
        'nibo_last_sync_message',
        'pagar ' +
          resumo.pagar.criados +
          ' new/' +
          resumo.pagar.atualizados +
          ' upd, receber ' +
          resumo.receber.criados +
          ' new/' +
          resumo.receber.atualizados +
          ' upd' +
          (resumo.erros.length ? ' | erros: ' + resumo.erros.slice(0, 3).join(' ; ') : ''),
      )
      $app.save(st)
    } catch (_) {}

    return e.json(200, { ok: resumo.erros.length === 0, resumo: resumo })
  },
  $apis.requireAuth(),
)
