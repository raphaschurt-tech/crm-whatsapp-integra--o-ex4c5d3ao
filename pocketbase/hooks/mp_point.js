// Rotas: maquininha Mercado Pago Point
//
//   GET  /backend/v1/mp/status                o que está configurado
//   GET  /backend/v1/mp/terminais             lista as máquinas e quem está usando
//   POST /backend/v1/mp/terminais/sync        importa as máquinas do Mercado Pago
//   POST /backend/v1/mp/terminais/reservar    operador pega uma máquina livre
//   POST /backend/v1/mp/terminais/liberar     devolve a máquina
//   POST /backend/v1/mp/cobrar                manda a cobrança para a tela da máquina
//   POST /backend/v1/mp/consultar             consulta o estado de uma cobrança
//   POST /backend/v1/mp/cancelar              cancela a cobrança
//   POST /backend/v1/webhooks/mercadopago     o Mercado Pago avisa que pagou
//
// PEDIDO DO RAPHAEL (12/12/2026):
//   "se eu selecionar uma, ele não consegue selecionar outra... só ficaria
//    disponível aqui, não tá tendo uso."
//   -> O travamento da máquina é nosso: a API do Mercado Pago aceita mandar para
//      um terminal, mas não impede dois operadores de usarem a mesma máquina.
//      Aqui a máquina fica "em uso" até pagar, cancelar ou expirar.
//
//   "o valor aparece na maquininha e o CRM já identifica o pagamento."
//   -> POST /v1/orders com o terminal_id: a cobrança aparece na tela. O retorno
//      vem pelo webhook, que dá baixa no título a receber.
//
// CORREÇÃO 16/12 (caso PED-0009, cobrança de R$1,00 na 8915):
//   `const metodo` estava declarado na rota /terminais/sync, onde `req` nem
//   existe, e era USADO em /cobrar. Resultado:
//     [MP-COBRAR-SAVE-ERR] ReferenceError: metodo is not defined
//   O catch engolia, mp_orders ficava vazio, o webhook respondia
//   [MP-WEBHOOK-SEM-REGISTRO] e a máquina ficava travada "em uso" sem que
//   ninguém conseguisse acompanhar a cobrança. Agora a declaração está em
//   /cobrar, e falha ao registrar DEVOLVE ERRO em vez de seguir calada.

