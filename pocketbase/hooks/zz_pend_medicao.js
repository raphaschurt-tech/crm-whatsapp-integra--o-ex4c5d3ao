// TEMPORARIO — rota de leitura da medicao de pendencias (0271).
// Protegida por segredo PEND_MEDICAO_TOKEN. Removida assim que o resultado for lido.
routerAdd('GET', '/backend/v1/pend/medicao', (e) => {
  const tok = String(e.request.url.query().get('t') || '')
  let esperado = ''
  try {
    esperado = String($secrets.get('PEND_MEDICAO_TOKEN') || '')
  } catch (_) {
    esperado = ''
  }
  if (!esperado || tok !== esperado) return e.json(404, { ok: false })

  const brl = (n) => Math.round(Number(n || 0) * 100) / 100
  const dia = (d) => String(d || '').slice(0, 10)
  const listar = (col, filtro, sort, lim) => {
    try {
      return $app.findRecordsByFilter(
        col,
        filtro || 'id != ""',
        sort || '-created',
        lim || 20000,
        0,
      )
    } catch (_) {
      return []
    }
  }
  const cnt = (col, filtro) => {
    try {
      return $app.countRecords(col, filtro || '')
    } catch (_) {
      return -1
    }
  }

  const out = {}

  // settings
  let st = null
  try {
    const l = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    st = l && l.length ? l[0] : null
  } catch (_) {}
  const sf = (n) => (st ? String(st.getString(n) || '').trim() : '')
  const sn = (n) => (st ? Number(st.get(n) || 0) : 0)
  const sb = (n) => (st ? !!st.getBool(n) : false)
  out.settings = {
    company_cnpj: sf('company_cnpj'),
    company_name: sf('company_name'),
    company_ie: sf('company_ie'),
    company_crt: sf('company_crt'),
    company_city: sf('company_city'),
    company_state: sf('company_state'),
    company_zip: sf('company_zip'),
    company_street: sf('company_street'),
    inscricao_municipal: sf('inscricao_municipal'),
    cnae_principal: sf('cnae_principal'),
    municipio_codigo: sf('municipio_codigo'),
    regime_tributario: sf('regime_tributario'),
    fiscal_environment: sf('fiscal_environment'),
    fiscal_live_enabled: sb('fiscal_live_enabled'),
    fiscal_nfe_serie: sf('fiscal_nfe_serie'),
    fiscal_next_nfe: sn('fiscal_next_nfe'),
    fiscal_nfe_last_souis: sn('fiscal_nfe_last_souis'),
    fiscal_nfse_serie: sf('fiscal_nfse_serie'),
    fiscal_next_nfse: sn('fiscal_next_nfse'),
    fiscal_nfse_last_souis: sn('fiscal_nfse_last_souis'),
    fiscal_cfop_venda: sf('fiscal_cfop_venda'),
    fiscal_csosn: sf('fiscal_csosn'),
    fiscal_cfop_interno: sf('fiscal_cfop_interno'),
    fiscal_cfop_interestadual: sf('fiscal_cfop_interestadual'),
    fiscal_ctrib_nac: sf('fiscal_ctrib_nac'),
    fiscal_nbs: sf('fiscal_nbs'),
    fiscal_cclass_trib: sf('fiscal_cclass_trib'),
    fiscal_cind_op: sf('fiscal_cind_op'),
    fiscal_cst: sf('fiscal_cst'),
    romaneio_last: sn('romaneio_last'),
    romaneio_next: sn('romaneio_next'),
    stock_auto_entry_enabled: sb('stock_auto_entry_enabled'),
    almoxarifado_auto_ativo: sb('almoxarifado_auto_ativo'),
    dfe_enabled: sb('dfe_enabled'),
    dfe_auto_launch: sb('dfe_auto_launch'),
    dfe_token_active: sb('dfe_token_active'),
    nfe_email_auto_launch: sb('nfe_email_auto_launch'),
    souis_sync_paused: sb('souis_sync_paused'),
    souis_sync_paused_at: String(st ? st.get('souis_sync_paused_at') || '' : '').slice(0, 19),
    nibo_sync_paused: String(st ? st.get('nibo_sync_paused') || '' : ''),
    nibo_last_sync_at: String(st ? st.get('nibo_last_sync_at') || '' : ''),
    nibo_last_sync_status: String(st ? st.get('nibo_last_sync_status') || '' : ''),
    nibo_last_sync_message: String(st ? st.get('nibo_last_sync_message') || '' : '').slice(0, 200),
    mp_enabled: sb('mp_enabled'),
  }

  // tarefas
  const tarefas = listar('integration_tasks', 'id != ""', 'title', 500)
  out.tarefas = tarefas.map((t) => ({
    title: t.getString('title'),
    area: t.getString('area'),
    state: t.getString('state'),
    prio: t.getString('priority'),
    dono: t.getString('owner_name'),
    venc: dia(t.getString('due_date')),
    contato: t.getString('contact_name'),
    proximo: t.getString('next_step').slice(0, 200),
  }))

  // NF-e entrada
  const notas = listar('nfe_processed', 'id != ""', '-issue_date', 20000)
  const mCount = {}
  let mEnviada = 0
  let valorTotal = 0
  const faixas = { '0-10': 0, '11-30': 0, '31-60': 0, '61-89': 0, '90+': 0 }
  let foraValor = 0
  let foraQtd = 0
  const fora = []
  const hoje = new Date('2026-12-24T12:00:00Z')
  const stCount = {}
  let semXml = 0
  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    const s = n.getString('manifestacao_status') || '(vazio)'
    mCount[s] = (mCount[s] || 0) + 1
    if (s === 'enviada') mEnviada++
    const stt = n.getString('status') || '(vazio)'
    stCount[stt] = (stCount[stt] || 0) + 1
    const v = Number(n.get('total_amount') || 0)
    valorTotal += v
    if (!String(n.getString('xml_payload') || '').trim()) semXml++
    const autoriz = String(n.getString('issue_date') || '').slice(0, 10)
    let dias = null
    if (autoriz) {
      dias = Math.floor((hoje.getTime() - new Date(autoriz + 'T12:00:00Z').getTime()) / 86400000)
      if (dias < 0) dias = 0
      if (dias <= 10) faixas['0-10']++
      else if (dias <= 30) faixas['11-30']++
      else if (dias <= 60) faixas['31-60']++
      else if (dias <= 89) faixas['61-89']++
      else faixas['90+']++
    }
    if (dias !== null && dias > 90 && s !== 'enviada') {
      foraQtd++
      foraValor += v
      if (fora.length < 30)
        fora.push({
          num: n.getString('nfe_number'),
          forn: n.getString('supplier_name').slice(0, 30),
          autoriz: autoriz,
          dias: dias,
          v: brl(v),
        })
    }
  }
  fora.sort((a, b) => b.dias - a.dias)
  out.nfe_entrada = {
    total: notas.length,
    valor: brl(valorTotal),
    manifestacao: mCount,
    manifestadas: mEnviada,
    status: stCount,
    sem_xml: semXml,
    faixas_dias: faixas,
    fora_90: { qtd: foraQtd, valor: brl(foraValor), lista: fora.slice(0, 12) },
  }

  // produtos
  const prods = listar('products', 'id != ""', 'sku', 20000)
  let ativos = 0,
    semNcm = 0,
    ncmRuim = 0,
    cestVazioComSt = 0,
    hasSt = 0,
    cfopVazio = 0,
    cfop5405 = 0,
    cfop5405csosn102 = 0,
    taxVazio = 0,
    semCusto = 0,
    travados = 0,
    semCest = 0
  for (let i = 0; i < prods.length; i++) {
    const p = prods[i]
    if (!p.getBool('is_active')) continue
    ativos++
    const ncm = String(p.getString('ncm') || '').replace(/\D/g, '')
    if (!ncm) semNcm++
    else if (ncm.length !== 8) ncmRuim++
    if (p.getBool('has_st')) {
      hasSt++
      if (!String(p.getString('cest') || '').trim()) cestVazioComSt++
    }
    if (!String(p.getString('cest') || '').trim()) semCest++
    const cfop = String(p.getString('cfop_venda') || '').trim()
    if (!cfop) cfopVazio++
    if (cfop === '5405') {
      cfop5405++
      if (String(p.getString('tax_code') || '') === '102') cfop5405csosn102++
    }
    if (!String(p.getString('tax_code') || '').trim()) taxVazio++
    if (!Number(p.get('cost') || 0)) semCusto++
    if (p.getBool('sync_locked')) travados++
  }
  out.produtos = {
    total: prods.length,
    ativos: ativos,
    sem_ncm: semNcm,
    ncm_fora_de_8: ncmRuim,
    has_st: hasSt,
    has_st_sem_cest: cestVazioComSt,
    cest_vazio_total: semCest,
    cfop_vazio: cfopVazio,
    cfop_5405: cfop5405,
    cfop_5405_csosn_102: cfop5405csosn102,
    tax_code_vazio: taxVazio,
    sem_custo: semCusto,
    sync_locked: travados,
  }

  // clientes
  const cli = listar('customers', 'id != ""', 'created', 20000)
  let semDoc = 0,
    semCep = 0
  for (let i = 0; i < cli.length; i++) {
    const c = cli[i]
    if (!String(c.getString('cnpj') || c.getString('cpf') || '').replace(/\D/g, '')) semDoc++
    if (!String(c.getString('address_zip') || '').trim()) semCep++
  }
  out.clientes = { total: cli.length, sem_documento: semDoc, sem_cep: semCep }

  // OS
  const oss = listar('orders', 'id != ""', '-created', 800)
  const porStatus = {},
    porDoc = {}
  const pend = []
  for (let i = 0; i < oss.length; i++) {
    const o = oss[i]
    const fs = o.getString('fiscal_status') || '(vazio)'
    const fd = o.getString('fiscal_document') || '(vazio)'
    porStatus[fs] = (porStatus[fs] || 0) + 1
    porDoc[fd] = (porDoc[fd] || 0) + 1
    if (fs === 'nao_emitido' || fs === 'pendente_dados' || fs === 'rejeitado') {
      pend.push({
        code: o.getString('code'),
        cliente: o.getString('client_name').slice(0, 30),
        comercial: o.getString('commercial_status'),
        doc: fd,
        fiscal: fs,
        falta: String(o.getString('fiscal_missing') || '').slice(0, 260),
      })
    }
  }
  out.os = {
    total: oss.length,
    por_status: porStatus,
    por_documento: porDoc,
    pendentes_qtd: pend.length,
    pendentes: pend.slice(0, 15),
  }

  // entrada estoque
  let sessoes = []
  try {
    sessoes = listar('stock_entry_sessions', 'id != ""', '-created', 300)
  } catch (_) {}
  const sesSt = {}
  let comNota = 0
  const sesAmostra = []
  for (let i = 0; i < sessoes.length; i++) {
    const s = sessoes[i]
    const stt = String(s.getString('status') || '(vazio)')
    sesSt[stt] = (sesSt[stt] || 0) + 1
    if (String(s.getString('nfe') || '').trim()) comNota++
    if (sesAmostra.length < 6)
      sesAmostra.push({
        st: stt,
        nota: String(s.getString('nfe') || '').slice(0, 24),
        ref: String(s.getString('reference') || '').slice(0, 24),
      })
  }
  out.entrada_estoque = {
    total: sessoes.length,
    por_status: sesSt,
    com_nota: comNota,
    amostra: sesAmostra,
  }

  // filas
  let ponteiro = {}
  try {
    const p = listar('dfe_pointer_state', 'id != ""', '-created', 1)
    if (p.length)
      ponteiro = {
        worker_status: p[0].getString('worker_status'),
        last_poll_at: String(p[0].get('last_poll_at') || '').slice(0, 19),
        consecutive_failures: Number(p[0].get('consecutive_failures') || 0),
      }
  } catch (_) {}
  out.filas = {
    fiscal_queue: cnt('fiscal_queue'),
    dfe_command_queue: cnt('dfe_command_queue'),
    nfe_ingest_queue: cnt('nfe_ingest_queue'),
    nfe_price_queue: cnt('nfe_price_queue'),
    nfe_email_inbox: cnt('nfe_email_inbox'),
    nibo_links: cnt('nibo_links'),
    ponteiro: ponteiro,
  }

  // financeiro
  const hojeStr = '2026-12-24'
  const resumo = (col) => {
    const recs = listar(col, 'id != ""', 'due_date', 20000)
    let pendQ = 0,
      pendV = 0,
      atrQ = 0,
      atrV = 0,
      scQ = 0,
      scV = 0,
      nibo = 0
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const v = Number(r.get('amount') || 0)
      if (r.getString('status') === 'pendente') {
        pendQ++
        pendV += v
        const d = String(r.getString('due_date') || '').slice(0, 10)
        if (d && d < hojeStr) {
          atrQ++
          atrV += v
        }
      }
      if (!String(r.getString('category') || '').trim()) {
        scQ++
        scV += v
      }
      if (r.getString('origin') === 'nibo') nibo++
    }
    return {
      qtd: recs.length,
      pendente_qtd: pendQ,
      pendente_valor: brl(pendV),
      atrasado_qtd: atrQ,
      atrasado_valor: brl(atrV),
      sem_categoria_qtd: scQ,
      sem_categoria_valor: brl(scV),
      nibo: nibo,
    }
  }
  const linhas = listar('bank_statement_lines', 'id != ""', '-date', 20000)
  const lSt = {}
  let lValor = 0
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i]
    const s = l.getString('status') || '(vazio)'
    lSt[s] = (lSt[s] || 0) + 1
    lValor += Number(l.get('amount') || 0)
  }
  let contas = []
  try {
    contas = listar('bank_accounts', 'id != ""', 'nickname', 200).map((b) => ({
      nome: b.getString('nickname').slice(0, 30),
      banco: b.getString('bank_name').slice(0, 18),
      ag: b.getString('agency'),
      cc: b.getString('account_number'),
      ativa: b.getBool('is_active'),
      nibo: String(b.getString('nibo_account_id') || '') !== '',
      saldo_inicial: brl(b.get('initial_balance')),
    }))
  } catch (err) {
    contas = ['ERRO ' + String(err).slice(0, 120)]
  }
  out.financeiro = {
    pagar: resumo('accounts_payable'),
    receber: resumo('accounts_receivable'),
    extrato: { total: linhas.length, por_status: lSt, valor: brl(lValor) },
    contas: contas,
  }

  // sem categoria: os maiores, para saber o que falta de-para
  const semCat = (col, campoNome) => {
    const recs = listar(col, 'id != ""', '-due_date', 20000)
    const mapa = {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (String(r.getString('category') || '').trim()) continue
      const k = (r.getString(campoNome) || r.getString('description') || '').slice(0, 40)
      if (!mapa[k]) mapa[k] = { n: 0, v: 0 }
      mapa[k].n++
      mapa[k].v += Number(r.get('amount') || 0)
    }
    const arr = Object.keys(mapa).map((k) => ({ k: k, n: mapa[k].n, v: brl(mapa[k].v) }))
    arr.sort((a, b) => b.v - a.v)
    return arr.slice(0, 10)
  }
  out.sem_categoria_top = {
    pagar: semCat('accounts_payable', 'supplier_name'),
    receber: semCat('accounts_receivable', 'customer_name'),
  }

  // atrasados a pagar: maiores
  const apAtraso = listar(
    'accounts_payable',
    'status = "pendente" && due_date < "2026-12-24"',
    'due_date',
    500,
  )
  const listaAtraso = apAtraso.map((r) => ({
    fornecedor: (r.getString('supplier_name') || r.getString('description')).slice(0, 34),
    venc: dia(r.getString('due_date')),
    v: brl(r.get('amount')),
    nibo: r.getString('origin'),
  }))
  listaAtraso.sort((a, b) => b.v - a.v)
  out.atrasados_pagar = { qtd: listaAtraso.length, top: listaAtraso.slice(0, 8) }

  // filas por contagem real
  out.filas2 = {
    fiscal_queue: listar('fiscal_queue', 'id != ""', '-created', 500).length,
    dfe_command_queue: listar('dfe_command_queue', 'id != ""', '-created', 500).length,
    nfe_ingest_queue: listar('nfe_ingest_queue', 'id != ""', '-created', 500).length,
    nfe_price_queue: listar('nfe_price_queue', 'id != ""', '-created', 500).length,
    nfe_email_inbox: listar('nfe_email_inbox', 'id != ""', '-created', 500).length,
    nibo_links: listar('nibo_links', 'id != ""', '-created', 500).length,
  }

  // OS detalhada: o que falta em cada uma
  const osDet = []
  for (let i = 0; i < oss.length; i++) {
    const o = oss[i]
    let its = []
    try {
      its = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 300, 0, {
        oid: o.id,
      })
    } catch (_) {
      its = []
    }
    let prodSemNcm = 0
    let servicos = 0
    for (let j = 0; j < its.length; j++) {
      const it = its[j]
      if (String(it.getString('item_type') || 'produto') === 'servico') {
        servicos++
        continue
      }
      const pid = it.getString('product_id')
      if (!pid) continue
      let ncm = ''
      try {
        ncm = String($app.findRecordById('products', pid).getString('ncm') || '').trim()
      } catch (_) {
        ncm = ''
      }
      if (!ncm) prodSemNcm++
    }
    let temDoc = false
    const cid = o.getString('customer_id')
    if (cid) {
      try {
        const c = $app.findRecordById('customers', cid)
        temDoc = !!String(c.getString('cnpj') || c.getString('cpf') || '').replace(/\D/g, '')
      } catch (_) {}
    }
    osDet.push({
      code: o.getString('code'),
      cliente: o.getString('client_name').slice(0, 30),
      comercial: o.getString('commercial_status'),
      valor: brl(o.get('total')),
      itens: its.length,
      servicos: servicos,
      prod_sem_ncm: prodSemNcm,
      cliente_tem_doc: temDoc,
      doc_fiscal: o.getString('fiscal_document'),
      st_fiscal: o.getString('fiscal_status'),
    })
  }
  out.os_detalhe = osDet

  // servicos
  let serv = []
  try {
    serv = listar('services', 'id != ""', 'name', 500)
  } catch (_) {}
  let servSem = 0
  for (let i = 0; i < serv.length; i++)
    if (!String(serv[i].getString('ctrib_nac') || '').trim()) servSem++
  out.servicos = { total: serv.length, sem_ctrib_nac: servSem }

  // detalhe das filas: o que esta parado esperando alguem
  const estados = (col, campo) => {
    const recs = listar(col, 'id != ""', '-created', 1000)
    const m = {}
    for (let i = 0; i < recs.length; i++) {
      const k = String(recs[i].getString(campo) || '(vazio)')
      m[k] = (m[k] || 0) + 1
    }
    return { total: recs.length, por_estado: m }
  }
  out.filas_detalhe = {
    dfe_command_queue: estados('dfe_command_queue', 'status'),
    nfe_ingest_queue: estados('nfe_ingest_queue', 'status'),
    nfe_price_queue: estados('nfe_price_queue', 'status'),
    nfe_email_inbox: estados('nfe_email_inbox', 'status'),
    fiscal_queue: estados('fiscal_queue', 'status'),
  }

  // extrato: por conta, quantas linhas entraram
  const porConta = {}
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i]
    const aid = String(l.getString('bank_account') || '(sem conta)')
    if (!porConta[aid]) porConta[aid] = { n: 0, v: 0 }
    porConta[aid].n++
    porConta[aid].v += Number(l.get('amount') || 0)
  }
  const extratoPorConta = []
  const chaves = Object.keys(porConta)
  for (let i = 0; i < chaves.length; i++) {
    let nome = chaves[i]
    try {
      nome = $app.findRecordById('bank_accounts', chaves[i]).getString('nickname')
    } catch (_) {}
    extratoPorConta.push({
      conta: String(nome).slice(0, 30),
      linhas: porConta[chaves[i]].n,
      valor: brl(porConta[chaves[i]].v),
    })
  }
  out.extrato_por_conta = extratoPorConta

  // conciliacao: quantos titulos tem conta bancaria vinculada
  const vinc = (col) => {
    const recs = listar(col, 'id != ""', '-due_date', 20000)
    let com = 0
    for (let i = 0; i < recs.length; i++)
      if (String(recs[i].getString('bank_account_id') || '')) com++
    return { total: recs.length, com_conta: com }
  }
  out.vinculo_conta = { pagar: vinc('accounts_payable'), receber: vinc('accounts_receivable') }

  return e.json(200, out)
})
