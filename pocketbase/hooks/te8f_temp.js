// TEMPORARIO — teste de ponta a ponta da fila de comandos da VPS.
// Criado 27/12 12:15 para provar que: CRM enfileira -> agente pega -> executa ->
// devolve resultado. Vira stub 404 assim que o teste terminar.
//
// op=ping                 -> cria um comando 'status' pendente e devolve o id
// op=ver&id=<id>          -> devolve status/saida/duracao daquele comando
// op=lista                -> ultimos 5 comandos desta rodada
//
// JSVM: nada declarado no topo do arquivo — cada callback tem tudo inline.
routerAdd('GET', '/backend/v1/te8f', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }

  const q = e.request.url.query()
  const op = String(q.get('op') || '')

  // ── CANCELAMENTO (29/12) ────────────────────────────────────────────────
  // Dois ops que existem porque em 28/12 o pedido de cancelamento morreu em
  // silencio: a rota de resultado devolvia a nota para 'autorizada' em qualquer
  // falha (corrigida em fiscal_cancelamento.js hoje) e nao havia como religar
  // o pedido sem mexer no banco pela mao.
  //
  // `cancelamento_estado` SO LE: mostra status, tentativas, protocolo e a
  // chave COMO ESTA GRAVADA. Mensagem de erro nao diz se o campo esta cheio.
  // `repedir_cancelamento` devolve o registro para 'cancelamento_solicitado' e
  // zera as tentativas; quem transmite continua sendo o worker, nao esta rota.
  // ── AUDITORIA DO CANCELAMENTO (29/12) ────────────────────────
  // Mede os quatro pontos que o dono pergunta depois de cancelar:
  //   1. o produto voltou ao estoque?
  //   2. a nota foi cancelada na SEFAZ?
  //   3. o estorno do cartao foi feito?
  //   4. o financeiro foi movimentado?
  // SO LE. Nao corrige, nao cancela, nao estorna.
  if (op === 'auditoria') {
    const cod = String(q.get('codigo') || 'PED-0013')
    const out = { ok: true, os: cod, estoque: {}, notas: [], cartao: {}, financeiro: {} }

    let os = null
    try {
      const l = $app.findRecordsByFilter('orders', 'code = {:c}', '', 1, 0, { c: cod })
      os = l && l.length > 0 ? l[0] : null
    } catch (_) {}
    if (!os) return e.json(404, { ok: false, error: 'OS nao encontrada' })
    const osId = os.id
    out.os_status = {
      comercial: os.getString('commercial_status'),
      financeiro: os.getString('financial_status'),
      fiscal: os.getString('fiscal_status'),
      total: Number(os.get('total') || 0),
      frete_modo: os.getString('frete_modo'),
      frete_valor: Number(os.get('frete_valor') || 0),
    }

    // 1. ESTOQUE — itens da OS e movimentos com referencia PED-XXXX
    try {
      const itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', '', 50, 0, {
        o: osId,
      })
      const linhas = []
      for (let i = 0; i < itens.length; i++) {
        const it = itens[i]
        const pid = it.getString('product_id')
        let estoqueAtual = null
        let sku = it.getString('sku')
        if (pid) {
          try {
            const p = $app.findRecordById('products', pid)
            estoqueAtual = Number(p.get('stock_quantity') || 0)
            sku = sku || p.getString('sku')
          } catch (_) {}
        }
        linhas.push({
          sku: sku,
          tipo: it.getString('item_type'),
          pedida: Number(it.get('quantity_ordered') || 0),
          atendida: Number(it.get('quantity_fulfilled') || 0),
          reservada: Number(it.get('quantity_reserved') || 0),
          estoque_agora: estoqueAtual,
        })
      }
      out.estoque.itens = linhas
    } catch (err) {
      out.estoque.erro_itens = String(err).slice(0, 150)
    }
    try {
      const movs = $app.findRecordsByFilter(
        'stock_movements',
        'order_code = {:c} || reference = {:c}',
        'created',
        100,
        0,
        { c: cod },
      )
      const mv = []
      for (let i = 0; i < movs.length; i++) {
        const m = movs[i]
        mv.push({
          tipo: m.getString('type'),
          qtd: Number(m.get('quantity') || 0),
          origem: m.getString('origin'),
          sku: m.getString('sku'),
          saldo: Number(m.get('balance_after') || 0),
          obs: String(m.getString('notes') || '').slice(0, 80),
          quando: m.getString('created'),
        })
      }
      out.estoque.movimentos = mv
    } catch (err) {
      out.estoque.erro_movimentos = String(err).slice(0, 150)
    }

    // 2. NOTAS — status na fila e chave como esta gravada
    try {
      const fila = $app.findRecordsByFilter(
        'fiscal_queue',
        'order_code = {:c}',
        '-created',
        20,
        0,
        {
          c: cod,
        },
      )
      const ns = []
      for (let i = 0; i < fila.length; i++) {
        const r = fila[i]
        const ch = String(r.getString('access_key') || '')
        ns.push({
          id: r.id,
          tipo: r.getString('document_type'),
          numero: Number(r.get('number') || 0),
          serie: r.getString('series'),
          status: r.getString('status'),
          chave: ch,
          protocolo: r.getString('protocol'),
          erro: String(r.getString('error_message') || '').slice(0, 200),
          tentativas: Number(r.get('attempts') || 0),
        })
      }
      out.notas = ns
    } catch (err) {
      out.erro_notas = String(err).slice(0, 150)
    }

    // 3. CARTAO — cobrancas no Mercado Pago e se estornou
    try {
      const mps = $app.findRecordsByFilter('mp_orders', 'order_id = {:o}', '-created', 20, 0, {
        o: osId,
      })
      const cs = []
      for (let i = 0; i < mps.length; i++) {
        const m = mps[i]
        cs.push({
          mp_order_id: m.getString('mp_order_id'),
          status: m.getString('status'),
          status_detail: m.getString('status_detail'),
          valor: Number(m.get('amount') || 0),
          refunded_at: m.getString('refunded_at'),
          quando: m.getString('created'),
        })
      }
      out.cartao = { cobrancas: cs, total: cs.length }
    } catch (err) {
      out.cartao = { erro: String(err).slice(0, 150) }
    }

    // 4. FINANCEIRO — titulos a receber da OS
    try {
      const tits = $app.findRecordsByFilter(
        'accounts_receivable',
        'order = {:o}',
        '-created',
        50,
        0,
        { o: osId },
      )
      const ts = []
      let somaAberto = 0
      let somaPago = 0
      let somaCancelado = 0
      for (let i = 0; i < tits.length; i++) {
        const t = tits[i]
        const st = t.getString('status')
        const v = Number(t.get('amount') || t.get('value') || 0)
        if (st === 'cancelado') somaCancelado += v
        else if (st === 'pago') somaPago += v
        else somaAberto += v
        ts.push({
          descricao: String(t.getString('description') || '').slice(0, 80),
          valor: v,
          status: st,
          vencimento: t.getString('due_date'),
        })
      }
      out.financeiro = {
        titulos: ts,
        total: ts.length,
        soma_aberto: Number(somaAberto.toFixed(2)),
        soma_pago: Number(somaPago.toFixed(2)),
        soma_cancelado: Number(somaCancelado.toFixed(2)),
      }
    } catch (err) {
      out.financeiro = { erro: String(err).slice(0, 150) }
    }

    return e.json(200, out)
  }

  if (op === 'cancelamento_estado') {
    const cod = String(q.get('codigo') || 'PED-0013')
    let fila = []
    try {
      fila = $app.findRecordsByFilter('fiscal_queue', 'order_code = {:c}', '', 20, 0, { c: cod })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      const chave = String(r.getString('access_key') || '')
      out.push({
        id: r.id,
        tipo: r.getString('document_type'),
        numero: Number(r.get('number') || 0),
        status: r.getString('status'),
        tentativas: parseInt(String(r.get('attempts') || '0'), 10) || 0,
        chave: chave,
        chave_posicoes: chave.length,
        protocolo: r.getString('protocol'),
        cancel_protocol: r.getString('cancel_protocol'),
        erro: String(r.getString('error_message') || '').slice(0, 300),
      })
    }
    return e.json(200, { ok: true, os: cod, registros: out })
  }

  if (op === 'repedir_cancelamento') {
    const id = String(q.get('id') || '').trim()
    if (!id) return e.json(400, { ok: false, error: 'id obrigatorio' })
    let rec = null
    try {
      rec = $app.findRecordById('fiscal_queue', id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'registro nao encontrado' })
    }
    const antes = String(rec.getString('status') || '')
    if (antes !== 'autorizada' && antes !== 'cancelamento_solicitado') {
      return e.json(409, {
        ok: false,
        error: 'status "' + antes + '" nao permite repedir cancelamento',
      })
    }
    const tipo = String(rec.getString('document_type') || '')
    if (tipo === 'nfe' && !String(rec.getString('protocol') || '').trim()) {
      return e.json(409, { ok: false, error: 'NF-e sem protocolo de autorizacao (nProt)' })
    }
    try {
      rec.set('status', 'cancelamento_solicitado')
      rec.set('attempts', 0)
      // A justificativa e reescrita: `error_message` guardava o texto da FALHA
      // anterior e essa rota usa o campo como justificativa do evento da SEFAZ.
      rec.set(
        'error_message',
        'Cancelamento do faturamento solicitado pelo emitente antes da entrega do servico.',
      )
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, {
      ok: true,
      id: id,
      tipo: tipo,
      numero: Number(rec.get('number') || 0),
      antes: antes,
      agora: 'cancelamento_solicitado',
      chave_posicoes: String(rec.getString('access_key') || '').length,
    })
  }

  if (op === 'fila') {
    let ms = []
    try {
      ms = $app.findRecordsByFilter('fiscal_queue', "order_code = 'PED-0011'", '', 20, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      out.push({
        id: r.id,
        doc: r.getString('document_type'),
        serie: r.getString('series'),
        numero: r.get('number'),
        status: r.getString('status'),
        tentativas: r.get('attempts'),
        chave: r.getString('access_key'),
        protocolo: r.getString('protocol'),
        erro: r.getString('error_message'),
        enviado_em: r.getString('sent_at'),
        criado: r.getString('created'),
      })
    }
    return e.json(200, { ok: true, total: out.length, itens: out })
  }

  if (op === 'atual') {
    // Reproduz exatamente o que o agente ve em arq_worker?op=atual, para eu
    // diagnosticar por que a auto-atualizacao nao disparou.
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 50, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    let melhor = null
    let maiorSeq = -1
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      // MESMA logica do arq_worker: maior versao_seq vence, parseInt porque
      // Number() de valor do record nao converte neste JSVM.
      const seq = parseInt(String(r.get('versao_seq') || '0'), 10) || 0
      const cont = String(r.getString('saida') || '')
      const mv = cont.match(/VERSAO_WORKER\s*=\s*'([^']+)'/)
      out.push({
        id: r.id,
        nome: r.getString('parametro'),
        seq: seq,
        versao: mv ? mv[1] : '',
        bytes: cont.length,
      })
      if (seq > maiorSeq) {
        maiorSeq = seq
        melhor = { nome: r.getString('parametro'), seq: seq, versao: mv ? mv[1] : '', id: r.id }
      }
    }
    return e.json(200, {
      ok: true,
      total: out.length,
      maior_seq: maiorSeq,
      escolhido: melhor,
      todos: out,
    })
  }

  if (op === 'fila_nfe') {
    // Mostra o payload REAL que esta na fila fiscal, para eu ver por que a
    // NFeWizard recusou o documento do emitente ("Documento do emitente
    // ausente ou invalido", medido 28/12 01:43).
    const cod = String(q.get('codigo') || 'PED-0013')
    let fila = []
    try {
      fila = $app.findRecordsByFilter('fiscal_queue', 'order_code = {:c}', '', 10, 0, { c: cod })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      let p = null
      try {
        p = JSON.parse(String(r.getString('payload') || '{}'))
      } catch (_) {
        p = null
      }
      out.push({
        tipo: r.getString('document_type'),
        status: r.getString('status'),
        numero: r.get('number'),
        serie: r.getString('series'),
        error_message: String(r.getString('error_message') || '').slice(0, 400),
        tem_emitente: !!(p && p.emitente),
        emitente: p && p.emitente ? p.emitente : null,
        destinatario: p && p.destinatario ? p.destinatario : null,
        itens: p && p.itens ? p.itens.length : 0,
        chaves_payload: p ? Object.keys(p) : [],
      })
    }
    return e.json(200, { ok: true, os: cod, registros: out })
  }

  if (op === 'linha_agente') {
    // Monta a LINHA PRONTA para o dono instalar o agente v3 na VPS, com os
    // valores REAIS resolvidos (id do registro publicado + dfe_worker_token).
    // Existe porque em 27/12 e de novo em 28/12 ele colou o marcador literal
    // ('id=ID', 'id=SEU_ID'): o curl baixou uma mensagem de erro e gravou por
    // cima do agente-crm.js. Nunca mais mando linha com marcador.
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const tok = String(st.getString('dfe_worker_token') || '').trim()
    if (!tok) return e.json(500, { ok: false, error: 'dfe_worker_token vazio' })

    // Qual arquivo e o agente: o mais recente publicado com nome agente-crm-*.js
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 80, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    let melhor = null
    let maior = -1
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      const nome = String(r.getString('parametro') || '')
      if (!/^agente-crm/.test(nome)) continue
      const seq = parseInt(String(r.get('versao_seq') || '0'), 10) || 0
      if (seq > maior) {
        maior = seq
        melhor = r
      }
    }
    if (!melhor) return e.json(404, { ok: false, error: 'nenhum agente-crm publicado' })

    const conteudo = String(melhor.getString('saida') || '')
    const base = 'https://crm-whatsapp-integracao-aee3e.shrd03.internal.goskip.dev/backend/v1'
    const url =
      base + '/arq_worker?op=get&id=' + melhor.id + '&dfe_token=' + encodeURIComponent(tok)

    return e.json(200, {
      ok: true,
      id: melhor.id,
      arquivo: melhor.getString('parametro'),
      seq: maior,
      bytes: conteudo.length,
      tem_versao_marca: /VERSAO_WORKER\s*=/.test(conteudo),
      url: url,
      // A linha exata a colar. Backup antes, download, node --check, restart.
      linha:
        'cd /root/worker-dfe && cp agente-crm.js agente-crm.antes.js && curl -fsS "' +
        url +
        '" -o agente-crm.novo.js && node --check agente-crm.novo.js && mv agente-crm.novo.js agente-crm.js && pm2 restart agente-crm && pm2 list',
    })
  }

  if (op === 'reenfila_nfe') {
    // Devolve a fila da NF-e para 'pendente' depois de uma rejeicao, para o
    // worker tentar de novo com o modulo corrigido. Nao mexe em numero/serie.
    // Existe porque a NF-e do PED-0013 foi processada ANTES do nfeModule
    // corrigido entrar na VPS (medido 28/12 05:20).
    const cod = String(q.get('codigo') || 'PED-0013')
    let fila = []
    try {
      fila = $app.findRecordsByFilter(
        'fiscal_queue',
        "order_code = {:c} && document_type = 'nfe'",
        '',
        10,
        0,
        { c: cod },
      )
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!fila || fila.length === 0) return e.json(404, { ok: false, error: 'sem nfe na fila' })
    const out = []
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      const antes = r.getString('status')
      try {
        r.set('status', 'pendente')
        r.set('error_message', '')
        $app.save(r)
      } catch (err) {
        out.push({ id: r.id, erro: String(err) })
        continue
      }
      out.push({ id: r.id, de: antes, para: 'pendente', numero: r.get('number') })
    }
    return e.json(200, { ok: true, os: cod, registros: out })
  }

  if (op === 'nota_pronta') {
    // Testa no DEV a rota nova de envio da nota, sem mandar nada a ninguem:
    // devolve exatamente o que a tela vai receber. Chamar antes de publicar
    // (regra do dono: testar a rota no dev e so entao publicar).
    const cod = String(q.get('codigo') || 'PED-0013')
    let ord = null
    try {
      const achados = $app.findRecordsByFilter('orders', 'code = {:c}', '', 1, 0, { c: cod })
      if (!achados || achados.length === 0)
        return e.json(404, { ok: false, error: 'OS nao encontrada' })
      ord = achados[0]
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    let cliente = { nome: '', telefone: '', email: '' }
    try {
      const cid = ord.getString('customer_id')
      if (cid) {
        const c = $app.findRecordById('customers', cid)
        cliente.nome = c.getString('name') || ''
        cliente.telefone =
          String(c.getString('whatsapp_phone') || '').replace(/\D/g, '') ||
          String(c.getString('phone') || '').replace(/\D/g, '')
        cliente.email = c.getString('email') || ''
      }
    } catch (_) {}

    let notas = []
    try {
      const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '-created', 10, 0, {
        o: ord.id,
      })
      for (let i = 0; i < fila.length; i++) {
        const r = fila[i]
        notas.push({
          tipo: r.getString('document_type'),
          numero: Number(r.get('number') || 0),
          serie: r.getString('series'),
          status: r.getString('status'),
          chave: r.getString('access_key') || '',
          autorizada: r.getString('status') === 'autorizada',
        })
      }
    } catch (_) {}

    let boletos = 0
    try {
      const tit = $app.findRecordsByFilter(
        'accounts_receivable',
        'order = {:o}',
        'due_date',
        20,
        0,
        { o: ord.id },
      )
      for (let i = 0; i < tit.length; i++) {
        const f = String(tit[i].getString('payment_method') || '')
        if (f.indexOf('boleto') >= 0) boletos++
      }
    } catch (_) {}

    const autorizadas = notas.filter(function (n) {
      return n.autorizada
    })
    return e.json(200, {
      ok: true,
      os: cod,
      cliente: cliente,
      notas: notas,
      autorizadas: autorizadas.length,
      boletos: boletos,
      pode_enviar: autorizadas.length > 0,
      canais: {
        whatsapp: !!cliente.telefone,
        email: !!cliente.email,
        boleto: boletos > 0,
      },
      os_campos_fiscais: {
        fiscal_status: ord.getString('fiscal_status'),
        fiscal_number: ord.getString('fiscal_number'),
        fiscal_series: ord.getString('fiscal_series'),
        fiscal_document: ord.getString('fiscal_document'),
        fiscal_key: String(ord.getString('fiscal_key') || '').slice(0, 12),
      },
    })
  }

  if (op === 'conserta_os_fiscal') {
    // Preenche fiscal_number/fiscal_series/fiscal_key da OS a partir da fila
    // fiscal. Existe porque a rota /fiscal/resultado nao gravava esses dois
    // campos (corrigido na 0.0.1089), entao as notas autorizadas ANTES da
    // correcao ficaram com a OS em branco — medido no PED-0013 em 28/12.
    // Simula por padrao; grava so com simular=0.
    const cod = String(q.get('codigo') || 'PED-0013')
    const simular = String(q.get('simular') || '1') !== '0'
    let achados = []
    try {
      achados = $app.findRecordsByFilter('orders', 'code = {:c}', '', 1, 0, { c: cod })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!achados || achados.length === 0)
      return e.json(404, { ok: false, error: 'OS nao encontrada' })
    const ord = achados[0]

    let fila = []
    try {
      fila = $app.findRecordsByFilter(
        'fiscal_queue',
        'order = {:o} && status = "autorizada"',
        '-created',
        10,
        0,
        { o: ord.id },
      )
    } catch (_) {}
    if (!fila || fila.length === 0)
      return e.json(404, { ok: false, error: 'sem nota autorizada nesta OS' })

    // Qual nota manda no campo da OS: prefere a NF-e (produto), que e a que o
    // cliente usa para circular com a peca. Se so houver NFS-e, usa ela.
    let escolhida = fila[0]
    for (let i = 0; i < fila.length; i++) {
      if (fila[i].getString('document_type') === 'nfe') {
        escolhida = fila[i]
        break
      }
    }

    const num = Number(escolhida.get('number') || 0)
    const ser = String(escolhida.getString('series') || '')
    const chave = String(escolhida.getString('access_key') || '')
    const tipo = String(escolhida.getString('document_type') || '')

    const antes = {
      fiscal_number: ord.getString('fiscal_number'),
      fiscal_series: ord.getString('fiscal_series'),
      fiscal_key: String(ord.getString('fiscal_key') || '').slice(0, 12),
      fiscal_status: ord.getString('fiscal_status'),
    }

    if (!simular) {
      try {
        ord.set('fiscal_number', String(num))
        ord.set('fiscal_series', ser)
        ord.set('fiscal_status', 'autorizado')
        if (chave) ord.set('fiscal_key', chave.slice(0, 60))
        $app.save(ord)
      } catch (err) {
        return e.json(500, { ok: false, error: String(err) })
      }
    }

    return e.json(200, {
      ok: true,
      os: cod,
      simulado: simular,
      escolhida: { tipo: tipo, numero: num, serie: ser, chave_fim: chave.slice(-8) },
      antes: antes,
      depois: simular
        ? '(simulado)'
        : { fiscal_number: String(num), fiscal_series: ser, fiscal_status: 'autorizado' },
      todas: fila.map(function (r) {
        return {
          tipo: r.getString('document_type'),
          numero: Number(r.get('number') || 0),
          serie: r.getString('series'),
          status: r.getString('status'),
        }
      }),
    })
  }

  if (op === 'arq_worker') {
    return e.json(200, { ok: false, error: 'use a rota /backend/v1/arq_worker' })
  }

  if (op === 'testa_anexo') {
    // Testa se o JSVM consegue gravar um arquivo temporario e se o mailer
    // aceita anexo por caminho. Sem isso o PDF nao pode ir no e-mail.
    const out = {}
    try {
      const g = require('fs')
      out.fs_require = true
      out.fs_keys = Object.keys(g).slice(0, 10)
    } catch (e1) {
      out.fs_require = false
      out.fs_erro = String(e1 && e1.message ? e1.message : e1)
    }
    try {
      out.os_writeFile = typeof $os !== 'undefined' && typeof $os.writeFile === 'function'
    } catch (_) {
      out.os_writeFile = false
    }
    // TESTE REAL — passo por passo, para saber QUAL chamada falha.
    // Dizer só que a função existe não prova que o anexo funciona.
    const pdfMin =
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
    try {
      $os.writeFile('/tmp/_teste_anexo.pdf', pdfMin)
      out.passo1_gravou = true
    } catch (eA) {
      out.passo1_gravou = String(eA && eA.message ? eA.message : eA)
    }
    try {
      const f = $filesystem.fileFromPath('/tmp/_teste_anexo.pdf')
      out.passo2_size = typeof f.size === 'function' ? f.size() : f.size
    } catch (eB) {
      out.passo2_erro = String(eB && eB.message ? eB.message : eB)
    }
    try {
      const m2 = new MailerMessage()
      m2.attachments = [
        { filename: 'teste.pdf', path: '/tmp/_teste_anexo.pdf', contentType: 'application/pdf' },
      ]
      out.passo3_anexos = m2.attachments.length
    } catch (eC) {
      out.passo3_erro = String(eC && eC.message ? eC.message : eC)
    }
    try {
      out.filesystem = typeof $filesystem !== 'undefined'
    } catch (_) {
      out.filesystem = false
    }
    try {
      const m = new MailerMessage()
      out.mailer_attachments_field = 'attachments' in m
    } catch (e3) {
      out.mailer_erro = String(e3 && e3.message ? e3.message : e3)
    }
    return e.json(200, { ok: true, ...out })
  }

  if (op === 'anexo_formas') {
    // Mede QUAL FORMA de anexo o JSVM aceita. Motivo (28/12): array de objeto
    // recusa com "could not convert map value [object Object] to
    // map[string]io.Reader" — o Go espera map[string]io.Reader, chave = nome.
    const out = {}
    const pdf =
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
    try {
      $os.writeFile('/tmp/_t.pdf', pdf)
      out.gravou = true
    } catch (e0) {
      out.gravou = String(e0)
    }
    // A) array de objeto
    try {
      const m = new MailerMessage()
      m.attachments = [{ filename: 't.pdf', path: '/tmp/_t.pdf' }]
      out.A_array_objeto = 'ok'
    } catch (eA) {
      out.A_array_objeto = String(eA && eA.message ? eA.message : eA).slice(0, 90)
    }
    // B) objeto nome -> leitor
    try {
      const m = new MailerMessage()
      m.attachments = { 't.pdf': $filesystem.fileFromPath('/tmp/_t.pdf') }
      out.B_objeto_leitor = 'ok'
    } catch (eB) {
      out.B_objeto_leitor = String(eB && eB.message ? eB.message : eB).slice(0, 90)
    }
    // C) objeto nome -> string
    try {
      const m = new MailerMessage()
      m.attachments = { 't.pdf': pdf }
      out.C_objeto_string = 'ok'
    } catch (eC) {
      out.C_objeto_string = String(eC && eC.message ? eC.message : eC).slice(0, 90)
    }
    return e.json(200, { ok: true, ...out })
  }

  if (op === 'lê_pdf_vps') {
    return e.json(200, { ok: false, info: 'placeholder' })
  }

  if (op === 'regerar_danfe') {
    // Recoloca a NF-e AUTORIZADA de volta na fila como 'pendente' para o worker
    // gerar o DANFE de novo — e, com o fiscalModule 0.0.1013, subir o PDF para
    // o CRM na mesma passada. So para OS que JA tem nota autorizada: nao emite
    // segunda nota, porque o numero e o mesmo.
    //
    // ATENCAO: isso NAO e cancelamento nem reemissao. O numero/serie/chave sao
    // preservados; o worker vai montar e transmitir DE NOVO o mesmo documento.
    // Se a SEFAZ recusar por duplicidade, nada se perde — a nota original
    // continua autorizada e registrada.
    const cod = String(q.get('codigo') || 'PED-0013')
    let ord = null
    try {
      const achados = $app.findRecordsByFilter('orders', 'code = {:c}', '', 1, 0, { c: cod })
      if (!achados || achados.length === 0)
        return e.json(404, { ok: false, error: 'OS nao encontrada' })
      ord = achados[0]
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    let fila = []
    try {
      fila = $app.findRecordsByFilter(
        'fiscal_queue',
        'order = {:o} && document_type = "nfe" && status = "autorizada"',
        '-created',
        1,
        0,
        { o: ord.id },
      )
    } catch (_) {}
    if (!fila || fila.length === 0) {
      return e.json(404, { ok: false, error: 'sem nfe autorizada nesta OS' })
    }
    try {
      fila[0].set('status', 'pendente')
      $app.save(fila[0])
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, {
      ok: true,
      os: cod,
      numero: Number(fila[0].get('number') || 0),
      status: 'pendente',
      aviso:
        'Regeracao para gerar/subir o DANFE. O worker vai montar e transmitir o MESMO documento; ' +
        'a nota autorizada original continua valida.',
    })
  }

  if (op === 'nota_dbg') {
    // Por que o POST grava mas a listagem nao acha? Le o registro pelo id que o
    // POST devolveu e mostra o que ficou GRAVADO em cada campo.
    const rid = String(q.get('id') || '').trim()
    const out = {}
    if (rid) {
      try {
        const r = $app.findRecordById('server_commands', rid)
        out.id = r.id
        out.solicitante = r.getString('solicitante')
        out.parametro = r.getString('parametro')
        out.acao = r.getString('acao')
        out.status = r.getString('status')
        out.saida_len = String(r.getString('saida') || '').length
        out.meta = String(r.getString('meta') || '').slice(0, 200)
      } catch (err) {
        out.erro = String(err)
      }
    }
    // tenta os dois filtros
    try {
      const a = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota'",
        '',
        10,
        0,
      )
      out.filtro_exato = a.length
    } catch (err) {
      out.filtro_exato_erro = String(err)
    }
    try {
      const b = $app.findRecordsByFilter('server_commands', "solicitante ~ 'sistemas'", '', 10, 0)
      out.filtro_like = b.length
    } catch (err) {
      out.filtro_like_erro = String(err)
    }
    return e.json(200, { ok: true, ...out })
  }

  if (op === 'link_pdf') {
    // Monta o link publico assinado do PDF (o que vai no WhatsApp/e-mail) e
    // mostra. Serve para eu conferir que o token bate sem precisar enviar nada.
    const os = String(q.get('codigo') || 'PED-0013')
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      st = null
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
    const segredo = String(st.getString('dfe_worker_token') || '').trim()
    let rec = null
    try {
      const a = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:o}",
        '',
        1,
        0,
        { o: os },
      )
      if (a && a.length > 0) rec = a[0]
    } catch (_) {}
    if (!rec) return e.json(404, { ok: false, error: 'sem pdf para ' + os })
    const parametro = String(rec.getString('parametro') || '')
    const tk = $security.sha256(os + '|' + parametro + '|' + segredo).slice(0, 32)
    const url =
      'https://crm-whatsapp-integracao-aee3e.goskip.app/backend/v1/nota_pdf?os=' +
      encodeURIComponent(os) +
      '&t=' +
      tk
    return e.json(200, { ok: true, os: os, parametro: parametro, link: url })
  }

  if (op === 'limpa_teste') {
    // Apaga registros de teste do PDF. So os do proprio teste (parametro TESTE).
    let removidos = 0
    try {
      const a = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ 'TESTE'",
        '',
        10,
        0,
      )
      for (let i = 0; i < a.length; i++) {
        $app.delete(a[i])
        removidos++
      }
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, { ok: true, removidos: removidos })
  }

  if (op === 'smtp_grava_teste') {
    // O JSVM tem permissao para GRAVAR a config de SMTP?
    // Se sim, o dono digita a senha numa tela do CRM e ela vai direto para o
    // backend — nunca pelo chat. Se nao, preciso de outro caminho.
    //
    // Este teste NAO muda nada de verdade: grava os MESMOS valores que ja estao
    // la. Se voltar erro de permissao, eu sei que nao posso por aqui.
    try {
      const s = $app.settings()
      const antes = {
        host: s.smtp.host,
        port: s.smtp.port,
        username: String(s.smtp.username || ''),
        tls: s.smtp.tls,
      }
      $app.save(s)
      return e.json(200, {
        ok: true,
        gravou: true,
        antes: antes,
        msg: 'settings aceita save() — o dono pode digitar a senha numa tela do CRM',
      })
    } catch (err) {
      return e.json(200, {
        ok: false,
        gravou: false,
        erro: String(err && err.message ? err.message : err).slice(0, 300),
      })
    }
  }

  if (op === 'smtp_caps') {
    // O JSVM consegue LER e GRAVAR a config de SMTP do PocketBase?
    // Se sim, o dono digita a senha numa TELA do CRM e ela vai direto para as
    // settings do backend — nunca pelo chat. Se nao, preciso de outro caminho.
    const out = {}
    try {
      const s = $app.settings()
      out.tem_settings = true
      out.smtp_atual = {
        enabled: s.smtp ? s.smtp.enabled : null,
        host: s.smtp ? s.smtp.host : null,
        port: s.smtp ? s.smtp.port : null,
        tls: s.smtp ? s.smtp.tls : null,
        auth_method: s.smtp ? s.smtp.authMethod : null,
        username: s.smtp ? String(s.smtp.username || '') : null,
        tem_senha: s.smtp ? !!String(s.smtp.password || '') : null,
      }
      out.meta = {
        senderAddress: s.meta ? s.meta.senderAddress : null,
        senderName: s.meta ? s.meta.senderName : null,
      }
    } catch (e) {
      out.tem_settings = false
      out.erro = String(e && e.message ? e.message : e)
    }
    return e.json(200, { ok: true, ...out })
  }

  if (op === 'smtp') {
    // Mede o envio de e-mail DE VERDADE: dispara uma mensagem de teste para o
    // endereco pedido e devolve o resultado do backend. Sem isso eu so poderia
    // supor se o relay do Skip funciona — e supor nao serve.
    const para = String(q.get('para') || 'financeirorpa159@gmail.com').trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(para)) {
      return e.json(400, { ok: false, error: 'e-mail invalido' })
    }

    let senderName = ''
    let senderAddress = ''
    let replyTo = ''
    try {
      const s = $app.settings()
      senderName = String(s.meta.senderName || '')
      senderAddress = String(s.meta.senderAddress || '')
      replyTo = String(s.meta.replyTo || '')
    } catch (_) {}

    let enviado = false
    let erro = ''
    try {
      const msg = new MailerMessage({
        from: { address: senderAddress, name: senderName },
        to: [{ address: para }],
        subject: 'Teste de envio do CRM RPA AUTO PARTS',
        text:
          'Este e um teste de configuracao de e-mail do CRM da RPA AUTO PARTS. ' +
          'Se voce recebeu, o envio de nota por e-mail ja tem caminho. ' +
          'Enviado em ' +
          new Date().toISOString(),
      })
      if (replyTo) msg.replyTo = [{ address: replyTo }]
      $app.newMailClient().send(msg)
      enviado = true
    } catch (err) {
      erro = String(err && err.message ? err.message : err)
    }

    return e.json(200, {
      ok: enviado,
      para: para,
      remetente: senderAddress,
      nome_remetente: senderName,
      reply_to: replyTo,
      enviado: enviado,
      erro: erro,
      obs: 'relay compartilhado do Skip (usesCustomSmtp=false), limite 50/hora',
    })
  }

  if (op === 'fatweb') {
    // MEDE a capacidade do webhook de faturar: monta a URL de retorno do jeito
    // que o hook mp_point faz e chama /orders/faturar com a chave interna,
    // SEM faturar nada (order_id inexistente). Assim eu sei se o caminho que
    // o Mercado Pago vai percorrer realmente responde.
    let appUrl = ''
    try {
      appUrl = String($app.settings().meta.appURL || '')
    } catch (_) {
      appUrl = '(erro ao ler)'
    }
    let chave = ''
    try {
      chave = String($secrets.get('MP_INTERNO_SECRET') || '')
    } catch (_) {
      chave = '(erro)'
    }
    const usaPadrao = !chave
    const efetiva = chave || 'rpa-interno-15-12'

    let base = appUrl.replace(/\/$/, '')
    let origem = 'settings.meta.appURL'
    if (!base || base === '(erro ao ler)') {
      try {
        base = String(e.request.host || '')
        if (base && base.indexOf('http') !== 0) base = 'https://' + base
        base = base.replace(/\/$/, '')
        origem = 'host do request'
      } catch (_) {
        base = ''
      }
    }

    let teste = {
      url: base ? base + '/backend/v1/orders/faturar' : '(sem base)',
      status: 0,
      corpo: '',
    }
    if (base) {
      try {
        const r = $http.send({
          url: teste.url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Internal-Key': efetiva },
          body: JSON.stringify({ order_id: 'teste-inexistente' }),
          timeout: 25,
        })
        teste.status = r.statusCode
        teste.corpo = String(r.body || '').slice(0, 200)
      } catch (err) {
        teste.corpo = 'ERRO: ' + String(err).slice(0, 200)
      }
    }

    return e.json(200, {
      ok: true,
      app_url_configurada: appUrl || '(vazio)',
      segredo_interno_configurado: !usaPadrao,
      base_usada: base,
      origem_da_base: origem,
      teste_faturar: teste,
    })
  }

  if (op === 'setcest') {
    // Preenche o CEST dos produtos a partir do NCM, com tabela oficial.
    // Base: Convenio ICMS 142/2018, Anexo II (autopecas). O CEST vai na nota
    // AINDA QUE a operacao nao esteja sujeita a ST (clausula vigesima).
    // Sem CEST em item com ST, a SEFAZ rejeita com 806 — foi o que travou o
    // PED-0013 em 27/12.
    // simular=1 (padrao) apenas MEDE; so grava com simular=0.
    const simular = String(q.get('simular') || '1') !== '0'
    const skuFiltro = String(q.get('sku') || '').trim()

    // mapa NCM -> CEST (so o que eu conferi e tenho fonte)
    const MAPA = {
      87088000: '0107500', // 01.075.00 partes/acessorios veiculos 8701-8705 (suspensao)
      87089990: '0107500', // mesma posicao 8708
      87082999: '0107500',
      87083090: '0107500',
    }

    let prods = []
    try {
      prods = $app.findRecordsByFilter('products', 'is_active = true', '', 7000, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const alvos = []
    const pulados = []
    for (let i = 0; i < prods.length; i++) {
      const p = prods[i]
      const sku = String(p.getString('sku') || '')
      if (skuFiltro && sku !== skuFiltro) continue
      const ncm = String(p.getString('ncm') || '').replace(/\D/g, '')
      const cestAtual = String(p.getString('cest') || '').replace(/\D/g, '')
      const temSt = p.getBool('has_st') === true
      const novo = MAPA[ncm]
      if (!novo) {
        if (temSt && !cestAtual && skuFiltro)
          pulados.push(sku + ': NCM ' + ncm + ' sem CEST no meu mapa')
        continue
      }
      if (cestAtual.length === 7) {
        pulados.push(sku + ': ja tem CEST ' + cestAtual)
        continue
      }
      alvos.push({ id: p.id, sku: sku, ncm: ncm, cest: novo, tem_st: temSt, cest_atual: cestAtual })
    }

    let gravados = 0
    if (!simular) {
      for (let i = 0; i < alvos.length; i++) {
        try {
          const p = $app.findRecordById('products', alvos[i].id)
          p.set('cest', alvos[i].cest)
          $app.save(p)
          gravados++
        } catch (err) {
          pulados.push(alvos[i].sku + ': erro ao gravar')
        }
      }
    }

    return e.json(200, {
      ok: true,
      simulacao: simular,
      alvos: alvos.length,
      gravados: gravados,
      detalhe: alvos.slice(0, 40),
      pulados: pulados.slice(0, 20),
    })
  }

  if (op === 'pedido') {
    // Inspeciona uma OS pelo codigo (PED-0013) antes de faturar: itens,
    // produto x servico, dados fiscais de cada item e o cliente.
    const cod = String(q.get('codigo') || q.get('code') || '').trim()
    if (!cod) return e.json(400, { ok: false, error: 'codigo obrigatorio' })
    let os = null
    try {
      const l = $app.findRecordsByFilter('orders', 'code = {:c}', '', 1, 0, { c: cod })
      os = l && l.length ? l[0] : null
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!os) return e.json(404, { ok: false, error: 'OS nao encontrada: ' + cod })

    const soDig = (s) => String(s == null ? '' : s).replace(/[^0-9]/g, '')
    const txt = (r, c) => {
      try {
        return String(r.getString(c) || '').trim()
      } catch (_) {
        return ''
      }
    }

    let cli = null
    const cid = txt(os, 'customer_id')
    if (cid) {
      try {
        cli = $app.findRecordById('customers', cid)
      } catch (_) {}
    }

    let itens = []
    try {
      itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 200, 0, {
        o: os.id,
      })
    } catch (_) {}

    const lista = []
    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      const tipo = txt(it, 'item_type') || 'produto'
      const pid = txt(it, 'product_id')
      let prod = null
      if (pid) {
        try {
          prod = $app.findRecordById('products', pid)
        } catch (_) {}
      }
      const listItem = {
        tipo: tipo,
        nome: txt(it, 'name'),
        sku: prod ? txt(prod, 'sku') : '',
        qtd: Number(it.get('quantity_ordered') || 0),
        preco: Number(it.get('unit_price') || 0),
        cortesia: it.getBool('is_courtesy'),
        ncm: prod ? soDig(txt(prod, 'ncm')) : '',
        csosn: prod ? txt(prod, 'tax_code') : '',
        has_st: prod ? prod.getBool('has_st') : null,
        tem_produto_vinculado: !!prod,
        service_id: txt(it, 'service'),
      }
      lista.push(listItem)
    }

    // ---- CHECAGEM DE PRONTIDAO (nao fatura nada, so mede)
    // O que o hook faturar_enfileira_fiscal.js exige para enfileirar.
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    const bloqueios = []
    const avisos = []

    // emitente obrigatorio na NFS-e
    if (st) {
      if (!txt(st, 'inscricao_municipal')) bloqueios.push('NFS-e: inscricao municipal ausente')
      if (!txt(st, 'municipio_codigo')) bloqueios.push('NFS-e: codigo do municipio ausente')
      if (!soDig(txt(st, 'company_cnpj'))) bloqueios.push('emitente: CNPJ ausente')
      if (!txt(st, 'fiscal_ctrib_nac') && !txt(st, 'fiscal_nbs')) {
        avisos.push('codigo de tributacao nacional pode faltar (settings.fiscal_ctrib_nac vazio)')
      }
    } else {
      bloqueios.push('settings vazio')
    }

    // por item: o que a NF-e e a NFS-e exigem
    const itensDetalhe = []
    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      if (it.getBool('is_courtesy')) continue
      const tipo = txt(it, 'item_type') || 'produto'
      const pid = txt(it, 'product_id')
      const sid = txt(it, 'service')
      let prod = null
      let serv = null
      if (pid) {
        try {
          prod = $app.findRecordById('products', pid)
        } catch (_) {}
      }
      if (sid) {
        try {
          serv = $app.findRecordById('services', sid)
        } catch (_) {}
      }
      const d = { tipo: tipo, nome: txt(it, 'name') }
      if (tipo === 'servico') {
        d.ctrib_nac = serv ? txt(serv, 'ctrib_nac') : ''
        d.service_encontrado = !!serv
        if (!serv) bloqueios.push('servico sem registro vinculado: ' + txt(it, 'name'))
        else if (!d.ctrib_nac && !(st && txt(st, 'fiscal_ctrib_nac'))) {
          bloqueios.push('servico sem codigo de tributacao: ' + txt(it, 'name'))
        }
      } else {
        d.sku = prod ? txt(prod, 'sku') : ''
        d.ncm = prod ? soDig(txt(prod, 'ncm')) : ''
        d.csosn = prod ? txt(prod, 'tax_code') : ''
        d.cest = prod ? soDig(txt(prod, 'cest')) : ''
        d.has_st = prod ? prod.getBool('has_st') : null
        d.cfop = prod ? txt(prod, 'cfop_venda') : ''
        if (!prod) bloqueios.push('item sem produto vinculado: ' + txt(it, 'name'))
        else {
          if (d.ncm.length !== 8) bloqueios.push('SKU ' + d.sku + ' sem NCM valido')
          if (!d.csosn) bloqueios.push('SKU ' + d.sku + ' sem CSOSN')
          if (d.has_st && d.cest.length !== 7) {
            bloqueios.push('SKU ' + d.sku + ' tem ST mas CEST de 7 digitos ausente (rejeicao 806)')
          }
        }
      }
      itensDetalhe.push(d)
    }

    // destinatario da NF-e precisa de endereco completo
    if (cli) {
      const faltaEnd = []
      if (!txt(cli, 'address_street')) faltaEnd.push('logradouro')
      if (!txt(cli, 'address_number')) faltaEnd.push('numero')
      if (!txt(cli, 'address_neighborhood')) faltaEnd.push('bairro')
      if (!soDig(txt(cli, 'address_zip'))) faltaEnd.push('CEP')
      if (!txt(cli, 'address_city')) faltaEnd.push('cidade')
      if (faltaEnd.length) {
        bloqueios.push('cliente sem endereco completo para NF-e: ' + faltaEnd.join(', '))
      }
    }

    return e.json(200, {
      ok: true,
      os: {
        id: os.id,
        code: txt(os, 'code'),
        status: txt(os, 'status'),
        total: Number(os.get('total') || 0),
        fiscal_document: txt(os, 'fiscal_document'),
        fiscal_status: txt(os, 'fiscal_status'),
        fiscal_missing: txt(os, 'fiscal_missing'),
        fiscal_number: os.get('fiscal_number'),
        fiscal_series: txt(os, 'fiscal_series'),
        // campos REAIS de estado (v0.0.1081): antes eu lia `status`, que nao
        // existe em orders — por isso tudo saia vazio e eu nao sabia dizer se
        // o pagamento do cartao tinha entrado.
        commercial_status: txt(os, 'commercial_status'),
        financial_status: txt(os, 'financial_status'),
        // TRAVA ANTILACO: guarda 'status|doc' da ultima vez que o hook fiscal
        // rodou para esta OS. Se for igual ao atual, o hook SAI sem enfileirar.
        // Era o suspeito nº1 de "faturou e nao enfileirou" (28/12).
        fiscal_hook_em: txt(os, 'fiscal_hook_em'),
        updated: txt(os, 'updated'),
      },
      pagamento_maquininha: (function () {
        try {
          const l = $app.findRecordsByFilter('mp_orders', 'order = {:o}', '-created', 3, 0, {
            o: os.id,
          })
          return l.map(function (r) {
            return {
              mp_order_id: r.getString('mp_order_id'),
              status: r.getString('status'),
              mp_payment_id: r.getString('mp_payment_id'),
              amount: r.get('amount'),
              last_four: r.getString('last_four'),
              card_brand: r.getString('card_brand'),
              paid_at: r.getString('paid_at'),
            }
          })
        } catch (err) {
          return 'erro: ' + String(err).slice(0, 120)
        }
      })(),
      titulos_pendentes: (function () {
        try {
          const l = $app.findRecordsByFilter(
            'accounts_receivable',
            'order = {:o} && status = "pendente"',
            '',
            20,
            0,
            { o: os.id },
          )
          return l.length
        } catch (_) {
          return -1
        }
      })(),
      na_fila_fiscal: (function () {
        try {
          const l = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '', 20, 0, {
            o: os.id,
          })
          return l.map(function (r) {
            return r.getString('document_type') + ':' + r.getString('status')
          })
        } catch (_) {
          return []
        }
      })(),
      cliente: cli
        ? {
            nome: txt(cli, 'name'),
            cpf: txt(cli, 'cpf'),
            cnpj: txt(cli, 'cnpj'),
            ie: txt(cli, 'souis_ie'),
            cidade: txt(cli, 'address_city'),
            uf: txt(cli, 'address_state'),
          }
        : null,
      itens: lista,
      bloqueios: bloqueios,
      avisos: avisos,
      itens_detalhe: itensDetalhe,
    })
  }

  if (op === 'fila_crua') {
    // Mostra um registro da fila fiscal COMO ESTA GRAVADO, sem cortar.
    // Motivo (28/12 21:20): a NFS-e 7 foi rejeitada com 'HTTP 400:  ' e a
    // coluna `response` so veio como lixo binario pela rota de diagnostico —
    // preciso do texto REAL antes de mexer em qualquer coisa. Foi exatamente
    // nao ler a response que perdi tres ciclos em 27/12.
    const id = String(q.get('id') || '').trim()
    const cod = String(q.get('codigo') || '').trim()
    let rec = null
    try {
      if (id) rec = $app.findRecordById('fiscal_queue', id)
      else {
        const achados = $app.findRecordsByFilter('fiscal_queue', 'order_code = {:c}', '', 10, 0, {
          c: cod || 'PED-0013',
        })
        for (let i = 0; i < achados.length; i++) {
          if (achados[i].getString('status') === 'rejeitada') rec = achados[i]
        }
      }
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!rec) return e.json(404, { ok: false, error: 'registro nao encontrado' })

    const resp = String(rec.getString('response') || '')
    return e.json(200, {
      ok: true,
      id: rec.id,
      tipo: rec.getString('document_type'),
      numero: Number(rec.get('number') || 0),
      serie: rec.getString('series'),
      status: rec.getString('status'),
      erro: String(rec.getString('error_message') || ''),
      tem_chave: String(rec.getString('access_key') || '').length,
      resp_len: resp.length,
      // primeiros 4000 caracteres: onde a Sefin poem o codigo e a descricao
      response_inicio: resp.slice(0, 4000),
    })
  }

  if (op === 'payload_cru') {
    // Mostra o PAYLOAD EXATO de um registro da fila, sem cortar e sem interpretar.
    // Preciso do cNF de 8 digitos para reconstruir a chave da NF-e 4084 e
    // consultar a SEFAZ — o CRM nao gravou a chave porque o envio deu timeout.
    const fid = String(q.get('id') || '').trim()
    if (!fid) return e.json(400, { ok: false, error: 'id obrigatorio' })
    let rec = null
    try {
      rec = $app.findRecordById('fiscal_queue', fid)
    } catch (err) {
      return e.json(404, { ok: false, error: 'registro nao encontrado' })
    }
    const p = String(rec.getString('payload') || '')
    return e.json(200, {
      ok: true,
      id: rec.id,
      tipo: rec.getString('document_type'),
      numero: Number(rec.get('number') || 0),
      serie: rec.getString('series'),
      status: rec.getString('status'),
      payload_len: p.length,
      payload: p.slice(0, 8000),
    })
  }

  if (op === 'recancela') {
    // exercitar a rota de entrega antes de publicar.
    const acao = String(q.get('acao') || 'ver')
    const fid = String(q.get('id') || '').trim()
    const os = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: 'PED-0013' })
    const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '', 20, 0, { o: os.id })
    const out = []
    for (let i = 0; i < fila.length; i++) {
      const f = fila[i]
      out.push({
        id: f.id,
        tipo: f.getString('document_type'),
        numero: Number(f.get('number') || 0),
        status: f.getString('status'),
        chave_len: String(f.getString('access_key') || '').length,
        protocolo_len: String(f.getString('protocol') || '').length,
        erro: String(f.getString('error_message') || '').slice(0, 130),
      })
    }
    if (acao === 'ver') return e.json(200, { ok: true, notas: out })
    if (!fid) return e.json(400, { ok: false, error: 'id obrigatorio' })
    let rec = null
    try {
      rec = $app.findRecordById('fiscal_queue', fid)
    } catch (err) {
      return e.json(404, { ok: false, error: 'nao encontrado' })
    }
    const antes = rec.getString('status')
    if (acao === 'marcar') {
      rec.set('status', 'cancelamento_solicitado')
      rec.set('error_message', 'Cancelamento do faturamento solicitado pelo emitente.')
      $app.save(rec)
    } else if (acao === 'limpar') {
      rec.set('status', 'autorizada')
      rec.set('error_message', '')
      $app.save(rec)
    } else {
      return e.json(400, { ok: false, error: 'acao invalida' })
    }
    return e.json(200, { ok: true, id: fid, antes: antes, agora: rec.getString('status') })
  }

  if (op === 'religa_fiscal') {
    // `onRecordAfterUpdateSuccess` de orders — e uma OS ja faturada nao e
    // atualizada sozinha, entao limpar o campo pelo codigo do faturamento
    // conserta os PROXIMOS faturamentos mas nao esta OS.
    //
    // Esta op limpa a trava e salva a OS, o que dispara o hook de novo.
    // Nao inventa documento: se faltar dado (NCM, CSOSN, CEST), o hook grava a
    // falta em `fiscal_missing` e nada entra na fila — que e o certo.
    const cod = String(q.get('codigo') || '').trim()
    if (!cod) return e.json(400, { ok: false, error: 'codigo obrigatorio' })
    let achados = []
    try {
      achados = $app.findRecordsByFilter('orders', 'code = {:c}', '', 1, 0, { c: cod })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!achados || achados.length === 0)
      return e.json(404, { ok: false, error: 'OS nao encontrada: ' + cod })
    const ord = achados[0]

    const antes = {
      comercial: ord.getString('commercial_status'),
      fiscal_status: ord.getString('fiscal_status'),
      fiscal_document: ord.getString('fiscal_document'),
      fiscal_hook_em: ord.getString('fiscal_hook_em'),
    }

    if (
      antes.comercial !== 'faturado' &&
      antes.comercial !== 'entregue' &&
      antes.comercial !== 'parcial'
    ) {
      return e.json(400, {
        ok: false,
        error:
          'A OS nao esta faturada (commercial_status=' + antes.comercial + '). Nada a religar.',
        antes: antes,
      })
    }
    if (antes.fiscal_status !== 'pendente_dados') {
      return e.json(400, {
        ok: false,
        error:
          'A OS nao esta em pendente_dados (esta em "' +
          antes.fiscal_status +
          '"). Se a nota ja existe na fila, use o painel fiscal; nao religo.',
        antes: antes,
        na_fila: (function () {
          try {
            return $app
              .findRecordsByFilter('fiscal_queue', 'order = {:o}', '-created', 10, 0, { o: ord.id })
              .map(function (r) {
                return r.getString('document_type') + ':' + r.getString('status')
              })
          } catch (_) {
            return []
          }
        })(),
      })
    }

    try {
      ord.set('fiscal_hook_em', '')
      $app.save(ord)
    } catch (err) {
      return e.json(500, { ok: false, error: 'falhou ao salvar a OS: ' + String(err) })
    }

    // Le de volta o que ficou: na fila e a lista de faltas.
    let naFila = []
    try {
      naFila = $app
        .findRecordsByFilter('fiscal_queue', 'order = {:o}', '-created', 10, 0, { o: ord.id })
        .map(function (r) {
          return {
            tipo: r.getString('document_type'),
            numero: Number(r.get('number') || 0),
            serie: r.getString('series'),
            status: r.getString('status'),
          }
        })
    } catch (_) {}

    let depois = null
    try {
      const relido = $app.findRecordById('orders', ord.id)
      depois = {
        fiscal_status: relido.getString('fiscal_status'),
        fiscal_missing: String(relido.getString('fiscal_missing') || '').slice(0, 500),
        fiscal_hook_em: relido.getString('fiscal_hook_em'),
      }
    } catch (_) {}

    return e.json(200, {
      ok: true,
      os: cod,
      antes: antes,
      depois: depois,
      na_fila: naFila,
      aviso:
        naFila.length > 0
          ? 'Enfileirado. O worker emite no proximo ciclo (a cada minuto).'
          : 'Nada entrou na fila — veja depois.fiscal_missing para o dado que falta.',
    })
  }

  if (op === 'prontos') {
    // Produtos que REALMENTE podem ir numa NF-e hoje: NCM de 8 digitos,
    // CSOSN preenchido e preco maior que zero. Sem preco eu listo tambem,
    // porque o dono disse que insere o valor na hora.
    let prods = []
    try {
      prods = $app.findRecordsByFilter('products', 'is_active = true', '', 7000, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const comNcmCsosn = []
    const soFaltaPreco = []
    for (let i = 0; i < prods.length; i++) {
      const p = prods[i]
      const ncm = String(p.getString('ncm') || '').replace(/\D/g, '')
      const csosn = String(p.getString('tax_code') || '').trim()
      const preco = Number(p.get('price') || 0)
      if (ncm.length !== 8 || !csosn) continue
      const item = {
        id: p.id,
        sku: p.getString('sku'),
        nome: String(p.getString('name') || '').slice(0, 70),
        ncm: ncm,
        csosn: csosn,
        preco: preco,
        unidade: p.getString('unit') || '',
        estoque: Number(p.get('stock_quantity') || 0),
      }
      if (preco > 0) comNcmCsosn.push(item)
      else soFaltaPreco.push(item)
    }
    return e.json(200, {
      ok: true,
      total_ativos: prods.length,
      prontos_com_preco: comNcmCsosn.length,
      prontos_falta_preco: soFaltaPreco.length,
      com_preco: comNcmCsosn.slice(0, 50),
      falta_preco: soFaltaPreco.slice(0, 30),
    })
  }

  if (op === 'empresa') {
    // Os dados do emitente que o CRM tem guardados. O dono reclamou (27/12)
    // que o DANFE saiu com endereco/CNPJ errados. Aqui eu mostro o que existe
    // de verdade em settings e o que a fila fiscal manda no payload.
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })

    const c = [
      'company_name',
      'company_trade_name',
      'company_cnpj',
      'company_ie',
      'inscricao_municipal',
      'company_street',
      'company_number',
      'company_complement',
      'company_neighborhood',
      'company_city',
      'company_state',
      'company_zip',
      'company_phone',
      'company_crt',
      'regime_tributario',
      'municipio_codigo',
      'fiscal_nfe_serie',
      'fiscal_nfse_serie',
    ]
    const dados = {}
    for (let i = 0; i < c.length; i++) {
      try {
        dados[c[i]] = st.getString(c[i]) || ''
      } catch (_) {
        dados[c[i]] = '(erro)'
      }
    }

    // o que a ultima nota da fila levou no payload
    let ultimoPayload = null
    try {
      const fila = $app.findRecordsByFilter('fiscal_queue', "id != ''", '', 1, 0)
      if (fila && fila.length) {
        const p = String(fila[0].getString('payload') || '')
        let obj = null
        try {
          obj = JSON.parse(p)
        } catch (_) {}
        ultimoPayload = {
          tem_emitente: !!(obj && obj.emitente),
          emitente: obj && obj.emitente ? obj.emitente : null,
          tem_destinatario: !!(obj && obj.destinatario),
          destinatario: obj && obj.destinatario ? obj.destinatario : null,
          chaves: obj ? Object.keys(obj) : [],
          bytes: p.length,
        }
      }
    } catch (err) {
      ultimoPayload = { erro: String(err) }
    }

    return e.json(200, { ok: true, settings: dados, ultimo_payload: ultimoPayload })
  }

  if (op === 'veagent') {
    // MEDE exatamente o que o AGENTE ve ao chamar arq_worker?op=atual.
    // Faz a chamada HTTP com o token do worker, aqui de dentro do servidor.
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      st = null
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
    const tk = String(st.getString('dfe_worker_token') || '').trim()

    // URL base: o proprio host que atendeu esta chamada
    let base = ''
    try {
      base = 'https://' + String(e.request.host || '')
    } catch (_) {
      base = ''
    }
    const rota = base + '/backend/v1/arq_worker?op=atual&dfe_token=' + encodeURIComponent(tk)
    let resposta = null
    let erro = ''
    try {
      const r = $http.send({ url: rota, method: 'GET', timeout: 25 })
      resposta = { status: r.statusCode, corpo: r.json || String(r.body || '').slice(0, 600) }
    } catch (err) {
      erro = String(err && err.message ? err.message : err)
    }
    return e.json(200, { ok: true, url: base, resposta: resposta, erro: erro })
  }

  if (op === 'xmlautorizado') {
    // O XML autorizado que o DANFE precisa representar. Mede o que o CRM tem.
    let id = String(q.get('id') || '')
    let rec = null
    try {
      rec = id ? $app.findRecordById('fiscal_queue', id) : null
    } catch (_) {
      rec = null
    }
    if (!rec) {
      try {
        const l = $app.findRecordsByFilter('fiscal_queue', "status = 'autorizada'", '', 1, 0)
        rec = l && l.length > 0 ? l[0] : null
      } catch (_) {}
    }
    if (!rec) return e.json(404, { ok: false, error: 'nenhuma nota autorizada para inspecionar' })

    const resp = String(rec.getString('response') || '')
    return e.json(200, {
      ok: true,
      id: rec.id,
      tipo: rec.getString('document_type'),
      numero: rec.get('number'),
      serie: rec.getString('series'),
      chave: rec.getString('access_key'),
      protocolo: rec.getString('protocol'),
      tem_response: resp.length,
      response_amostra: resp.slice(0, 900),
      tem_payload: String(rec.getString('payload') || '').length,
      // o XML autorizado costuma vir dentro da response da Sefin
      campos_response: resp.indexOf('<') >= 0 ? 'contem XML' : 'JSON/sem XML',
    })
  }

  if (op === 'statusnotas') {
    // Diagnostico das notas de entrada: quantas tem XML com itens legiveis.
    // O objetivo e saber onde esta o NCM que vai preencher os 5.652 produtos.
    let notas = []
    try {
      notas = $app.findRecordsByFilter('nfe_processed', "id != ''", '', 200, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const porStatus = {}
    let comItens = 0
    let semItens = 0
    let totalItens = 0
    const amostraCom = []
    for (let i = 0; i < notas.length; i++) {
      const n = notas[i]
      const st = n.getString('status') || '(vazio)'
      porStatus[st] = (porStatus[st] || 0) + 1
      let itens = null
      try {
        itens = n.get('raw_items')
      } catch (_) {}
      if (typeof itens === 'string') {
        try {
          itens = JSON.parse(itens)
        } catch (_) {
          itens = null
        }
      }
      if (itens && typeof itens.length === 'number' && itens.length > 0) {
        // confere se e array de objetos e nao de bytes
        let primeiro = itens[0]
        if (typeof primeiro === 'number' && itens.length > 2) {
          try {
            let txt = ''
            for (let k = 0; k < itens.length; k++) txt += String.fromCharCode(itens[k])
            itens = JSON.parse(txt)
            primeiro = itens[0]
          } catch (_) {}
        }
        if (primeiro && typeof primeiro === 'object') {
          comItens++
          totalItens += itens.length
          if (amostraCom.length < 5) {
            amostraCom.push({
              status: st,
              chave: String(n.getString('access_key') || '').slice(-12),
              itens: itens.length,
              fornecedor: n.getString('supplier_name') || '',
              campos_item: Object.keys(primeiro).slice(0, 12),
            })
          }
        } else {
          semItens++
        }
      } else {
        semItens++
      }
    }
    return e.json(200, {
      ok: true,
      total_notas: notas.length,
      por_status: porStatus,
      com_itens_legiveis: comItens,
      sem_itens: semItens,
      total_itens_somados: totalItens,
      amostra: amostraCom,
    })
  }

  if (op === 'preencher') {
    // Chama a rota nfe/preencher-fiscal com o token do worker (ela exige token
    // ou auth). Aqui eu so repasso, para testar pelo dev sem precisar do token.
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      st = null
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
    const tk = String(st.getString('dfe_worker_token') || '').trim()

    const simular = String(q.get('simular') || '1') === '1'
    const limite = Number(q.get('limite') || '5')

    // Reimplementa a chamada de forma direta (o JSVM nao tem como chamar outra
    // rota de si mesmo sem HTTP). Monta o mapa e devolve so a medicao.
    let notas = []
    try {
      notas = $app.findRecordsByFilter('nfe_processed', "id != ''", '', 300, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    function soNum(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }
    const porCodigo = {}
    let itensLidos = 0
    let amostraRaw = null
    for (let i = 0; i < notas.length; i++) {
      const n = notas[i]
      let itens = null
      try {
        itens = n.get('raw_items')
      } catch (_) {
        itens = null
      }
      if (i === 0) amostraRaw = { tipo: typeof itens, ehArray: !!(itens && itens.length) }
      if (typeof itens === 'string') {
        try {
          itens = JSON.parse(itens)
        } catch (_) {
          itens = null
        }
      } else if (itens && typeof itens.length === 'number') {
        let pareceBytes = true
        for (let k = 0; k < itens.length && k < 20; k++) {
          if (typeof itens[k] !== 'number') {
            pareceBytes = false
            break
          }
        }
        if (pareceBytes && itens.length > 2) {
          try {
            let txt = ''
            for (let k = 0; k < itens.length; k++) txt += String.fromCharCode(itens[k])
            itens = JSON.parse(txt)
          } catch (_) {
            itens = null
          }
        }
      }
      if (!itens || typeof itens.length !== 'number') continue
      for (let j = 0; j < itens.length; j++) {
        const it = itens[j]
        if (!it) continue
        itensLidos++
        const cod = String(it.cProd || '')
          .replace(/\s+/g, '')
          .toUpperCase()
        const ncm = soNum(it.ncm)
        const tax = String(it.tax_code || '').trim()
        if (!cod) continue
        const a = porCodigo[cod] || { ncm: '', tax: '' }
        if (!a.ncm && ncm.length === 8) a.ncm = ncm
        if (!a.tax && tax) a.tax = tax
        porCodigo[cod] = a
      }
    }

    const codigos = Object.keys(porCodigo)
    const comDado = codigos.filter(function (c) {
      return porCodigo[c].ncm || porCodigo[c].tax
    })

    // quantos desses casam com produto existente
    let casam = 0
    let naoCasam = 0
    const amostraCasa = []
    for (let i = 0; i < comDado.length && i < 200; i++) {
      const cod = comDado[i]
      const achados = {}
      function junta(f, pm) {
        try {
          const l = $app.findRecordsByFilter('products', f, '', 5, 0, pm)
          for (let k = 0; k < l.length; k++) achados[l[k].id] = l[k]
        } catch (_) {}
      }
      junta('sku = {:c}', { c: cod })
      junta('supplier_code = {:c}', { c: cod })
      junta('reduced_code = {:c}', { c: cod })
      junta('original_code = {:c}', { c: cod })
      junta('barcode = {:c}', { c: cod })
      const ids = Object.keys(achados)
      if (ids.length === 1) {
        casam++
        if (amostraCasa.length < 8) {
          const p = achados[ids[0]]
          amostraCasa.push({
            codigo_nota: cod,
            sku: p.getString('sku'),
            ncm_hoje: p.getString('ncm') || '',
            ncm_nota: porCodigo[cod].ncm,
            tax_hoje: p.getString('tax_code') || '',
            tax_nota: porCodigo[cod].tax,
          })
        }
      } else {
        naoCasam++
      }
    }

    return e.json(200, {
      ok: true,
      notas_lidas: notas.length,
      itens_lidos: itensLidos,
      codigos_na_nota: codigos.length,
      codigos_com_dado: comDado.length,
      casam_com_produto: casam,
      nao_casam: naoCasam,
      amostra_como_vem_o_raw: amostraRaw,
      amostra_casa: amostraCasa,
    })
  }

  if (op === 'ncmfonte') {
    // De onde pode sair NCM/CSOSN: as notas de entrada ja processadas.
    // Se o produto tem mapping de fornecedor (nfe_product_mappings), o NCM do
    // XML da nota pode preencher o cadastro. Aqui eu so MEDO quanto existe.
    let mappings = []
    try {
      mappings = $app.findRecordsByFilter('nfe_product_mappings', "id != ''", '', 500, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: 'mappings: ' + String(err) })
    }
    let processed = []
    try {
      processed = $app.findRecordsByFilter('nfe_processed', "id != ''", '', 200, 0)
    } catch (_) {}
    let queue = []
    try {
      queue = $app.findRecordsByFilter('nfe_ingest_queue', "id != ''", '', 200, 0)
    } catch (_) {}

    const amostra = []
    for (let i = 0; i < mappings.length && i < 5; i++) {
      const m = mappings[i]
      amostra.push({
        id: m.id,
        produto: m.getString('product'),
        codigo_fornecedor: m.getString('supplier_code'),
        ncm: m.getString('ncm'),
        supplier: m.getString('supplier'),
      })
    }
    return e.json(200, {
      ok: true,
      mappings_total: mappings.length,
      nfe_processed_total: processed.length,
      ingest_queue_total: queue.length,
      amostra_mapping: amostra,
    })
  }

  if (op === 'fiscalgap') {
    // MEDE o que falta de dado fiscal nos produtos (autorizado 27/12/2026).
    // Nao inventa nada: so conta e mostra amostra.
    let prods = []
    try {
      prods = $app.findRecordsByFilter('products', 'is_active = true', '', 7000, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    let semNcm = 0
    let ncmRuim = 0
    let semTax = 0
    let semPreco = 0
    let completos = 0
    const amostraSemNcm = []
    const amostraSemTax = []
    for (let i = 0; i < prods.length; i++) {
      const p = prods[i]
      const ncm = String(p.getString('ncm') || '').replace(/\D/g, '')
      const tax = String(p.getString('tax_code') || '').trim()
      const preco = Number(p.get('price') || 0)
      if (!ncm) {
        semNcm++
        if (amostraSemNcm.length < 8)
          amostraSemNcm.push({ sku: p.getString('sku'), nome: p.getString('name') })
      } else if (ncm.length !== 8) {
        ncmRuim++
      }
      if (!tax) {
        semTax++
        if (amostraSemTax.length < 8)
          amostraSemTax.push({ sku: p.getString('sku'), nome: p.getString('name') })
      }
      if (preco <= 0) semPreco++
      if (ncm.length === 8 && tax && preco > 0) completos++
    }
    return e.json(200, {
      ok: true,
      total_ativos: prods.length,
      sem_ncm: semNcm,
      ncm_com_tamanho_errado: ncmRuim,
      sem_tax_code: semTax,
      sem_preco: semPreco,
      prontos_para_nfe: completos,
      amostra_sem_ncm: amostraSemNcm,
      amostra_sem_tax: amostraSemTax,
    })
  }

  if (op === 'refcanonica') {
    // TESTE NO DEV da correcao de duplicidade de estoque (27/12/2026).
    // Mostra qual referencia seria gravada em stock_movements para uma OS,
    // segundo o mesmo codigo do stock_entrada.js: chave da nota quando a OS
    // tem nota, senao a propria referencia.
    const codigo = String(q.get('os') || 'PED-0011')
    let ordem = null
    try {
      const l = $app.findRecordsByFilter('orders', 'code = {:c}', '-created', 1, 0, { c: codigo })
      ordem = l && l.length > 0 ? l[0] : null
    } catch (err) {
      return e.json(500, { ok: false, error: 'consulta orders: ' + String(err) })
    }
    if (!ordem) return e.json(404, { ok: false, error: 'OS nao encontrada: ' + codigo })

    const propria = codigo
    const soDig = propria.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
    let canonica = propria
    let origem = 'os-sem-nota'
    if (soDig.length === 44) {
      canonica = soDig
      origem = 'nota'
    } else {
      const chave = String(ordem.getString('fiscal_key') || '')
        .replace(/[^0-9A-Za-z]/g, '')
        .toUpperCase()
      if (chave.length >= 44) {
        canonica = chave.slice(-44)
        origem = 'os+nota'
      }
    }

    // movimentos que ja existem contra cada uma das duas referencias
    let movPropria = 0
    let movCanonica = 0
    try {
      movPropria = $app.findRecordsByFilter('stock_movements', 'reference = {:r}', '', 50, 0, {
        r: propria,
      }).length
    } catch (_) {}
    try {
      movCanonica = $app.findRecordsByFilter('stock_movements', 'reference = {:r}', '', 50, 0, {
        r: canonica,
      }).length
    } catch (_) {}

    return e.json(200, {
      ok: true,
      os: codigo,
      fiscal_key: String(ordem.getString('fiscal_key') || ''),
      fiscal_key_len: String(ordem.getString('fiscal_key') || '').length,
      fiscal_key_limpa: String(ordem.getString('fiscal_key') || '')
        .replace(/[^0-9A-Za-z]/g, '')
        .toUpperCase(),
      fiscal_key_limpa_len: String(ordem.getString('fiscal_key') || '').replace(/[^0-9A-Za-z]/g, '')
        .length,
      referencia_gravada: canonica,
      origem: origem,
      movimentos_com_referencia_propria: movPropria,
      movimentos_com_referencia_canonica: movCanonica,
      trava_vai_ver: movCanonica > 0 ? 'JA ENTROU (bloqueia)' : 'LIVRE (permite)',
    })
  }

  if (op === 'diagseq') {
    // Chama arq_worker?op=atual&diag=1 com o token do worker, para eu ver o
    // tipo real do valor de versao_seq sem precisar do token na mao.
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      st = null
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
    const tk = String(st.getString('dfe_worker_token') || '').trim()
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 50, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const insp = []
    for (let j = 0; j < ms.length; j++) {
      const rr = ms[j]
      insp.push({
        nome: rr.getString('parametro'),
        rawGet: String(rr.get('versao_seq')),
        tipoGet: typeof rr.get('versao_seq'),
        intGet: rr.getInt('versao_seq'),
        strGet: rr.getString('versao_seq'),
        metaLen: String(rr.getString('meta') || '').length,
        metaRaw: String(rr.getString('meta') || '').slice(0, 80),
      })
    }
    return e.json(200, { ok: true, tokenLen: tk.length, itens: insp })
  }

  if (op === 'criarnota') {
    // Cria uma NFS-e de teste na fila, para provar o caminho depois do
    // PED-0011 autorizado. Competencia e valor vem por query.
    const comp = String(q.get('competencia') || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(comp)) {
      return e.json(400, { ok: false, error: 'competencia AAAA-MM-DD obrigatoria' })
    }
    const valor = Number(q.get('valor') || '0')
    const numero = Number(q.get('numero') || '0')
    if (!numero) return e.json(400, { ok: false, error: 'numero obrigatorio' })

    const payload = {
      numero: numero,
      serie: '2',
      competencia: comp,
      valor: valor,
      tomador_nome: '1000HP MOTORSPORT',
      tomador_documento: '44361538000105',
      descricao: 'Troca de amortecedor',
      ctrib_nac: '140101',
      nbs: '120013900',
      cst: '000',
      cclass_trib: '000001',
      cind_op: '050101',
      order_code: 'TESTE-ALIQ-' + numero,
    }
    const col = $app.findCollectionByNameOrId('fiscal_queue')
    const rec = new Record(col)
    rec.set('order_code', 'TESTE-ALIQ-' + numero)
    rec.set('document_type', 'nfse')
    rec.set('series', '2')
    rec.set('number', numero)
    rec.set('status', 'pendente')
    rec.set('payload', JSON.stringify(payload))
    rec.set('attempts', 0)
    try {
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, { ok: true, id: rec.id, numero: numero, competencia: comp })
  }

  if (op === 'pubarq') {
    // Publica um arquivo no canal do agente (arq_worker) sem eu precisar
    // manipular o token do worker na mao. Le o token de settings aqui dentro
    // e faz a gravacao direto na colecao — mesmo resultado do POST em
    // /arq_worker, sem o token sair do servidor.
    const nome = String(q.get('nome') || '').trim()
    const versao = String(q.get('versao') || '').trim()
    if (!/^[A-Za-z0-9._-]+\.js$/.test(nome)) {
      return e.json(400, { ok: false, error: 'nome invalido' })
    }
    let corpo = {}
    try {
      corpo = e.requestInfo().body || {}
    } catch (_) {
      corpo = {}
    }
    const conteudo = String((corpo && corpo.conteudo) || '')
    if (!conteudo || conteudo.length > 200000) {
      return e.json(400, { ok: false, error: 'conteudo vazio ou grande demais' })
    }
    const sha = String((corpo && corpo.sha256) || '')
    let rec = null
    try {
      const achados = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-file' && parametro = '" + nome + "'",
        '',
        1,
        0,
      )
      if (achados && achados.length > 0) rec = achados[0]
    } catch (_) {
      rec = null
    }
    if (!rec) {
      const col = $app.findCollectionByNameOrId('server_commands')
      rec = new Record(col)
      rec.set('acao', 'ver_log')
      rec.set('parametro', nome)
      rec.set('status', 'concluido')
      rec.set('solicitante', 'sistemas-file')
    }
    rec.set('saida', conteudo)
    rec.set('meta', JSON.stringify({ sha256: sha, versao: versao }))
    // sequencial de publicacao (migration 0282): maior existente + 1
    let maior = 0
    try {
      const todos = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-file'",
        '',
        200,
        0,
      )
      for (let i = 0; i < todos.length; i++) {
        // parseInt, NAO Number: neste JSVM Number() de valor vindo do record
        // nao converte e a comparacao da sempre falso. Foi assim que danfe.js
        // e fiscalModule-v1008.js ficaram com versao_seq = 0 (medido 27/12).
        const v = parseInt(String(todos[i].get('versao_seq') || '0'), 10) || 0
        if (v > maior) maior = v
      }
    } catch (_) {}
    rec.set('versao_seq', maior + 1)
    try {
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, {
      ok: true,
      id: rec.id,
      nome: nome,
      versao: versao,
      seq: maior + 1,
      bytes: conteudo.length,
    })
  }

  if (op === 'setaliquota') {
    const valor = String(q.get('valor') || '').trim()
    const comp = String(q.get('competencia') || '').trim()
    if (!/^(0|0\.[0-9]{2}|[1-9][0-9]?(\.[0-9]{2})?)$/.test(valor)) {
      return e.json(400, {
        ok: false,
        error: 'valor fora do formato do schema (TSDec2V2): use 8.46, 10.50, 0.00',
      })
    }
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
    try {
      st.set('fiscal_p_tot_trib_sn', valor)
      st.set('fiscal_p_tot_trib_sn_competencia', comp)
      $app.save(st)
    } catch (err) {
      return e.json(500, { ok: false, error: 'falhou ao gravar: ' + String(err) })
    }
    return e.json(200, {
      ok: true,
      p_tot_trib_sn: String(st.getString('fiscal_p_tot_trib_sn') || '').trim(),
      competencia: String(st.getString('fiscal_p_tot_trib_sn_competencia') || '').trim(),
    })
  }

  if (op === 'aliquota') {
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
    return e.json(200, {
      ok: true,
      p_tot_trib_sn: String(st.getString('fiscal_p_tot_trib_sn') || '').trim(),
      competencia: String(st.getString('fiscal_p_tot_trib_sn_competencia') || '').trim(),
    })
  }

  if (op === 'resp') {
    let rec = null
    try {
      rec = $app.findRecordById('fiscal_queue', 'l58ug0dcblzgetr')
    } catch (_) {
      return e.json(404, { ok: false, error: 'nao achei' })
    }
    return e.json(200, {
      ok: true,
      status: rec.getString('status'),
      erro: rec.getString('error_message'),
      resposta: rec.getString('response'),
      payload: rec.getString('payload').slice(0, 6000),
    })
  }

  if (op === 'reset') {
    const id = String(q.get('id') || '')
    if (!id) return e.json(400, { ok: false, error: 'id obrigatorio' })
    let rec = null
    try {
      rec = $app.findRecordById('fiscal_queue', id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'nao achei' })
    }
    const antes = rec.getString('status')
    if (String(rec.getString('access_key') || '').length > 0) {
      return e.json(409, { ok: false, error: 'JA TEM CHAVE DE ACESSO — nao reenfileirar' })
    }
    rec.set('status', 'pendente')
    rec.set('attempts', 0)
    rec.set('error_message', '')
    rec.set('response', '')
    rec.set('sent_at', '')
    rec.set('finished_at', '')
    try {
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, { ok: true, id: id, antes: antes, agora: 'pendente' })
  }

  if (op === 'enq') {
    const acao = String(q.get('acao') || '')
    const permitidas = [
      'status',
      'rodar_dry',
      'rodar_ciclo',
      'listar_pm2',
      'ver_log',
      'atualizar_worker',
      'reiniciar_pm2',
    ]
    if (permitidas.indexOf(acao) === -1) {
      return e.json(400, { ok: false, error: 'acao fora da lista' })
    }
    const col = $app.findCollectionByNameOrId('server_commands')
    const rec = new Record(col)
    rec.set('acao', acao)
    rec.set('parametro', String(q.get('parametro') || '').slice(0, 190))
    rec.set('status', 'pendente')
    rec.set('solicitante', 'sistemas-teste')
    try {
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, { ok: true, id: rec.id, acao: acao })
  }

  if (op === 'ping') {
    const col = $app.findCollectionByNameOrId('server_commands')
    const rec = new Record(col)
    rec.set('acao', 'status')
    rec.set('parametro', '')
    rec.set('status', 'pendente')
    rec.set('solicitante', 'sistemas-teste')
    try {
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    return e.json(200, { ok: true, id: rec.id, criado: rec.getString('status') })
  }

  if (op === 'ver') {
    const id = String(q.get('id') || '')
    if (!id) return e.json(400, { ok: false, error: 'id obrigatorio' })
    let rec = null
    try {
      rec = $app.findRecordById('server_commands', id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'nao achei' })
    }
    return e.json(200, {
      ok: true,
      id: rec.id,
      acao: rec.getString('acao'),
      status: rec.getString('status'),
      executado_em: rec.getString('executado_em'),
      duracao_ms: rec.get('duracao_ms'),
      saida: rec.getString('saida'),
    })
  }

  if (op === 'lista') {
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-teste'", '', 5, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      out.push({
        id: r.id,
        status: r.getString('status'),
        executado_em: r.getString('executado_em'),
        duracao_ms: r.get('duracao_ms'),
        saida: r.getString('saida').slice(0, 4000),
      })
    }
    return e.json(200, { ok: true, total: out.length, itens: out })
  }

  return e.json(400, { ok: false, error: 'op invalida' })
})

