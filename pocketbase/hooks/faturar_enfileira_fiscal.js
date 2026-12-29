// Botao de faturar -> fila fiscal. Arquivo unico, sem require de outro hook
// (o JSVM do PocketBase trata cada arquivo isolado).
//
// PEDIDO DO RAPHAEL (24/12/2026): "liga botao faturar na rota".
// Ordem que ele confirmou: NCM -> botao faturar -> NFS-e serie 2 -> NF-e.
//
// O orders_faturar.js JA grava, ao faturar:
//   fiscal_document = 'nfe' | 'nfse' | 'nfse_nfe' | 'romaneio'
//   fiscal_status   = 'pendente_dados'   (romaneio: 'nao_emitido')
// O que faltava: alguem pegar essa OS e montar o payload do worker.
//
// REGRAS DE SEGURANCA:
//  - romaneio nao e documento fiscal: ignorado.
//  - faltando dado (NCM, CEST para item com ST, CPF/CNPJ do cliente, codigo de
//    tributacao do servico): NAO enfileira. Grava a lista em `fiscal_missing` e
//    mantem `pendente_dados`, para a tela de emissao mostrar o que falta.
//  - ANTILACO (obrigatorio): este hook salva a propria OS, e salvar dispara o
//    hook outra vez. Sem defesa isso virou laco infinito e derrubou o backend
//    no teste de 24/12 19:23. Duas travas:
//      1) so age quando `fiscal_hook_em` nao for igual a status+doc atuais;
//      2) quando nada entrou na fila E o texto de faltas e o mesmo do registro,
//         sai sem salvar nada.
//  - idempotente: se ja existe item vivo na fila para a mesma OS e documento,
//    nao cria outro.
//  - serie de teste: usa a serie 2 quando settings.fiscal_serie_teste for true.
//
// NAO transmite nada. Quem assina e transmite e o worker da Harmonia.

