// Botao de faturar -> fila fiscal. Arquivo unico, sem require de outro hook
// (o JSVM do PocketBase trata cada arquivo isolado).
//
// PEDIDO DO RAPHAEL (24/12/2026): "liga botao faturar na rota".
// Ordem que ele confirmou: NCM -> botao faturar -> NFS-e serie 2 -> NF-e.
//
// O orders_faturar.js JA grava, ao faturar:
//   fiscal_document = 'nfe' | 'nfse' | 'nfse_nfe' | 'romaneio'
//   fiscal_status   = 'pendente_dados'   (romaneio: 'nao_emitido')
//
// HISTORICO DOS DEFEITOS QUE ESTE ARQUIVO JA TEVE (nao repetir):
//  24/12 — laco infinito: salvar a OS aqui reentrava no hook e derrubou o
//          backend. Resolvido com duas travas.
//  28/12 — a trava 1 deixava a OS FATURADA e SEM NOTA na fila, sem erro, quando
//          a assinatura `fiscal_hook_em` vinha de um faturamento anterior.
//          Agora a trava so bloqueia se ja existe documento VIVO na fila.
//  28/12 — o destinatario ia sem `codigo_municipio` e o worker preenchia
//          3550308 (Sao Paulo) para todo mundo. Cliente de outra cidade saia
//          com municipio errado na nota — rejeicao certa na SEFAZ e dado
//          fiscal errado. Agora o codigo IBGE vem do cadastro ou da tabela.
//
// REGRAS DE SEGURANCA:
//  - romaneio nao e documento fiscal: ignorado.
//  - faltando dado (NCM, CEST para item com ST, CPF/CNPJ do cliente, codigo de
//    tributacao do servico): NAO enfileira. Grava a lista em `fiscal_missing` e
//    mantem `pendente_dados`, para a tela de emissao mostrar o que falta.
//  - idempotente: se ja existe item vivo na fila para a mesma OS e documento,
//    nao cria outro.
//  - serie de teste: usa a serie 2 quando settings.fiscal_serie_teste for true.
//
// NAO transmite nada. Quem assina e transmite e o worker da VPS.

// Codigo IBGE dos municipios que a RPA atende hoje. A chave e "NOME|UF" em
// maiusculas. Fonte: IBGE (codigos-dos-municipios). A lista cresce conforme
// aparecem clientes novos; se o municipio nao estiver aqui, o payload vai SEM
// codigo e o worker usa o do emitente — que esta errado, mas e o que ele faz
// hoje. Por isso, quando nao achar, grava a falta em `fiscal_missing` para a
// tela pedir o dado, em vez de emitir com municipio chutado.
const MUNICIPIOS_IBGE = {
  'SAO PAULO|SP': '3550308',
  'CAIEIRAS|SP': '3509007',
  'FRANCO DA ROCHA|SP': '3516408',
  'FRANCISCO MORATO|SP': '3516309',
  'MAIRIPORA|SP': '3528502',
  'CAJAMAR|SP': '3509205',
  'GUARULHOS|SP': '3518800',
  'OSASCO|SP': '3534401',
  'CARAPICUIBA|SP': '3510609',
  'BARUERI|SP': '3505708',
  'COTIA|SP': '3513009',
  'TABOAO DA SERRA|SP': '3552809',
  'EMBU DAS ARTES|SP': '3515004',
  'SANTO ANDRE|SP': '3547809',
  'SAO BERNARDO DO CAMPO|SP': '3548708',
  'SAO CAETANO DO SUL|SP': '3548807',
  'DIADEMA|SP': '3513801',
  'MOGI DAS CRUZES|SP': '3530607',
  'SUZANO|SP': '3552502',
  'SANTA ISABEL|SP': '3546801',
  'ARUJA|SP': '3503901',
  'JUNDIAI|SP': '3525904',
  'CAMPINAS|SP': '3509502',
  'SOROCABA|SP': '3552205',
  'SANTOS|SP': '3548500',
}

// Normaliza nome de municipio para casar com a tabela: maiusculas, sem acento,
// sem espacos duplicados. "São Paulo" e "SAO PAULO" tem que dar o mesmo.
function chaveMunicipio(cidade, uf) {
  const semAcento = String(cidade || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim()
  return (
    semAcento +
    '|' +
    String(uf || '')
      .toUpperCase()
      .trim()
  )
}

onRecordAfterUpdateSuccess((e) => {
  try {
    const os = e.record
    const doc = String(os.getString('fiscal_document') || '')
    const statusOs = String(os.getString('fiscal_status') || '')

    if (!doc || doc === 'romaneio') return e.next()
    if (statusOs !== 'pendente_dados') return e.next()

    // TRAVA 1 (antilaco) — CONDICIONAL.
    // Bloqueia reentrada APENAS quando o trabalho ja esta feito, ou seja,
    // quando existe documento vivo na fila para esta OS. Se nao existe nada
    // vivo, deixa passar: e exatamente o caso de "faturou e nao emitiu".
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
        // Se nao consegui conferir, mantenho o comportamento antigo
        // (bloqueia): um laco infinito derruba o backend, e isso e pior que
        // uma nota a menos.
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
    } catch (_) {
      st = null
    }
    if (!st) return e.next()

    let serieTeste = true
    if (st.get('fiscal_serie_teste') === false) serieTeste = false

    // ---- itens da OS
    let itensOs = []
    try {
      itensOs = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 500, 0, {
        o: osId,
      })
    } catch (_) {
      itensOs = []
    }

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
      } catch (_) {
        cli = null
      }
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
      } catch (_) {
        jaTem = false
      }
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
            prod = null
          }
          if (!prod) continue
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

        // ---- endereco do destinatario + codigo IBGE do municipio
        //
        // O codigo do municipio NAO pode ser chutado: a NF-e exige a
        // localizacao real do destinatario, e o worker preenchia 3550308
        // (Sao Paulo) para qualquer cliente de fora. Nesta OS (PED-0013) a
        // cliente e de Caieiras, e a nota sairia com municipio de Sao Paulo.
        const cidadeCli = cli ? txt(cli, 'address_city') : ''
        const ufCli = cli ? txt(cli, 'address_state') : ''
        let codMunCli = cli ? soDigitos(txt(cli, 'address_codigo_municipio')) : ''
        if (!codMunCli && cidadeCli) {
          codMunCli = MUNICIPIOS_IBGE[chaveMunicipio(cidadeCli, ufCli)] || ''
        }
        if (!codMunCli) {
          faltasTipo.push(
            'cliente sem codigo IBGE do municipio (' +
              (cidadeCli || 'cidade nao informada') +
              '/' +
              (ufCli || 'UF nao informada') +
              ')',
          )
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
                cidade: cidadeCli || 'SAO PAULO',
                uf: ufCli || 'SP',
                cep: cli ? soDigitos(txt(cli, 'address_zip')) : '',
                codigo_municipio: codMunCli,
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
            } catch (_) {
              ctrib = ''
            }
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

    // Se nada entrou na fila E o texto de faltas nao muda, NAO salva: salvar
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
