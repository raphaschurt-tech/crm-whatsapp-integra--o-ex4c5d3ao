// 0271 — MEDICAO (somente leitura) das pendencias do dono.
//
// Nao altera nada: le o banco e escreve o resultado no log do backend.
// Serve para montar a lista de pendencias do Raphael (pedido de 24/12/2026,
// via Harmonia) com numero medido e nao com lembranca.
migrate(
  (app) => {
    const log = (tag, obj) => {
      const txt = JSON.stringify(obj)
      app.logger().info('[' + tag + '] ' + txt)
    }
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    const dia = (d) => String(d || '').slice(0, 10)
    const brl = (n) => Math.round(Number(n || 0) * 100) / 100

    const listar = (col, filtro, sort, lim) => {
      try {
        return app.findRecordsByFilter(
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

    // ---------- 1) settings: o que falta de dado da empresa / fiscal ----------
    let st = null
    try {
      const l = app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      st = l && l.length ? l[0] : null
    } catch (_) {}
    const sf = (n) => (st ? String(st.getString(n) || '').trim() : '')
    const sn = (n) => (st ? Number(st.get(n) || 0) : 0)
    const sb = (n) => (st ? !!st.getBool(n) : false)
    log('PEND-SETTINGS', {
      company_cnpj: sf('company_cnpj'),
      company_name: sf('company_name'),
      company_ie: sf('company_ie'),
      company_crt: sf('company_crt'),
      endereco_ok: !!(
        sf('company_street') &&
        sf('company_number') &&
        sf('company_city') &&
        sf('company_state') &&
        sf('company_zip')
      ),
      company_city: sf('company_city'),
      company_state: sf('company_state'),
      company_zip: sf('company_zip'),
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
      nibo_last_sync_message: String(st ? st.get('nibo_last_sync_message') || '' : '').slice(
        0,
        160,
      ),
      mp_enabled: sb('mp_enabled'),
      pluggy_last_sync_status: String(st ? st.get('pluggy_last_sync_status') || '' : ''),
    })

    // ---------- 2) fila de pendencias que o CRM ja conhece ----------
    const tarefas = listar('integration_tasks', 'id != ""', 'priority,title', 500)
    log('PEND-TAREFAS', {
      total: tarefas.length,
      itens: tarefas.map((t) => ({
        title: t.getString('title'),
        area: t.getString('area'),
        state: t.getString('state'),
        prio: t.getString('priority'),
        dono: t.getString('owner_name'),
        venc: dia(t.getString('due_date')),
        contato: t.getString('contact_name'),
        proximo: t.getString('next_step').slice(0, 180),
      })),
    })

    // ---------- 3) NF-e de entrada: manifestacao e prazo ----------
    const notas = listar('nfe_processed', 'id != ""', '-issue_date', 20000)
    const mCount = {}
    let mSem = 0
    let valorTotal = 0
    const faixas = { '0-10': 0, '11-30': 0, '31-60': 0, '61-89': 0, '90+': 0 }
    let foraValor = 0
    let foraQtd = 0
    const foraLista = []
    const hoje = new Date('2026-12-24T12:00:00Z')
    const stCount = {}
    let semXml = 0
    for (let i = 0; i < notas.length; i++) {
      const n = notas[i]
      const s = n.getString('manifestacao_status') || '(vazio)'
      mCount[s] = (mCount[s] || 0) + 1
      if (s === 'enviada') mSem++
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
        if (foraLista.length < 40)
          foraLista.push({
            num: n.getString('nfe_number'),
            forn: n.getString('supplier_name').slice(0, 28),
            autoriz: autoriz,
            dias: dias,
            v: brl(v),
          })
      }
    }
    log('PEND-NFES', {
      total: notas.length,
      valor: brl(valorTotal),
      manifestacao: mCount,
      manifestadas: mSem,
      status: stCount,
      sem_xml: semXml,
      faixas_dias: faixas,
      fora_90: { qtd: foraQtd, valor: brl(foraValor), lista: foraLista.slice(0, 16) },
    })

    // ---------- 4) produtos: o que trava NF-e ----------
    const prods = listar('products', 'id != ""', 'sku', 20000)
    let ativos = 0
    let semNcm = 0
    let ncmRuim = 0
    let cestVazioComSt = 0
    let hasSt = 0
    let cfopVazio = 0
    let cfop5405 = 0
    let cfop5405csosn102 = 0
    let taxVazio = 0
    let semCusto = 0
    let travados = 0
    for (let i = 0; i < prods.length; i++) {
      const p = prods[i]
      if (!p.getBool('is_active')) continue
      ativos++
      const ncm = String(p.getString('ncm') || '').replace(/\D/g, '')
      if (!ncm) semNcm++
      else if (ncm.length !== 8) ncmRuim++
      const st = p.getBool('has_st')
      if (st) {
        hasSt++
        if (!String(p.getString('cest') || '').trim()) cestVazioComSt++
      }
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
    log('PEND-PRODUTOS', {
      total: prods.length,
      ativos: ativos,
      sem_ncm: semNcm,
      ncm_fora_de_8: ncmRuim,
      has_st: hasSt,
      has_st_sem_cest: cestVazioComSt,
      cfop_vazio: cfopVazio,
      cfop_5405: cfop5405,
      cfop_5405_csosn_102: cfop5405csosn102,
      tax_code_vazio: taxVazio,
      sem_custo: semCusto,
      sync_locked: travados,
    })

    // ---------- 5) clientes ----------
    const cli = listar('customers', 'id != ""', 'created', 20000)
    let semDoc = 0
    let semCep = 0
    let ativosCli = 0
    for (let i = 0; i < cli.length; i++) {
      const c = cli[i]
      const doc = String(c.getString('cnpj') || c.getString('cpf') || '').replace(/\D/g, '')
      if (!doc) semDoc++
      if (!String(c.getString('address_zip') || '').trim()) semCep++
      ativosCli++
    }
    log('PEND-CLIENTES', { total: cli.length, sem_documento: semDoc, sem_cep: semCep })

    // ---------- 6) OS: prontidao fiscal ----------
    const oss = listar('orders', 'id != ""', '-created', 500)
    const porStatus = {}
    const porDoc = {}
    const pendentes = []
    for (let i = 0; i < oss.length; i++) {
      const o = oss[i]
      const fs = o.getString('fiscal_status') || '(vazio)'
      const fd = o.getString('fiscal_document') || '(vazio)'
      porStatus[fs] = (porStatus[fs] || 0) + 1
      porDoc[fd] = (porDoc[fd] || 0) + 1
      const cs = o.getString('commercial_status')
      if (fs === 'nao_emitido' || fs === 'pendente_dados' || fs === 'rejeitado') {
        let falta = ''
        try {
          falta = String(o.getString('fiscal_missing') || '').slice(0, 200)
        } catch (_) {}
        pendentes.push({
          code: o.getString('code'),
          cliente: o.getString('client_name').slice(0, 26),
          comercial: cs,
          documento: fd,
          fiscal: fs,
          falta: falta,
        })
      }
    }
    log('PEND-OS', {
      total: oss.length,
      por_status: porStatus,
      por_documento: porDoc,
      pendentes: pendentes.slice(0, 20),
      pendentes_qtd: pendentes.length,
    })

    // ---------- 7) entrada de estoque por OS x nota ----------
    let sessoes = []
    try {
      sessoes = listar('stock_entry_sessions', 'id != ""', '-created', 300)
    } catch (_) {}
    const sesPorStatus = {}
    let comNota = 0
    const amostra = []
    for (let i = 0; i < sessoes.length; i++) {
      const s = sessoes[i]
      const stt = String(s.getString('status') || '(vazio)')
      sesPorStatus[stt] = (sesPorStatus[stt] || 0) + 1
      if (String(s.getString('nfe') || '').trim()) comNota++
      if (amostra.length < 8)
        amostra.push({
          st: stt,
          os: String(s.getString('os_code') || s.getString('reference') || '').slice(0, 24),
          nota: String(s.getString('nfe') || '').slice(0, 20),
          conf: String(s.getString('conferencia') || '').slice(0, 40),
        })
    }
    log('PEND-ENTRADA', {
      total: sessoes.length,
      por_status: sesPorStatus,
      com_nota: comNota,
      amostra: amostra,
    })

    // ---------- 8) filas: fiscal, dfe, ingestao, pendencias ----------
    const cnt = (col, filtro) => {
      try {
        return app.countRecords(col, filtro || '')
      } catch (_) {
        try {
          return listar(col, filtro || 'id != ""', '-created', 20000).length
        } catch (_) {
          return -1
        }
      }
    }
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
    log('PEND-FILAS', {
      fiscal_queue: cnt('fiscal_queue'),
      fiscal_queue_pendente: cnt('fiscal_queue', 'status = "pendente"'),
      dfe_command_queue: cnt('dfe_command_queue'),
      dfe_command_pendente: cnt('dfe_command_queue', 'status = "pendente"'),
      nfe_ingest_queue: cnt('nfe_ingest_queue'),
      nfe_price_queue: cnt('nfe_price_queue'),
      nfe_email_inbox: cnt('nfe_email_inbox'),
      nibo_links: cnt('nibo_links'),
      ponteiro: ponteiro,
    })

    // ---------- 9) financeiro: atraso, sem categoria, conciliacao ----------
    const hojeStr = '2026-12-24'
    const resumo = (col, extra) => {
      const recs = listar(col, 'id != ""', 'due_date', 20000)
      let pend = 0
      let pendV = 0
      let atraso = 0
      let atrasoV = 0
      let semCat = 0
      let semCatV = 0
      let nibo = 0
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const v = Number(r.get('amount') || 0)
        const s = r.getString('status')
        if (s === 'pendente') {
          pend++
          pendV += v
          const d = String(r.getString('due_date') || '').slice(0, 10)
          if (d && d < hojeStr) {
            atraso++
            atrasoV += v
          }
        }
        if (!String(r.getString('category') || '').trim()) {
          semCat++
          semCatV += v
        }
        if (r.getString('origin') === 'nibo') nibo++
      }
      return {
        qtd: recs.length,
        pendente: pend,
        pendente_v: brl(pendV),
        atrasado: atraso,
        atrasado_v: brl(atrasoV),
        sem_categoria: semCat,
        sem_categoria_v: brl(semCatV),
        nibo: nibo,
      }
    }
    const linhas = listar('bank_statement_lines', 'id != ""', '-date', 20000)
    const linhaSt = {}
    let linhaV = 0
    let linhaPend = 0
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i]
      const s = l.getString('status') || '(vazio)'
      linhaSt[s] = (linhaSt[s] || 0) + 1
      linhaV += Number(l.get('amount') || 0)
      if (s === 'pendente') linhaPend++
    }
    let contas = []
    try {
      const ba = listar('bank_accounts', 'id != ""', 'name', 200)
      contas = ba.map((b) => ({
        nome: b.getString('name').slice(0, 26),
        banco: b.getString('bank_name') || b.getString('bank'),
        nibo: String(b.getString('nibo_account_id') || '').slice(0, 8),
      }))
    } catch (_) {}
    log('PEND-FINANCEIRO', {
      pagar: resumo('accounts_payable'),
      receber: resumo('accounts_receivable'),
      extrato: {
        total: linhas.length,
        por_status: linhaSt,
        valor: brl(linhaV),
        pendente: linhaPend,
      },
      contas: contas,
    })

    // ---------- 10) servicos (NFS-e) ----------
    let serv = []
    try {
      serv = listar('services', 'id != ""', 'name', 500)
    } catch (_) {}
    let servSemCtrib = 0
    for (let i = 0; i < serv.length; i++) {
      if (!String(serv[i].getString('ctrib_nac') || '').trim()) servSemCtrib++
    }
    log('PEND-SERVICOS', { total: serv.length, sem_ctrib_nac: servSemCtrib })

    console.log('[PEND-MEDICAO] concluida')
  },
  (app) => {
    console.log('[PEND-MEDICAO] rollback nao faz nada (medicao)')
  },
)