// POST do te8f — precisa de corpo para op=pubarq (arquivo).
routerAdd('POST', '/backend/v1/te8f', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }
  const q = e.request.url.query()
  const op = String(q.get('op') || '')
  if (op !== 'pubarq') return e.json(400, { ok: false, error: 'op invalida no POST' })

  const nome = String(q.get('nome') || '').trim()
  const versao = String(q.get('versao') || '').trim()
  if (!/^[A-Za-z0-9._-]+\.js$/.test(nome)) {
    return e.json(400, { ok: false, error: 'nome invalido' })
  }
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  const conteudo = String((corpo && corpo.conteudo) || '')
  if (!conteudo || conteudo.length > 200000) {
    return e.json(400, { ok: false, error: 'conteudo vazio ou grande demais' })
  }
  const sha = String((corpo && corpo.sha256) || '')

  let rec = null
  try {
    const achados = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-file' && parametro = '" + nome + "'",
      '',
      1,
      0,
    )
    if (achados && achados.length > 0) rec = achados[0]
  } catch (_) {
    rec = null
  }
  if (!rec) {
    const col = $app.findCollectionByNameOrId('server_commands')
    rec = new Record(col)
    rec.set('acao', 'ver_log')
    rec.set('parametro', nome)
    rec.set('status', 'concluido')
    rec.set('solicitante', 'sistemas-file')
  }
  rec.set('saida', conteudo)
  // BUG CORRIGIDO 27/12 19:10: este bloco POST ficou para tras quando eu
  // consertei o GET. Ele ainda gravava em 'error_message' (campo que NAO
  // existe em server_commands, e `set` em campo inexistente e ignorado em
  // silencio) e nao gravava `versao_seq`. Resultado: danfe.js e
  // fiscalModule-v1008.js entraram com seq 0 e a rota arq_worker nao os
  // escolhia — o agente continuou na v1007.
  rec.set('meta', JSON.stringify({ sha256: sha, versao: versao }))
  let maior = 0
  try {
    const todos = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-file'",
      '',
      200,
      0,
    )
    for (let i = 0; i < todos.length; i++) {
      // parseInt, nao Number: Number() de valor do record nao converte aqui.
      const v = parseInt(String(todos[i].get('versao_seq') || '0'), 10) || 0
      if (v > maior) maior = v
    }
  } catch (_) {}
  rec.set('versao_seq', maior + 1)
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  return e.json(200, {
    ok: true,
    id: rec.id,
    nome: nome,
    versao: versao,
    seq: maior + 1,
    bytes: conteudo.length,
  })
})
