// pocketbase/hooks/fiscal_enfileirar_completo.js
//
// A PEÇA QUE FALTAVA: a rota que MONTA o payload e enfileira para o worker.
//
// Por que esta rota existe (24/12/2026):
//   O CRM já tinha `fiscal/enfileirar`, mas ela só criava o registro na fila com
//   o payload que você mandasse. O `orders_faturar.js` grava `fiscal_document` e
//   `fiscal_status = 'pendente_dados'` e para ali — ninguém chamava a rota.
//   Resultado: fila sempre com 0 registros, worker rodando à toa.
//
//   Além disso, o worker NÃO LÊ O BANCO. Tudo que ele precisa tem que estar no
//   payload: ctrib_nac, nbs, CST, cClassTrib, cIndOp, dados do tomador, itens.
//   Se faltar um campo, a declaração sai inválida e a Sefin recusa.
//
// O QUE ESTA ROTA FAZ
//   1. Lê a OS e separa produto (NF-e) de serviço (NFS-e)
//   2. Confere o que falta ANTES de enfileirar e devolve a lista do que falta
//   3. Calcula o próximo número e a série
//   4. Monta o payload COMPLETO e grava em fiscal_queue
//
// O QUE ELA NÃO FAZ: não transmite nada. Quem assina e transmite é o worker da
// Harmonia, com o certificado A1 que está na máquina dela.
//
// TRAVA DE TESTE: com `serie_teste`, usa a série 2 e não queima a numeração de
// produção. Homologação tem contador próprio, mas a série separada evita E0014
// e mantém o histórico limpo.
//
// JSVM: tudo inline, uma rota por arquivo.