onRecordAfterUpdateSuccess((e) => {
  try {
    const os = e.record
    const doc = String(os.getString('fiscal_document') || '')
    const statusOs = String(os.getString('fiscal_status') || '')

    if (!doc || doc === 'romaneio') return e.next()
    if (statusOs !== 'pendente_dados') return e.next()

    // TRAVA 1 (antilaco): se este hook ja passou por aqui com o mesmo
    // status+documento, nao age de novo.
    //
    // CORRIGIDO 28/12 (defeito real, medido no PED-0013 as 21:03): a trava
    // sozinha deixava a OS FATURADA e SEM NOTA NENHUMA na fila, sem erro.
    // O `fiscal_hook_em` ficou gravado de um faturamento anterior e
    // `orders_faturar` nao o apagava, entao a assinatura batia e o hook saia
    // na primeira linha.
    //
    // A trava agora e CONDICIONAL — deixa passar quando nao existe nenhum
    // documento vivo na fila para esta OS. Ou seja: ela so bloqueia a
    // reentrada quando o trabalho ja esta feito, nunca quando falta fazer.
    const assinatura = statusOs + '|' + doc
    if (String(os.getString('fiscal_hook_em') || '') === assinatura) {
      let temVivo = false
      try {
        const vivas = $app.findRecordsByFilter(
          'fiscal_queue',
          'order = {:o} && status != "rejeitada" && status != "cancelada"',
          '-created',
          1,
          0,
          { o: os.id },
        )
        temVivo = vivas && vivas.length > 0
      } catch (_) {
        // Se nao consegui conferir, mantenho o comportamento antigo (bloqueia):
        // um laco infinito derruba o backend, e isso e pior que uma nota a menos.
        temVivo = true
      }
      if (temVivo) return e.next()
      console.log(
        '[FATURAR-FISCAL] trava ignorada: OS ' +
          String(os.getString('code') || '') +
          ' tem assinatura antiga mas NENHUM documento vivo na fila — enfileirando.',
      )
    }

    const soDigitos = (s) => String(s == null ? '' : s).replace(/[^0-9]/g, '')
    const txt = (rec, campo) => {
      try {
        return String(rec.getString(campo) || '').trim()
      } catch (_) {
        return ''
      }
    }
    const num = (v) => {
      const n = Number(v)
      return isNaN(n) ? 0 : n
    }

    const osId = os.id
    const codigo = txt(os, 'code')

    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    if (!st) return e.next()

    let serieTeste = true
    if (st.get('fiscal_serie_teste') === false) serieTeste = false

    // ---- itens da OS
    let itensOs = []
    try {
      itensOs = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 500, 0, {
        o: osId,
      })
    } catch (_) {}

    const produtos = []
    const servicos = []
    for (let i = 0; i < itensOs.length; i++) {
      const it = itensOs[i]
      if (it.getBool('is_courtesy')) continue
      if (String(it.getString('item_type') || 'produto') === 'servico') servicos.push(it)
      else produtos.push(it)
    }

    // ---- cliente
    const clienteId = txt(os, 'customer_id')
    let cli = null
    if (clienteId) {
      try {
        cli = $app.findRecordById('customers', clienteId)
      } catch (_) {}
    }
    let docTomador = ''
    let nomeTomador = ''
    if (cli) {
      docTomador = soDigitos(txt(cli, 'cnpj') || txt(cli, 'cpf'))
      nomeTomador = txt(cli, 'name')
    }

    const documentos = []
    if (doc === 'nfse' || doc === 'nfse_nfe') documentos.push('nfse')
    if (doc === 'nfe' || doc === 'nfse_nfe') documentos.push('nfe')

    const criados = []
    const faltas = []

    for (let d = 0; d < documentos.length; d++) {
      const tipo = documentos[d]

      let jaTem = false
      try {
        const vivas = $app.findRecordsByFilter(
          'fiscal_queue',
          'order = {:o} && document_type = {:t} && status != "rejeitada" && status != "cancelada"',
          '-updated',
          1,
          0,
          { o: osId, t: tipo },
        )
        jaTem = vivas && vivas.length > 0
      } catch (_) {}
      if (jaTem) continue

      const faltasTipo = []
      let payload = null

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

      if (!docTomador) faltasTipo.push('cliente sem CPF/CNPJ')

      if (tipo === 'nfe') {
        if (!produtos.length) faltasTipo.push('OS sem item de produto')
        const itensNfe = []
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
          const cest = soDigitos(txt(prod, 'cest'))
          const temSt = prod.getBool('has_st') === true
          const sku = txt(prod, 'sku')

          if (ncm.length !== 8) faltasTipo.push('SKU ' + sku + ' sem NCM')
          if (!csosn) faltasTipo.push('SKU ' + sku + ' sem CSOSN')
          if (temSt && cest.length !== 7) {
            faltasTipo.push('SKU ' + sku + ' com ST sem CEST (rejeicao 806)')
          }

          itensNfe.push({
            sku: sku,
            descricao: txt(prod, 'name') || txt(it, 'name'),
            ncm: ncm,
            cest: cest,
            cfop: txt(prod, 'cfop_venda') || txt(st, 'fiscal_cfop_interno') || '5102',
            unidade: 'UN',
            quantidade: qtd,
            valor_unitario: num(it.get('unit_price')),
            tax_code: csosn,
            tem_st: temSt,
            origem_mercadoria: 0,
          })
        }

        if (!faltasTipo.length) {
          let total = 0
          for (let i = 0; i < itensNfe.length; i++) {
            total += itensNfe[i].quantidade * itensNfe[i].valor_unitario
          }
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
            pagamento: { forma: txt(os, 'payment_method') || 'pix', valor: total },
            transporte: { modalidade: 9 },
          }
        }
      } else {
        if (!servicos.length) faltasTipo.push('OS sem linha de servico')
        const ctribNacPadrao = soDigitos(txt(st, 'fiscal_ctrib_nac'))
        let valorServicos = 0
        const descricoes = []
        let ctribPrimeiro = ''

        for (let i = 0; i < servicos.length; i++) {
          const it = servicos[i]
          const qtd = num(it.get('quantity_ordered')) || 1
          valorServicos += qtd * num(it.get('unit_price'))

          let ctrib = ''
          const sid = txt(it, 'service')
          if (sid) {
            try {
              ctrib = soDigitos(txt($app.findRecordById('services', sid), 'ctrib_nac'))
            } catch (_) {}
          }
          if (!ctrib) ctrib = ctribNacPadrao
          if (!ctribPrimeiro) ctribPrimeiro = ctrib
          if (!ctrib || ctrib.length !== 6) {
            faltasTipo.push(
              'servico "' + (txt(it, 'name') || 's/nome') + '" sem codigo de tributacao',
            )
          }
          const desc = txt(it, 'service_description') || txt(it, 'name')
          if (desc) descricoes.push(desc)
        }

        if (!txt(st, 'inscricao_municipal')) faltasTipo.push('inscricao municipal ausente')
        if (!txt(st, 'municipio_codigo')) faltasTipo.push('codigo do municipio ausente')

        if (!faltasTipo.length) {
          payload = {
            numero: numero,
            serie: serie,
            competencia: new Date().toISOString().slice(0, 10),
            valor: Number(valorServicos.toFixed(2)),
            tomador_nome: nomeTomador,
            tomador_documento: docTomador,
            descricao: descricoes.join('; ').slice(0, 2000) || 'Servico prestado',
            ctrib_nac: ctribPrimeiro || ctribNacPadrao,
            nbs: txt(st, 'fiscal_nbs'),
            cst: txt(st, 'fiscal_cst') || '000',
            cclass_trib: txt(st, 'fiscal_cclass_trib') || '000001',
            cind_op: txt(st, 'fiscal_cind_op') || '050101',
            order_code: codigo,
          }
        }
      }

      if (faltasTipo.length) {
        for (let f = 0; f < faltasTipo.length; f++) faltas.push(tipo + ': ' + faltasTipo[f])
        continue
      }

      try {
        const col = $app.findCollectionByNameOrId('fiscal_queue')
        const rec = new Record(col)
        rec.set('order', osId)
        rec.set('order_code', codigo)
        rec.set('document_type', tipo)
        rec.set('series', serie)
        rec.set('number', numero)
        rec.set('status', 'pendente')
        rec.set('attempts', 0)
        rec.set('payload', JSON.stringify(payload).slice(0, 199000))
        $app.save(rec)
        criados.push(tipo + ' n' + numero + ' s' + serie)

        if (!serieTeste) {
          try {
            st.set(tipo === 'nfse' ? 'fiscal_next_nfse' : 'fiscal_next_nfe', numero + 1)
            $app.save(st)
          } catch (_) {}
        }
      } catch (errSave) {
        faltas.push(tipo + ': erro ao gravar na fila (' + String(errSave).slice(0, 80) + ')')
      }
    }

    // ---- estado da OS (com TRAVA 2 antilaco)
    const faltasTexto = faltas.length ? faltas.join(' | ').slice(0, 4900) : ''
    const faltasAntes = String(os.getString('fiscal_missing') || '')

    // Se nada entrou na fila e o texto de faltas nao muda, NAO salva: salvar
    // aqui reentraria neste mesmo hook e viraria laco.
    if (!criados.length && faltasTexto === faltasAntes) return e.next()
    try {
      if (criados.length) os.set('fiscal_status', 'processando')
      os.set('fiscal_missing', faltasTexto)
      os.set('fiscal_hook_em', assinatura)
      $app.save(os)
    } catch (_) {}

    console.log(
      '[FATURAR-FISCAL] OS ' +
        codigo +
        ' doc=' +
        doc +
        ' criados=[' +
        criados.join(', ') +
        '] faltas=[' +
        faltas.join(' ; ') +
        ']',
    )
  } catch (err) {
    console.log('[FATURAR-FISCAL] erro: ' + String(err).slice(0, 200))
  }
  return e.next()
}, 'orders')