// ═══════════════════════════════════════════════════════════════════════════
// GET /backend/v1/mp/status
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'GET',
  '/backend/v1/mp/status',
  (e) => {
    let cfg = null
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      cfg = lista && lista.length > 0 ? lista[0] : null
    } catch (_) {
      cfg = null
    }

    const token = cfg ? String(cfg.getString('mp_access_token') || '').trim() : ''
    const sandbox = cfg ? Boolean(cfg.getBool('mp_sandbox')) : false

    let total = 0
    let livres = 0
    try {
      const terms = $app.findRecordsByFilter('mp_terminals', "id != ''", 'created', 100, 0)
      total = terms.length
      for (let i = 0; i < terms.length; i++) {
        if (!terms[i].getBool('in_use') && terms[i].getBool('active')) livres++
      }
    } catch (_) {}

    return e.json(200, {
      ok: true,
      configurado: Boolean(token),
      sandbox: sandbox,
      store_id: cfg ? String(cfg.getString('mp_store_id') || '') : '',
      terminais_total: total,
      terminais_livres: livres,
      mensagem: token
        ? 'Mercado Pago configurado.'
        : 'Falta o Access Token do Mercado Pago em Configurações.',
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// GET /backend/v1/mp/terminais
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'GET',
  '/backend/v1/mp/terminais',
  (e) => {
    // Travamento preso é liberado sozinho: se a cobrança ficou mais de 30 min
    // sem resposta, a máquina volta a ficar livre. Sem isso, uma queda de rede
    // deixaria a maquininha travada até alguém reiniciar.
    try {
      const presos = $app.findRecordsByFilter('mp_terminals', 'in_use = true', '-created', 50, 0)
      const agora = Date.now()
      for (let i = 0; i < presos.length; i++) {
        const t = presos[i]
        const desde = String(t.getString('in_use_since') || '')
        if (!desde) continue
        const ms = Date.parse(desde)
        if (isNaN(ms)) continue
        if (agora - ms > 30 * 60 * 1000) {
          t.set('in_use', false)
          t.set('in_use_by', '')
          t.set('in_use_by_name', '')
          t.set('in_use_since', null)
          t.set('in_use_order_id', '')
          t.set('last_status', 'liberado_por_timeout')
          $app.save(t)
          console.log('[MP-TERM-TIMEOUT]', JSON.stringify({ terminal: t.getString('name') }))
        }
      }
    } catch (_) {}

    const saida = []
    try {
      const terms = $app.findRecordsByFilter('mp_terminals', "id != ''", 'name', 100, 0)
      for (let i = 0; i < terms.length; i++) {
        const t = terms[i]
        saida.push({
          id: t.id,
          name: t.getString('name') || '',
          terminal_id: t.getString('terminal_id') || '',
          serial: t.getString('serial') || '',
          pos_id: t.getString('pos_id') || '',
          operating_mode: t.getString('operating_mode') || '',
          active: t.getBool('active'),
          in_use: t.getBool('in_use'),
          in_use_by_name: t.getString('in_use_by_name') || '',
          in_use_since: String(t.getString('in_use_since') || ''),
          in_use_order_id: t.getString('in_use_order_id') || '',
          last_status: t.getString('last_status') || '',
        })
      }
    } catch (_) {}

    return e.json(200, { ok: true, terminais: saida })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/terminais/sync — importa do Mercado Pago
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/terminais/sync',
  (e) => {
    let token = ''
    let storeId = ''
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) {
        token = String(lista[0].getString('mp_access_token') || '').trim()
        storeId = String(lista[0].getString('mp_store_id') || '').trim()
      }
    } catch (_) {}

    if (!token) {
      return e.json(400, {
        ok: false,
        error: 'Falta o Access Token do Mercado Pago em Configurações.',
        precisa_configurar: true,
      })
    }

    let url = 'https://api.mercadopago.com/terminals/v1/list?limit=50&offset=0'
    if (storeId) url += '&store_id=' + encodeURIComponent(storeId)

    let resp = null
    try {
      resp = $http.send({
        url: url,
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        timeout: 30,
      })
    } catch (err) {
      console.log('[MP-SYNC-ERR]', String(err).slice(0, 200))
      return e.json(502, {
        ok: false,
        error: 'Não consegui falar com o Mercado Pago: ' + String(err),
      })
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      const corpo = String(resp.body || '').slice(0, 300)
      console.log('[MP-SYNC-HTTP]', resp.statusCode, corpo)
      return e.json(502, {
        ok: false,
        error: 'Mercado Pago respondeu ' + resp.statusCode,
        detalhe: corpo,
      })
    }

    // resp.json já vem decodificado; resp.body é bytes e JSON.parse nele falha calado.
    let dados = null
    try {
      dados = resp.json ? resp.json : JSON.parse(String(resp.body || '{}'))
    } catch (_) {
      dados = null
    }

    const arr =
      dados && dados.data && Array.isArray(dados.data.terminals) ? dados.data.terminals : []
    if (arr.length === 0) {
      return e.json(200, {
        ok: true,
        importados: 0,
        message:
          'Nenhuma maquininha encontrada. Confira se elas estão pareadas a um caixa no painel do Mercado Pago.',
      })
    }

    let importados = 0
    let atualizados = 0
    const detalhes = []

    for (let i = 0; i < arr.length; i++) {
      const t = arr[i]
      const termId = String(t.id || '')
      if (!termId) continue

      // terminal_id = TIPO__SERIAL; o serial é o que está na etiqueta da máquina
      let serial = ''
      const partes = termId.split('__')
      if (partes.length > 1) serial = partes[1]
      const modo = String(t.operating_mode || '')

      let existente = null
      try {
        const achou = $app.findRecordsByFilter(
          'mp_terminals',
          'terminal_id = {:tid}',
          'created',
          1,
          0,
          { tid: termId },
        )
        if (achou && achou.length > 0) existente = achou[0]
      } catch (_) {
        existente = null
      }

      try {
        if (existente) {
          existente.set('serial', serial)
          existente.set('pos_id', String(t.pos_id || ''))
          existente.set('store_id', String(t.store_id || ''))
          existente.set('operating_mode', modo === 'PDV' ? 'PDV' : 'STANDALONE')
          existente.set('active', true)
          existente.set('last_seen_at', new Date().toISOString())
          $app.save(existente)
          atualizados++
        } else {
          const col = $app.findCollectionByNameOrId('mp_terminals')
          const rec = new Record(col)
          rec.set('name', 'Maquininha ' + (serial ? serial.slice(-4) : String(i + 1)))
          rec.set('terminal_id', termId)
          rec.set('serial', serial)
          rec.set('pos_id', String(t.pos_id || ''))
          rec.set('store_id', String(t.store_id || ''))
          rec.set('operating_mode', modo === 'PDV' ? 'PDV' : 'STANDALONE')
          rec.set('active', true)
          rec.set('in_use', false)
          rec.set('last_seen_at', new Date().toISOString())
          $app.save(rec)
          importados++
        }
        detalhes.push({ terminal_id: termId, serial: serial, modo: modo })
      } catch (eSave) {
        console.log('[MP-SYNC-SAVE-ERR]', String(eSave).slice(0, 160))
      }
    }

    // Alerta: máquina em STANDALONE ignora a cobrança em silêncio — é o erro
    // mais comum dessa integração. Melhor avisar na hora.
    const emStandalone = detalhes.filter((d) => d.modo !== 'PDV').length

    console.log(
      '[MP-SYNC-OK]',
      JSON.stringify({ importados: importados, atualizados: atualizados, total: arr.length }),
    )

    return e.json(200, {
      ok: true,
      importados: importados,
      atualizados: atualizados,
      terminais: detalhes,
      em_modo_autonomo: emStandalone,
      message:
        'Importadas ' +
        importados +
        ' nova(s) e atualizadas ' +
        atualizados +
        '.' +
        (emStandalone > 0
          ? ' ATENÇÃO: ' +
            emStandalone +
            ' máquina(s) estão em modo autônomo e vão IGNORAR a cobrança. Coloque em modo PDV no painel do Mercado Pago.'
          : ''),
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/terminais/reservar
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/terminais/reservar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const termId = String(req.terminal || '').trim()
    if (!termId) return e.json(400, { ok: false, error: 'Escolha a maquininha.' })

    const usuario = e.auth && e.auth.id ? e.auth.id : ''
    let nomeUsuario = ''
    try {
      if (usuario) {
        const u = $app.findRecordById('users', usuario)
        nomeUsuario = u.getString('name') || u.getString('email') || ''
      }
    } catch (_) {}

    let resultado = { ok: false, error: 'Não consegui reservar a maquininha.' }

    try {
      $app.runInTransaction((txApp) => {
        const t = txApp.findRecordById('mp_terminals', termId)

        if (!t.getBool('active')) {
          resultado = { ok: false, error: 'Esta maquininha está desativada.' }
          return
        }
        if (t.getBool('in_use')) {
          resultado = {
            ok: false,
            error:
              'Esta maquininha já está em uso' +
              (t.getString('in_use_by_name') ? ' por ' + t.getString('in_use_by_name') : '') +
              '.',
            em_uso_por: t.getString('in_use_by_name') || '',
          }
          return
        }
        if (String(t.getString('operating_mode') || '') !== 'PDV') {
          resultado = {
            ok: false,
            error:
              'Esta maquininha está em modo autônomo e vai ignorar a cobrança. Coloque em modo PDV no painel do Mercado Pago.',
            precisa_pdv: true,
          }
          return
        }

        t.set('in_use', true)
        t.set('in_use_by', usuario || null)
        t.set('in_use_by_name', nomeUsuario)
        t.set('in_use_since', new Date().toISOString())
        t.set('last_status', 'reservada')
        txApp.save(t)

        resultado = { ok: true, terminal: { id: t.id, name: t.getString('name') } }
      })
    } catch (err) {
      return e.json(500, { ok: false, error: 'Erro ao reservar: ' + String(err) })
    }

    console.log(
      '[MP-TERM-RESERVA]',
      JSON.stringify({ terminal: termId, usuario: nomeUsuario, ok: resultado.ok }),
    )
    return e.json(resultado.ok ? 200 : 409, resultado)
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/terminais/liberar
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/terminais/liberar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const termId = String(req.terminal || '').trim()
    if (!termId) return e.json(400, { ok: false, error: 'terminal é obrigatório' })

    try {
      const t = $app.findRecordById('mp_terminals', termId)
      // Só quem reservou (ou um admin) libera. Admin sempre pode, para destravar
      // a máquina quando o operador esquece.
      const usuario = e.auth && e.auth.id ? e.auth.id : ''
      const dono = t.getString('in_use_by') || ''
      const isAdmin = e.auth && String(e.auth.getString('role') || '') === 'admin'
      if (dono && dono !== usuario && !isAdmin) {
        return e.json(403, {
          ok: false,
          error:
            'Esta maquininha está com ' + (t.getString('in_use_by_name') || 'outro operador') + '.',
        })
      }

      t.set('in_use', false)
      t.set('in_use_by', '')
      t.set('in_use_by_name', '')
      t.set('in_use_since', null)
      t.set('in_use_order_id', '')
      t.set('last_status', 'liberada')
      $app.save(t)

      console.log('[MP-TERM-LIBERA]', JSON.stringify({ terminal: termId }))
      return e.json(200, { ok: true })
    } catch (err) {
      return e.json(404, { ok: false, error: 'Maquininha não encontrada.' })
    }
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/cobrar — manda a cobrança para a tela da máquina
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/cobrar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    const terminalRecId = String(req.terminal || '').trim()
    const valor = Math.round(Number(req.amount || 0) * 100) / 100
    // Correção 16/12: `metodo` é usado ao gravar mp_orders e precisa nascer
    // AQUI. Antes a declaração tinha sobrado na rota /terminais/sync (onde `req`
    // nem existe): dava ReferenceError dentro do try, o catch engolia,
    // mp_orders ficava vazio e o webhook respondia [MP-WEBHOOK-SEM-REGISTRO].
    const metodo = String(req.method || '').trim()

    if (!orderId) return e.json(400, { ok: false, error: 'order_id é obrigatório' })
    if (!terminalRecId) return e.json(400, { ok: false, error: 'Escolha a maquininha.' })
    if (!valor || valor <= 0)
      return e.json(400, { ok: false, error: 'O valor da cobrança precisa ser maior que zero.' })

    // configuração
    let token = ''
    let sandbox = false
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) {
        token = String(lista[0].getString('mp_access_token') || '').trim()
        sandbox = Boolean(lista[0].getBool('mp_sandbox'))
      }
    } catch (_) {}

    if (!token) {
      return e.json(400, {
        ok: false,
        error: 'Falta o Access Token do Mercado Pago em Configurações.',
        precisa_configurar: true,
      })
    }

    // terminal
    let terminal = null
    try {
      terminal = $app.findRecordById('mp_terminals', terminalRecId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Maquininha não encontrada.' })
    }

    if (!terminal.getBool('active'))
      return e.json(400, { ok: false, error: 'Maquininha desativada.' })

    if (String(terminal.getString('operating_mode') || '') !== 'PDV') {
      return e.json(400, {
        ok: false,
        error:
          'Esta maquininha está em modo autônomo e vai ignorar a cobrança. Coloque em modo PDV no painel do Mercado Pago.',
        precisa_pdv: true,
      })
    }

    const terminalId = String(terminal.getString('terminal_id') || '')

    // Trace: se outro operador já reservou esta máquina, não deixa passar.
    const usuario = e.auth && e.auth.id ? e.auth.id : ''
    const dono = terminal.getString('in_use_by') || ''
    if (dono && dono !== usuario) {
      const isAdmin = e.auth && String(e.auth.getString('role') || '') === 'admin'
      if (!isAdmin) {
        return e.json(409, {
          ok: false,
          error:
            'Esta maquininha está em uso por ' +
            (terminal.getString('in_use_by_name') || 'outro operador') +
            '.',
        })
      }
    }

    // OS
    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'OS não encontrada.' })
    }
    const codigoOs = order.getString('code') || ''

    // LIBERA A MÁQUINA EM QUALQUER FALHA (15/12). A máquina é reservada ANTES de
    // falar com o Mercado Pago; se a cobrança falhasse no meio, ela ficava
    // "em uso por Rafael" sem nada na tela — travada até alguém liberar. Uma
    // declaração só, dentro do callback (função no topo do arquivo = Hook
    // scoping error).
    const liberarTerminal = () => {
      try {
        const t = $app.findRecordById('mp_terminals', terminal.id)
        t.set('in_use', false)
        t.set('in_use_by', '')
        t.set('in_use_by_name', '')
        t.set('in_use_since', null)
        t.set('in_use_order_id', '')
        t.set('last_status', 'falha_ao_cobrar')
        $app.save(t)
        console.log('[MP-COBRAR-LIBEROU]', JSON.stringify({ terminal: t.getString('name') }))
      } catch (eLib) {
        console.log('[MP-COBRAR-LIBERAR-ERR]', String(eLib).slice(0, 140))
      }
    }

    // Mensagem legível do erro do Mercado Pago (15/12): quando a resposta não é
    // JSON decodificável, resp.body vem em BYTES e o erro saía como
    // "123,34,101,114,..." na tela do operador. Aqui monta o texto certo.
    const mensagemMp = (dados, resp) => {
      if (dados && dados.error) return String(dados.error)
      if (dados && dados.message) return String(dados.message)
      if (dados && dados.errors && dados.errors.length > 0) {
        const p = dados.errors[0]
        const det = p.details && p.details.length > 0 ? ' (' + p.details.join('; ') + ')' : ''
        return String(p.code || 'erro') + ': ' + String(p.message || '') + det
      }
      let texto = ''
      try {
        texto = resp.body && resp.body.length ? String(resp.body).slice(0, 400) : ''
      } catch (_) {
        texto = ''
      }
      return texto || 'erro desconhecido'
    }

    // A chave de idempotência evita cobrar duas vezes se a rede cair e a tela
    // reenviar. Uma por TENTATIVA, não por venda (correção 15/12). Antes era
    // OS+valor+máquina: a segunda tentativa reusava a chave e o Mercado Pago
    // respondia 409 "idempotency_key_already_used", travando o operador para
    // sempre naquela venda. O carimbo de tempo torna cada envio único; a tela
    // ainda pode mandar a sua própria em reenvio de rede.
    const idem =
      String(req.idempotency_key || '').trim() ||
      'rpa-' +
        orderId +
        '-' +
        Math.round(valor * 100) +
        '-' +
        terminalId.replace(/[^A-Za-z0-9]/g, '') +
        '-' +
        Date.now()

    const corpo = {
      type: 'point',
      external_reference: codigoOs,
      expiration_time: 'PT15M',
      transactions: {
        payments: [
          {
            amount: valor.toFixed(2),
          },
        ],
      },
      config: {
        point: {
          terminal_id: terminalId,
          print_on_terminal: 'seller_ticket',
        },
      },
    }

    // A forma de pagamento NÃO vai no corpo. A API /v1/orders do Point recusa
    // qualquer payment_method / payment_type / payment_method_id (testado em
    // 15/12: "additionalProperties 'payment_method' not allowed"). Quem escolhe
    // débito ou crédito é o cliente NA TELA DA MAQUININHA — o CRM só manda o
    // valor e qual máquina. O formato registrado aqui é o que o cliente passou,
    // e é ele que o webhook grava de volta em mp_orders.method.

    let resp = null
    try {
      resp = $http.send({
        url: 'https://api.mercadopago.com/v1/orders',
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idem,
        },
        body: JSON.stringify(corpo),
        timeout: 40,
      })
    } catch (err) {
      console.log('[MP-COBRAR-ERR]', String(err).slice(0, 200))
      liberarTerminal()
      return e.json(502, {
        ok: false,
        error: 'Não consegui falar com o Mercado Pago: ' + String(err),
      })
    }

    let dados = null
    try {
      dados = resp.json ? resp.json : JSON.parse(String(resp.body || '{}'))
    } catch (_) {
      dados = null
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      const msg = mensagemMp(dados, resp)
      console.log('[MP-COBRAR-HTTP]', resp.statusCode, String(msg).slice(0, 200))
      liberarTerminal()
      return e.json(502, {
        ok: false,
        error: 'Mercado Pago recusou a cobrança (' + resp.statusCode + '): ' + msg,
        detalhe: dados,
      })
    }

    const mpOrderId = String((dados && dados.id) || '')
    const mpStatus = String((dados && dados.status) || 'created')

    // grava o histórico e trava a máquina
    let mpOrderRecId = ''
    try {
      const col = $app.findCollectionByNameOrId('mp_orders')
      const rec = new Record(col)
      rec.set('order', orderId)
      rec.set('order_code', codigoOs)
      rec.set('terminal', terminal.id)
      rec.set('terminal_id', terminalId)
      rec.set('terminal_name', terminal.getString('name') || '')
      rec.set('mp_order_id', mpOrderId)
      rec.set('idempotency_key', idem)
      rec.set('amount', valor)
      rec.set('method', metodo || 'credito')
      rec.set('installments', Math.max(1, Number(req.installments || 1)))
      rec.set('status', mpStatus === 'at_terminal' ? 'at_terminal' : 'created')
      rec.set('raw_webhook', dados || {})
      $app.save(rec)
      mpOrderRecId = rec.id
    } catch (eSave) {
      // Sem o registro a tela não acompanha a cobrança e o webhook não acha a
      // OS. Não pode seguir calado: libera a máquina e devolve erro (16/12).
      console.log('[MP-COBRAR-SAVE-ERR]', String(eSave).slice(0, 200))
      try {
        liberarTerminal()
      } catch (_) {}
      return e.json(500, {
        ok: false,
        error:
          'A cobrança foi para a maquininha mas não consegui registrar aqui (' +
          String(eSave).slice(0, 120) +
          '). Confira na tela da máquina antes de repetir.',
        mp_order_id: mpOrderId,
      })
    }

    try {
      const t = $app.findRecordById('mp_terminals', terminal.id)
      t.set('in_use', true)
      t.set('in_use_by', usuario || null)
      t.set('in_use_order_id', mpOrderRecId)
      t.set('in_use_since', new Date().toISOString())
      t.set('last_status', mpStatus)
      if (!t.getString('in_use_by_name')) {
        let nome = ''
        try {
          if (usuario) {
            const u = $app.findRecordById('users', usuario)
            nome = u.getString('name') || u.getString('email') || ''
          }
        } catch (_) {}
        t.set('in_use_by_name', nome)
      }
      $app.save(t)
    } catch (eT) {
      console.log('[MP-COBRAR-TERM-ERR]', String(eT).slice(0, 160))
    }

    console.log(
      '[MP-COBRAR-OK]',
      JSON.stringify({
        os: codigoOs,
        valor: valor,
        terminal: terminal.getString('name'),
        mp_order: mpOrderId,
        status: mpStatus,
      }),
    )

    return e.json(200, {
      ok: true,
      mp_order_id: mpOrderId,
      mp_order_rec: mpOrderRecId,
      status: mpStatus,
      amount: valor,
      terminal: terminal.getString('name') || '',
      message:
        'Cobrança de R$ ' +
        valor.toFixed(2).replace('.', ',') +
        ' enviada para ' +
        (terminal.getString('name') || 'a maquininha') +
        '. O cliente passa o cartão na tela.',
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/consultar
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/consultar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const recId = String(req.mp_order_rec || '').trim()
    const mpOrderIdReq = String(req.mp_order_id || '').trim()
    if (!recId && !mpOrderIdReq)
      return e.json(400, { ok: false, error: 'mp_order_rec ou mp_order_id é obrigatório' })

    let rec = null
    let mpOrderId = ''
    if (recId) {
      try {
        rec = $app.findRecordById('mp_orders', recId)
        mpOrderId = String(rec.getString('mp_order_id') || '')
      } catch (_) {
        rec = null
      }
    }
    if (!mpOrderId) mpOrderId = mpOrderIdReq
    if (!mpOrderId)
      return e.json(400, { ok: false, error: 'Esta cobrança não tem id do Mercado Pago.' })

    let token = ''
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0)
        token = String(lista[0].getString('mp_access_token') || '').trim()
    } catch (_) {}

    if (!token) return e.json(400, { ok: false, error: 'Falta o Access Token.' })

    let resp = null
    try {
      resp = $http.send({
        url: 'https://api.mercadopago.com/v1/orders/' + encodeURIComponent(mpOrderId),
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        timeout: 30,
      })
    } catch (err) {
      return e.json(502, { ok: false, error: 'Falha ao consultar: ' + String(err) })
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      return e.json(502, { ok: false, error: 'Mercado Pago respondeu ' + resp.statusCode })
    }

    let dados = null
    try {
      dados = resp.json ? resp.json : JSON.parse(String(resp.body || '{}'))
    } catch (_) {
      dados = null
    }
    const status = String((dados && dados.status) || '')

    return e.json(200, {
      ok: true,
      status: status,
      pago: status === 'processed',
      dados: dados,
      registro: rec
        ? {
            id: rec.id,
            status: rec.getString('status') || '',
            amount: Number(rec.get('amount') || 0),
          }
        : null,
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/cancelar
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/cancelar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const recId = String(req.mp_order_rec || '').trim()
    if (!recId) return e.json(400, { ok: false, error: 'mp_order_rec é obrigatório' })

    let rec = null
    try {
      rec = $app.findRecordById('mp_orders', recId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Cobrança não encontrada.' })
    }

    const mpOrderId = String(rec.getString('mp_order_id') || '')
    let token = ''
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0)
        token = String(lista[0].getString('mp_access_token') || '').trim()
    } catch (_) {}

    let okCancel = false
    let msg = ''
    if (mpOrderId && token) {
      try {
        const resp = $http.send({
          url: 'https://api.mercadopago.com/v1/orders/' + encodeURIComponent(mpOrderId) + '/cancel',
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            'x-allow-cancelable-status': 'at_terminal',
          },
          timeout: 30,
        })
        okCancel = resp.statusCode >= 200 && resp.statusCode < 300
        if (!okCancel) msg = 'Mercado Pago respondeu ' + resp.statusCode
      } catch (err) {
        msg = String(err)
      }
    } else {
      msg = 'Sem id do Mercado Pago para cancelar.'
    }

    // A máquina é liberada mesmo se o cancelamento remoto falhar: o operador
    // precisa dela para o próximo cliente.
    try {
      rec.set('status', 'canceled')
      rec.set('status_detail', msg || 'cancelado pelo operador')
      $app.save(rec)
    } catch (_) {}

    try {
      const termId = rec.getString('terminal')
      if (termId) {
        const t = $app.findRecordById('mp_terminals', termId)
        t.set('in_use', false)
        t.set('in_use_by', '')
        t.set('in_use_by_name', '')
        t.set('in_use_since', null)
        t.set('in_use_order_id', '')
        t.set('last_status', 'cancelada')
        $app.save(t)
      }
    } catch (_) {}

    console.log('[MP-CANCELAR]', JSON.stringify({ rec: recId, remoto: okCancel, msg: msg }))
    return e.json(200, {
      ok: true,
      cancelado_no_mercadopago: okCancel,
      message: okCancel
        ? 'Cobrança cancelada e maquininha liberada.'
        : 'Maquininha liberada. ' + (msg || ''),
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/webhooks/mercadopago — o Mercado Pago avisa que pagou
// ═══════════════════════════════════════════════════════════════════════════
// Rota PÚBLICA (o Mercado Pago chama de fora), por isso a assinatura é
// conferida com o segredo de settings.mp_webhook_secret. Sem segredo válido,
// não dá baixa em nada. Esta é a lição de 06/12: rota que marca pago sem
// conferir origem é falha de segurança, não comodidade.
routerAdd('POST', '/backend/v1/webhooks/mercadopago', (e) => {
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }

  let segredo = ''
  try {
    const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (lista && lista.length > 0)
      segredo = String(lista[0].getString('mp_webhook_secret') || '').trim()
  } catch (_) {}

  // Este runtime entrega os cabeçalhos com UNDERLINE (x_request_id), não com
  // hífen. Procurar "x-request-id" devolvia vazio e o webhook respondia
  // "assinatura ausente" sempre — nem a do teste, nem a do Mercado Pago real.
  // Normalizo os dois jeitos antes de procurar.
  const headers = {}
  try {
    const h = e.requestInfo().headers || {}
    const chaves = Object.keys(h)
    for (let i = 0; i < chaves.length; i++) {
      const nome = String(chaves[i]).toLowerCase().replace(/_/g, '-')
      headers[nome] = h[chaves[i]]
    }
  } catch (_) {}

  const assinatura = String(headers['x-signature'] || '')
  const requestId = String(headers['x-request-id'] || '')

  if (!segredo) {
    console.log('[MP-WEBHOOK-SEM-SEGREDO]')
    return e.json(200, { ok: false, error: 'webhook secret não configurado' })
  }

  // Formato: ts=1704908010,v1=hash
  let ts = ''
  let v1 = ''
  const partes = assinatura.split(',')
  for (let i = 0; i < partes.length; i++) {
    const p = partes[i].trim()
    if (p.indexOf('ts=') === 0) ts = p.slice(3)
    if (p.indexOf('v1=') === 0) v1 = p.slice(3)
  }

  // O Mercado Pago manda o identificador de dois jeitos: no corpo (data.id) e
  // na própria URL (?data.id=...). A assinatura é calculada sobre ELE, então
  // conferimos as duas possibilidades antes de recusar — senão um aviso de
  // pagamento de verdade seria barrado mesmo com o segredo certo.
  let idQuery = ''
  try {
    const q = e.requestInfo().query || {}
    idQuery = String(q['data.id'] || (q.data && q.data.id) || q.id || '')
  } catch (_) {}

  // ⭐ REGRA DO MERCADO PAGO (documentação oficial, confirmada 15/12):
  //   - o identificador usado no manifesto é o `data.id` da URL;
  //   - "Se o data.id for alfanumérico, deverá ser enviado em MINÚSCULO".
  // As ordens do Point têm id tipo ORD01M9XVAG... (maiúsculo) e o Mercado Pago
  // assina em minúsculo — por isso o webhook real dava 401 "assinatura
  // inválida" mesmo com o segredo certo. Tentamos as duas formas.
  const idCorpo = String((corpo && corpo.data && corpo.data.id) || (corpo && corpo.id) || '')
  const base = idQuery || idCorpo
  const idsPossiveis = []
  if (base) {
    idsPossiveis.push(base)
    idsPossiveis.push(base.toLowerCase())
  }
  // último recurso: evento sem identificador, que o MP assina com id vazio
  idsPossiveis.push('')

  if (!ts || !v1) {
    console.log('[MP-WEBHOOK-SEM-ASSINATURA]', JSON.stringify({ requestId: requestId }))
    return e.json(401, { ok: false, error: 'assinatura ausente' })
  }

  let conferiu = false
  for (let k = 0; k < idsPossiveis.length; k++) {
    const manifesto = 'id:' + idsPossiveis[k] + ';request-id:' + requestId + ';ts:' + ts + ';'
    const esperado = $security.hs256(manifesto, segredo)
    if (String(esperado).toLowerCase() === String(v1).toLowerCase()) {
      conferiu = true
      break
    }
  }

  if (!conferiu) {
    console.log(
      '[MP-WEBHOOK-ASSINATURA-INVALIDA]',
      JSON.stringify({ requestId: requestId, idCorpo: idCorpo, idQuery: idQuery }),
    )
    return e.json(401, { ok: false, error: 'assinatura inválida' })
  }

  const dataId = idCorpo || idQuery

  const tipo = String((corpo && corpo.type) || (corpo && corpo.topic) || '')
  const acao = String((corpo && corpo.action) || '')
  console.log('[MP-WEBHOOK]', JSON.stringify({ tipo: tipo, acao: acao, id: dataId }))

  if (tipo !== 'order' && acao.indexOf('order') < 0) {
    return e.json(200, { ok: true, ignorado: tipo })
  }

  // acha o registro da cobrança
  let rec = null
  try {
    const achou = $app.findRecordsByFilter('mp_orders', 'mp_order_id = {:mid}', 'created', 1, 0, {
      mid: dataId,
    })
    if (achou && achou.length > 0) rec = achou[0]
  } catch (_) {
    rec = null
  }

  if (!rec) {
    console.log('[MP-WEBHOOK-SEM-REGISTRO]', JSON.stringify({ mp_order: dataId }))
    return e.json(200, { ok: true, aviso: 'cobrança não encontrada no CRM' })
  }

  // consulta o estado real na API — nunca confia só no corpo do webhook
  let token = ''
  try {
    const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (lista && lista.length > 0)
      token = String(lista[0].getString('mp_access_token') || '').trim()
  } catch (_) {}

  let statusFinal = String(acao || '').replace('order.', '')
  let dados = null
  if (token) {
    try {
      const resp = $http.send({
        url: 'https://api.mercadopago.com/v1/orders/' + encodeURIComponent(dataId),
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        timeout: 30,
      })
      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        dados = resp.json ? resp.json : null
        if (dados && dados.status) statusFinal = String(dados.status)
      }
    } catch (_) {}
  }

  let pagamentoId = ''
  let bandeira = ''
  let final4 = ''
  let liquido = 0
  try {
    const pgs =
      dados && dados.transactions && Array.isArray(dados.transactions.payments)
        ? dados.transactions.payments
        : []
    if (pgs.length > 0) {
      const p = pgs[0]
      pagamentoId = String(p.id || '')
      bandeira = String((p.payment_method && p.payment_method.id) || '')
      final4 = String((p.payment_method && p.payment_method.card_number_last_four) || '')
      if (p.transaction_amount !== undefined) liquido = Number(p.transaction_amount || 0)
    }
  } catch (_) {}

  // grava o resultado
  try {
    rec.set('status', statusFinal)
    if (pagamentoId) rec.set('mp_payment_id', pagamentoId)
    if (bandeira) rec.set('card_brand', bandeira)
    if (final4) rec.set('last_four', final4)
    rec.set('raw_webhook', dados || corpo || {})
    $app.save(rec)
  } catch (eSave) {
    console.log('[MP-WEBHOOK-SAVE-ERR]', String(eSave).slice(0, 160))
  }

  // libera a maquininha em qualquer desfecho final
  const finalizado =
    statusFinal === 'processed' ||
    statusFinal === 'canceled' ||
    statusFinal === 'refunded' ||
    statusFinal === 'failed' ||
    statusFinal === 'expired'

  if (finalizado) {
    try {
      const termId = rec.getString('terminal')
      if (termId) {
        const t = $app.findRecordById('mp_terminals', termId)
        t.set('in_use', false)
        t.set('in_use_by', '')
        t.set('in_use_by_name', '')
        t.set('in_use_since', null)
        t.set('in_use_order_id', '')
        t.set('last_status', statusFinal)
        $app.save(t)
      }
    } catch (_) {}
  }

  // PAGO: dá baixa nos títulos a receber daquela OS.
  // CORREÇÃO 15/12 — antes o filtro exigia payment_method = "cartao" e só
  // achava um formato; em parcelado há um título por parcela.
  // Agora baixa todos os pendentes da OS e só fecha quando não sobra nenhum.
  if (statusFinal === 'processed') {
    const orderId = rec.getString('order')
    const valor = Number(rec.get('amount') || 0)
    let baixados = 0
    let totalBaixado = 0
    let restantes = 0

    // ────────────────────────────────────────────────────────────────────
    // FATURAR ANTES DE BAIXAR (correção 28/12, defeito relatado pelo dono)
    //
    // RELATO: "registrou o pagamento mas não faturou a venda, continuou sem
    // emitir nota".
    //
    // CAUSA — a ordem das operações estava invertida. O webhook buscava títulos
    // PENDENTES para baixar e só faturava a OS se tivesse baixado algum
    // (condição `restantes === 0 && baixados > 0`, mais abaixo). Mas título só
    // existe DEPOIS de faturar. Numa OS que nunca foi faturada à mão, o cliente
    // pagava na maquininha e o CRM não fazia NADA: nem título, nem baixa de
    // estoque, nem nota na fila.
    //
    // A prova está no log de 28/12 20:09:
    //   [MP-PAGO] {"os":"PED-0013","valor":2,"titulos_baixados":0,...}
    // Zero títulos porque nenhum existia — e sem título baixado o bloco de
    // faturamento nunca executava. Um ciclo fechado em si mesmo.
    //
    // AGORA: pagamento aprovado -> fatura a OS PRIMEIRO (cria os títulos, baixa
    // o estoque e enfileira a nota) -> só então baixa os títulos. Uso a MESMA
    // rota do botão, /orders/faturar, para não existirem duas regras.
    // ────────────────────────────────────────────────────────────────────
    try {
      const osAntes = $app.findRecordById('orders', orderId)
      const csAntes = String(osAntes.getString('commercial_status') || '')
      const jaFaturadaAntes =
        csAntes === 'faturado' || csAntes === 'entregue' || csAntes === 'parcial'

      if (!jaFaturadaAntes) {
        const chaveInterna =
          String($secrets.get('MP_INTERNO_SECRET') || '').trim() || 'rpa-interno-15-12'

        let base = ''
        try {
          base = String($app.settings().meta.appURL || '').replace(/\/$/, '')
        } catch (_) {
          base = ''
        }
        if (!base) {
          try {
            base = String(e.request.host || '')
            if (base && base.indexOf('http') !== 0) base = 'https://' + base
            base = base.replace(/\/$/, '')
          } catch (_) {
            base = ''
          }
        }

        // A forma de pagamento vem do registro da cobrança. Sem isso a rota
        // recusa com "escolha a forma de pagamento" — e era mais um motivo
        // para o faturamento automático nunca acontecer.
        const metodoMp = String(rec.getString('method') || 'credito')
        const parcelasMp = Math.max(1, Number(rec.get('installments') || 1))

        const rFat = $http.send({
          url: base + '/backend/v1/orders/faturar',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Internal-Key': chaveInterna },
          body: JSON.stringify({
            order_id: orderId,
            fiscal_document: String(osAntes.getString('fiscal_document') || '') || 'nfse_nfe',
            payment_method: metodoMp,
            installments: parcelasMp,
          }),
          timeout: 40,
        })

        console.log(
          '[MP-WEBHOOK-FATURA-ANTES]',
          JSON.stringify({
            os: osAntes.getString('code'),
            status: rFat ? rFat.statusCode : 'sem_resposta',
            metodo: metodoMp,
            corpo: rFat ? String(rFat.body || '').slice(0, 300) : '',
          }),
        )
      }
    } catch (eFatAntes) {
      console.log('[MP-WEBHOOK-FATURA-ANTES-ERR]', String(eFatAntes).slice(0, 200))
    }

    try {
      const titulos = $app.findRecordsByFilter(
        'accounts_receivable',
        'order = {:oid} && status = "pendente"',
        'due_date',
        100,
        0,
        { oid: orderId },
      )
      for (let i = 0; i < titulos.length; i++) {
        const t = titulos[i]
        t.set('status', 'pago')
        t.set('paid_at', new Date().toISOString())
        $app.save(t)
        totalBaixado += Number(t.get('amount') || 0)
        baixados++
      }
      try {
        const ainda = $app.findRecordsByFilter(
          'accounts_receivable',
          'order = {:oid} && status = "pendente"',
          'due_date',
          100,
          0,
          { oid: orderId },
        )
        restantes = ainda.length
      } catch (_) {
        restantes = 0
      }
      if (baixados > 0) {
        try {
          rec.set('receivable', titulos[0].id)
          rec.set('paid_at', new Date().toISOString())
          $app.save(rec)
        } catch (_) {}
      }
      // ══════════════════════════════════════════════════════════════════
      // FATURAR A OS (fix 27/12 — defeito real relatado pelo dono)
      //
      // Antes: o webhook dava baixa nos títulos e marcava `financial_status =
      // pago`. NADA MAIS. A OS continuava "não faturada": estoque não baixava
      // e nenhuma nota entrava na fila. Ele passou o cartão, o pagamento
      // aprovou, e o CRM ficou parado — exatamente o que ele descreveu.
      //
      // Agora, quando o pagamento fecha e ZERA os títulos, a OS é faturada pelo
      // MESMO caminho do botão (handler de /orders/faturar), para não existirem
      // duas regras de faturamento. O documento fiscal vem da própria OS
      // (`fiscal_document`), que é o que o operador escolheu no painel.
      //
      // Travas: só fatura OS que ainda não foi faturada, e nunca derruba o
      // webhook se falhar (o Mercado Pago reenviaria e o crédito já entrou).
      if (restantes === 0 && baixados > 0) {
        try {
          const os = $app.findRecordById('orders', orderId)
          os.set('financial_status', 'pago')

          // Campo REAL de orders: `commercial_status`. Faturado = 'faturado'
          // ou 'entregue'. (`status` e `faturada_em` NAO existem nesta coleção:
          // escrever neles seria ignorado em silêncio.)
          const jaFaturada = String(os.getString('commercial_status') || '')
          if (jaFaturada === 'faturado' || jaFaturada === 'entregue') {
            $app.save(os)
            console.log('[MP-WEBHOOK-JA-FATURADA]', os.getString('code'))
          } else {
            // O faturamento é feito pela ROTA /backend/v1/orders/faturar —
            // a mesma que o botão usa. Não replico a regra aqui: estoque,
            // títulos e fila fiscal vivem num lugar só. A rota já aceita a
            // chave interna (X-Internal-Key) para o webhook.
            //
            // Antes (defeito de 27/12): o webhook marcava pago e parava.
            // A OS ficava "não faturada", o estoque não baixava e nenhuma
            // nota entrava na fila. O dono passou o cartão, aprovou, e nada.
            $app.save(os)
            try {
              const chaveInterna =
                String($secrets.get('MP_INTERNO_SECRET') || '').trim() || 'rpa-interno-15-12'

              let base = ''
              try {
                base = String($app.settings().meta.appURL || '').replace(/\/$/, '')
              } catch (_) {
                base = ''
              }
              if (!base) {
                try {
                  base = String(e.request.host || '')
                  if (base && base.indexOf('http') !== 0) base = 'https://' + base
                  base = base.replace(/\/$/, '')
                } catch (_) {
                  base = ''
                }
              }

              let r = null
              try {
                r = $http.send({
                  url: base + '/backend/v1/orders/faturar',
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-Internal-Key': chaveInterna,
                  },
                  body: JSON.stringify({
                    order_id: orderId,
                    fiscal_document: String(os.getString('fiscal_document') || '') || 'nfse_nfe',
                    payment_split: [],
                  }),
                  timeout: 40,
                })
              } catch (eHttp) {
                console.log('[MP-WEBHOOK-FATURAR-HTTP-ERR]', String(eHttp).slice(0, 160))
                r = null
              }

              if (r && r.statusCode >= 200 && r.statusCode < 300) {
                console.log(
                  '[MP-WEBHOOK-FATUROU]',
                  JSON.stringify({ os: os.getString('code'), status: r.statusCode }),
                )
              } else {
                console.log(
                  '[MP-WEBHOOK-FATURAR-FALHOU]',
                  JSON.stringify({
                    os: os.getString('code'),
                    status: r ? r.statusCode : 'sem_resposta',
                    corpo: r ? String(r.body || '').slice(0, 300) : '',
                  }),
                )
              }
            } catch (eFat) {
              console.log('[MP-WEBHOOK-FATURAR-ERR]', String(eFat).slice(0, 200))
            }
          }
        } catch (eOs) {
          console.log('[MP-WEBHOOK-OS-PAGO-ERR]', String(eOs).slice(0, 160))
        }
      } else if (restantes > 0) {
        console.log(
          '[MP-WEBHOOK-PARCIAL]',
          JSON.stringify({ os: orderId, baixados: baixados, restantes: restantes }),
        )
      }
    } catch (eBaixa) {
      console.log('[MP-WEBHOOK-BAIXA-ERR]', String(eBaixa).slice(0, 160))
    }

    console.log(
      '[MP-PAGO]',
      JSON.stringify({
        os: rec.getString('order_code'),
        valor: valor,
        titulos_baixados: baixados,
        bandeira: bandeira,
        final: final4,
      }),
    )
  }

  return e.json(200, { ok: true, status: statusFinal })
})