routerAdd(
  'POST',
  '/backend/v1/fiscal/montar-e-enfileirar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    function soDigitos(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }
    function txt(rec, campo) {
      try {
        return String(rec.getString(campo) || '').trim()
      } catch (_) {
        return ''
      }
    }
    function num(v) {
      const n = Number(v)
      return isNaN(n) ? 0 : n
    }

    const orderId = String(req.order_id || '').trim()
    const tipo = String(req.document_type || 'nfse').trim()
    const serieTeste = Boolean(req.serie_teste)
    const soConferir = req.conferir === true

    if (!orderId) return e.json(400, { ok: false, error: 'order_id é obrigatório' })
    if (tipo !== 'nfe' && tipo !== 'nfse') {
      return e.json(400, { ok: false, error: 'document_type deve ser nfe ou nfse' })
    }

    try {
      // ------------------------------------------------------------- OS e config
      let order = null
      try {
        order = $app.findRecordById('orders', orderId)
      } catch (_) {
        return e.json(404, { ok: false, error: 'OS não encontrada' })
      }

      let st = null
      try {
        const l = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
        st = l && l.length > 0 ? l[0] : null
      } catch (_) {}
      if (!st) return e.json(500, { ok: false, error: 'Configurações não encontradas' })

      // ------------------------------------------------------------- itens
      let itensOs = []
      try {
        itensOs = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 500, 0, {
          o: orderId,
        })
      } catch (_) {}

      const produtos = []
      const servicos = []
      for (let i = 0; i < itensOs.length; i++) {
        const it = itensOs[i]
        if (it.getBool('is_courtesy')) continue
        const t = String(it.getString('item_type') || 'produto')
        if (t === 'servico') servicos.push(it)
        else produtos.push(it)
      }

      // ------------------------------------------------------------- tomador
      const clienteId = txt(order, 'customer_id')
      let cli = null
      if (clienteId) {
        try {
          cli = $app.findRecordById('customers', clienteId)
        } catch (_) {}
      }

      const faltas = []

      // ------------------------------------------------------------- NF-e
      const itensNfe = []
      if (tipo === 'nfe') {
        if (produtos.length === 0) {
          faltas.push('A OS não tem item de produto — não há o que faturar em NF-e.')
        }
        for (let i = 0; i < produtos.length; i++) {
          const it = produtos[i]
          const pid = txt(it, 'product_id')
          if (!pid) continue
          let prod = null
          try {
            prod = $app.findRecordById('products', pid)
          } catch (_) {
            continue
          }
          const qtd = num(it.get('quantity_ordered'))
          if (qtd <= 0) continue

          const ncm = soDigitos(txt(prod, 'ncm'))
          const csosn = txt(prod, 'tax_code')
          const sku = txt(prod, 'sku')
          if (ncm.length !== 8) faltas.push('SKU ' + sku + ': sem NCM de 8 dígitos')
          if (!csosn) faltas.push('SKU ' + sku + ': sem CSOSN (código tributário)')

          itensNfe.push({
            sku: sku,
            descricao: txt(prod, 'name') || txt(it, 'name'),
            ncm: ncm,
            cest: soDigitos(txt(prod, 'cest')),
            cfop: txt(prod, 'cfop_venda') || txt(st, 'fiscal_cfop_interno') || '5102',
            unidade: 'UN',
            quantidade: qtd,
            valor_unitario: num(it.get('unit_price')),
            tax_code: csosn,
            tem_st: Boolean(prod.getBool('has_st')),
            origem_mercadoria: 0,
          })
        }
      }

      // ------------------------------------------------------------- NFS-e
      const servicosNfse = []
      let ctribNacPadrao = soDigitos(txt(st, 'fiscal_ctrib_nac'))
      let nbsPadrao = txt(st, 'fiscal_nbs')
      let valorServicos = 0
      let descricaoServicos = []
      // O NBS do SERVICO tem prioridade sobre o de settings: antes o codigo do
      // servico era lido e descartado, e o payload sempre levava o fiscal_nbs
      // global (por isso trocar o NBS na tela de Servicos nao mudava a nota).
      let nbsDoServico = ''

      if (tipo === 'nfse') {
        if (servicos.length === 0) {
          faltas.push('A OS não tem linha de serviço — não há o que faturar em NFS-e.')
        }
        for (let i = 0; i < servicos.length; i++) {
          const it = servicos[i]
          const qtd = num(it.get('quantity_ordered')) || 1
          const unit = num(it.get('unit_price'))
          valorServicos += qtd * unit

          // código do serviço: da relação item -> services; se vazio, do settings
          let ctrib = ''
          let nbs = ''
          const sid = txt(it, 'service')
          if (sid) {
            try {
              const s = $app.findRecordById('services', sid)
              ctrib = soDigitos(txt(s, 'ctrib_nac'))
              nbs = txt(s, 'nbs_code')
            } catch (_) {}
          }
          if (!ctrib) ctrib = ctribNacPadrao
          if (!nbs) nbs = nbsPadrao
          if (nbs && !nbsDoServico) nbsDoServico = nbs

          if (!ctrib || ctrib.length !== 6) {
            faltas.push(
              'Serviço "' +
                (txt(it, 'name') || 'sem nome') +
                '": código de tributação com 6 dígitos ausente ou inválido (' +
                (ctrib || 'vazio') +
                ')',
            )
          }
          if (nbs) servicosNfse.push({ nbs: nbs })
          const d = txt(it, 'service_description') || txt(it, 'name')
          if (d) descricaoServicos.push(d)
        }
      }

      // tomador (as duas notas precisam)
      let docTomador = ''
      let nomeTomador = ''
      if (!cli) {
        faltas.push('A OS não tem cliente vinculado.')
      } else {
        docTomador = soDigitos(txt(cli, 'cnpj') || txt(cli, 'cpf'))
        nomeTomador = txt(cli, 'name')
        if (!docTomador) {
          faltas.push(
            'Cliente "' + nomeTomador + '" sem CPF/CNPJ: a nota não sai assim (o schema recusa).',
          )
        }
      }

      // emitente
      if (!soDigitos(txt(st, 'company_cnpj'))) faltas.push('CNPJ da empresa ausente')
      if (tipo === 'nfse') {
        if (!txt(st, 'inscricao_municipal')) faltas.push('Inscrição municipal ausente')
        if (!txt(st, 'municipio_codigo')) faltas.push('Código do município (IBGE) ausente')
        if (!ctribNacPadrao) faltas.push('Código de tributação nacional padrão ausente')
      }

      // numeração
      const serieConfigurada = txt(st, tipo === 'nfse' ? 'fiscal_nfse_serie' : 'fiscal_nfe_serie')
      const serie = serieTeste ? '2' : serieConfigurada || '1'
      const campoBase = tipo === 'nfse' ? 'fiscal_nfse_last_souis' : 'fiscal_nfe_last_souis'
      let numero = Number(st.get(campoBase) || 0) + 1
      try {
        const usados = $app.findRecordsByFilter(
          'fiscal_queue',
          'document_type = {:t} && series = {:s} && status != "rejeitada"',
          '-number',
          1,
          0,
          { t: tipo, s: serie },
        )
        if (usados && usados.length > 0) {
          const maior = Number(usados[0].get('number') || 0)
          if (maior + 1 > numero) numero = maior + 1
        }
      } catch (_) {}

      // Só a conferência pedida explicitamente devolve antes de gravar
      if (soConferir || faltas.length > 0) {
        return e.json(faltas.length > 0 ? 422 : 200, {
          ok: faltas.length === 0,
          pronto: faltas.length === 0,
          faltas: faltas,
          resumo: {
            tipo: tipo,
            itens_produto: tipo === 'nfe' ? itensNfe.length : 0,
            itens_servico: servicos.length,
            valor_servicos: Number(valorServicos.toFixed(2)),
            tomador: nomeTomador,
            documento_tomador: docTomador ? 'ok' : 'faltando',
            serie: serie,
            numero: numero,
            serie_teste: serieTeste,
          },
        })
      }

      // ------------------------------------------------------------- payload
      let payload = null
      if (tipo === 'nfe') {
        const total = itensNfe.reduce(function (s, x) {
          return s + x.quantidade * x.valor_unitario
        }, 0)
        payload = {
          numero: numero,
          serie: serie,
          natureza: 'VENDA DE MERCADORIA',
          emitente: {
            cnpj: soDigitos(txt(st, 'company_cnpj')),
            nome: txt(st, 'company_name'),
            fantasia: txt(st, 'company_trade_name'),
            ie: soDigitos(txt(st, 'company_ie')),
            crt: txt(st, 'company_crt') || '1',
            telefone: soDigitos(txt(st, 'company_phone')),
            codigo_municipio: txt(st, 'municipio_codigo') || '3550308',
            endereco: {
              logradouro: txt(st, 'company_street'),
              numero: txt(st, 'company_number'),
              complemento: txt(st, 'company_complement'),
              bairro: txt(st, 'company_neighborhood'),
              cidade: txt(st, 'company_city') || 'SAO PAULO',
              uf: txt(st, 'company_state') || 'SP',
              cep: soDigitos(txt(st, 'company_zip')),
            },
          },
          destinatario: {
            documento: docTomador,
            nome: nomeTomador,
            ie: cli ? soDigitos(txt(cli, 'souis_ie')) : '',
            ind_ie_dest: cli && txt(cli, 'souis_ie') ? 1 : 9,
            email: cli ? txt(cli, 'email') : '',
            endereco: {
              logradouro: cli ? txt(cli, 'address_street') : '',
              numero: cli ? txt(cli, 'address_number') : '',
              complemento: cli ? txt(cli, 'address_complement') : '',
              bairro: cli ? txt(cli, 'address_neighborhood') : '',
              cidade: cli ? txt(cli, 'address_city') : 'SAO PAULO',
              uf: cli ? txt(cli, 'address_state') : 'SP',
              cep: cli ? soDigitos(txt(cli, 'address_zip')) : '',
            },
          },
          itens: itensNfe,
          pagamento: { forma: txt(order, 'payment_method') || 'pix', valor: total },
          transporte: { modalidade: 9 },
        }
      } else {
        // A NFS-e precisa de UM serviço principal (cTribNac) e a descrição.
        let ctribFinal = ''
        if (servicos.length > 0) {
          const sid = txt(servicos[0], 'service')
          if (sid) {
            try {
              ctribFinal = soDigitos(txt($app.findRecordById('services', sid), 'ctrib_nac'))
            } catch (_) {}
          }
        }
        if (!ctribFinal) ctribFinal = ctribNacPadrao

        payload = {
          numero: numero,
          serie: serie,
          competencia: new Date().toISOString().slice(0, 10),
          valor: Number(valorServicos.toFixed(2)),
          tomador_nome: nomeTomador,
          tomador_documento: docTomador,
          descricao: descricaoServicos.join('; ').slice(0, 2000) || 'Serviço prestado',
          ctrib_nac: ctribFinal,
          nbs: nbsDoServico || nbsPadrao,
          cst: txt(st, 'fiscal_cst') || '000',
          cclass_trib: txt(st, 'fiscal_cclass_trib') || '000001',
          cind_op: txt(st, 'fiscal_cind_op') || '010101',
          order_code: txt(order, 'code'),
        }
      }

      // ------------------------------------------------------------- fila
      // Reaproveita a trava de duplicidade do módulo fiscal
      try {
        const vivas = $app.findRecordsByFilter(
          'fiscal_queue',
          'order = {:o} && document_type = {:t} && status != "rejeitada" && status != "cancelada"',
          '-updated',
          1,
          0,
          { o: orderId, t: tipo },
        )
        if (vivas && vivas.length > 0) {
          return e.json(409, {
            ok: false,
            error: 'Esta OS já tem uma ' + tipo + ' na fila (nº ' + vivas[0].get('number') + ').',
            existente: vivas[0].id,
            status_fila: vivas[0].getString('status'),
          })
        }
      } catch (_) {}

      const col = $app.findCollectionByNameOrId('fiscal_queue')
      const rec = new Record(col)
      rec.set('order', orderId)
      rec.set('order_code', txt(order, 'code'))
      rec.set('document_type', tipo)
      rec.set('series', serie)
      rec.set('number', numero)
      rec.set('status', 'pendente')
      rec.set('attempts', 0)
      rec.set('payload', JSON.stringify(payload).slice(0, 199000))
      $app.save(rec)

      // avança o contador só da série que foi usada
      try {
        if (!serieTeste) {
          st.set(tipo === 'nfse' ? 'fiscal_next_nfse' : 'fiscal_next_nfe', numero + 1)
          $app.save(st)
        }
      } catch (_) {}

      try {
        order.set('fiscal_document', tipo)
        order.set('fiscal_status', 'pendente')
        order.set('fiscal_number', String(numero))
        order.set('fiscal_series', serie)
        $app.save(order)
      } catch (_) {}

      console.log(
        '[FISCAL-ENFILEIRADO-COMPLETO]',
        JSON.stringify({
          os: txt(order, 'code'),
          tipo: tipo,
          numero: numero,
          serie: serie,
          teste: serieTeste,
          id: rec.id,
        }),
      )

      return e.json(200, {
        ok: true,
        id: rec.id,
        tipo: tipo,
        numero: numero,
        serie: serie,
        serie_teste: serieTeste,
        mensagem:
          tipo.toUpperCase() +
          ' nº ' +
          numero +
          ' série ' +
          serie +
          ' na fila. O worker transmite na próxima consulta.' +
          (serieTeste ? ' (série de teste — não consome a numeração de produção)' : ''),
      })
    } catch (err) {
      console.log('[FISCAL-ENFILEIRAR-ERR] ' + String(err).slice(0, 300))
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ FILA
// Lista o que está na fila, para a tela mostrar o andamento sem consultar o banco.
routerAdd(
  'POST',
  '/backend/v1/fiscal/fila',
  (e) => {
    try {
      let fila = []
      try {
        fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 100, 0)
      } catch (_) {}

      const itens = []
      const resumo = { pendente: 0, processando: 0, autorizada: 0, rejeitada: 0, total: 0 }
      for (let i = 0; i < fila.length; i++) {
        const r = fila[i]
        const s = String(r.getString('status') || '?')
        if (resumo[s] !== undefined) resumo[s]++
        resumo.total++
        itens.push({
          id: r.id,
          order_code: r.getString('order_code'),
          document_type: r.getString('document_type'),
          series: r.getString('series'),
          number: Number(r.get('number') || 0),
          status: s,
          access_key: r.getString('access_key'),
          protocol: r.getString('protocol'),
          error_message: r.getString('error_message'),
          attempts: Number(r.get('attempts') || 0),
          created: r.getString('created'),
          finished_at: r.getString('finished_at'),
        })
      }
      return e.json(200, { ok: true, resumo: resumo, itens: itens })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)
