// Rotas de ENVIO DA NOTA ao cliente — WhatsApp, e-mail e boleto
// POST /backend/v1/orders/nota-para-envio  -> o que esta pronto para enviar
// POST /backend/v1/orders/enviar-nota       -> envia por WhatsApp e/ou e-mail
//
// PEDIDO DO RAPHAEL (27 e 28/12): "ao emitir nota abra opcao de enviar por
// WhatsApp e email, e tambem se for boleto" e depois "quando enviar a nota tem
// que ser o pdf que vem todas informacao, o que enviou e codigo".
//
// DIVISAO DE RESPONSABILIDADE (importante para quem mexer depois):
//   - quem EMITE a nota e o worker na VPS (fiscalModule.js). Ele gera o DANFE,
//     grava o PDF ao lado dele e SOBE para o CRM na rota /nota_arquivo.
//   - este arquivo NAO emite, NAO assina e NAO fala com a SEFAZ. Le o estado na
//     fila fiscal, pega o PDF ja guardado e entrega pelo canal escolhido.
//
// O QUE EU APRENDI AQUI (28/12, medido e nao suposto):
//   1) ANEXAR PDF NO E-MAIL NAO E POSSIVEL neste ambiente. Medi de novo em
//      28/12 DEPOIS de configurar SMTP proprio (para saber se era o relay ou o
//      binding): as tres formas de `attachments` recusam igual, com
//      "Go struct conversion error ... could not convert ... to io.Reader". O
//      problema e o binding do JSVM, nao o servidor de e-mail.
//      POR ISSO o e-mail leva o LINK assinado do PDF (abre no celular sem
//      login) e o PDF completo vai ANEXADO no WhatsApp, onde funciona.
//      A resposta diz `anexou_pdf: false` em vez de fingir.
//   2) A Z-API SO aceita Base64 com data URI ("data:application/pdf;base64,").
//      Base64 puro devolve 200 e o WhatsApp NAO entrega — foi assim que a nota
//      da Natalia chegou "da mesma forma" na primeira tentativa.
//   3) `findRecordsByFilter` em `server_commands` com sort `-created` devolve
//      VAZIO sem erro. Por isso nenhuma consulta aqui usa sort.
//
// REGRA DO JSVM: callback roda em pool de VM separado e NAO enxerga funcao nem
// variavel de topo. Tudo inline, uma rota por bloco.

// ------------------------------------------------------- 1. O QUE HA PARA ENVIAR
routerAdd(
  'POST',
  '/backend/v1/orders/nota-para-envio',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id e obrigatorio' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { ok: false, error: 'OS nao encontrada: ' + String(err) })
    }
    const osCodigo = order.getString('code') || ''

    let cliente = { nome: '', telefone: '', email: '', documento: '' }
    try {
      const cid = order.getString('customer_id')
      if (cid) {
        const c = $app.findRecordById('customers', cid)
        cliente.nome = c.getString('name') || ''
        cliente.telefone =
          String(c.getString('whatsapp_phone') || '').replace(/\D/g, '') ||
          String(c.getString('phone') || '').replace(/\D/g, '')
        cliente.email = c.getString('email') || ''
        cliente.documento = c.getString('document') || c.getString('cpf_cnpj') || ''
      }
    } catch (_) {}

    let notas = []
    try {
      const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '-created', 10, 0, {
        o: orderId,
      })
      for (let i = 0; i < fila.length; i++) {
        const r = fila[i]
        notas.push({
          id: r.id,
          tipo: r.getString('document_type'),
          numero: Number(r.get('number') || 0),
          serie: r.getString('series'),
          status: r.getString('status'),
          chave: r.getString('access_key') || '',
          protocolo: r.getString('protocol') || '',
          erro: r.getString('error_message') || '',
          autorizada: r.getString('status') === 'autorizada',
        })
      }
    } catch (_) {}

    const autorizadas = notas.filter(function (n) {
      return n.autorizada
    })

    // O PDF ja esta no CRM? (enviado pela VPS depois de gerar o DANFE)
    let temPdf = false
    let pdfNome = ''
    try {
      const arqs = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:o}",
        '',
        1,
        0,
        { o: osCodigo },
      )
      if (arqs && arqs.length > 0) {
        temPdf = String(arqs[0].getString('saida') || '').length > 0
        let meta = {}
        try {
          meta = JSON.parse(arqs[0].getString('meta') || '{}')
        } catch (_) {
          meta = {}
        }
        pdfNome = String(meta.nome || '')
      }
    } catch (_) {}

    let boletos = []
    try {
      const titulos = $app.findRecordsByFilter(
        'accounts_receivable',
        'order = {:o}',
        'due_date',
        20,
        0,
        { o: orderId },
      )
      for (let i = 0; i < titulos.length; i++) {
        const t = titulos[i]
        const forma = String(t.getString('payment_method') || '')
        if (forma.indexOf('boleto') === -1) continue
        boletos.push({
          id: t.id,
          valor: Number(t.get('amount') || 0),
          vencimento: t.getString('due_date') || '',
          status: t.getString('status') || '',
          observacao: t.getString('notes') || '',
        })
      }
    } catch (_) {}

    return e.json(200, {
      ok: true,
      os: osCodigo,
      cliente: cliente,
      notas: notas,
      autorizadas: autorizadas.length,
      boletos: boletos,
      tem_pdf: temPdf,
      pdf_nome: pdfNome,
      pode_enviar: autorizadas.length > 0,
      canais: {
        whatsapp: !!cliente.telefone,
        email: !!cliente.email,
        boleto: boletos.length > 0,
      },
      aviso_email: temPdf
        ? 'O PDF vai ANEXADO no WhatsApp. Por e-mail ele vai como LINK que abre o PDF no ' +
          'celular, porque anexar arquivo no e-mail nao funciona neste ambiente ' +
          '(medido: as tres formas de anexo recusam).'
        : 'O PDF ainda nao chegou ao CRM. O worker sobe sozinho no proximo ciclo.',
    })
  },
  $apis.requireAuth(),
)

// --------------------------------------------------------------- 2. ENVIAR
routerAdd(
  'POST',
  '/backend/v1/orders/enviar-nota',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id e obrigatorio' })

    const querWhats = !!req.whatsapp
    const querEmail = !!req.email
    const querBoleto = !!req.boleto
    if (!querWhats && !querEmail && !querBoleto) {
      return e.json(400, {
        ok: false,
        error: 'Escolha pelo menos um canal: WhatsApp, e-mail ou boleto.',
      })
    }

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { ok: false, error: 'OS nao encontrada: ' + String(err) })
    }
    const osCodigo = order.getString('code') || ''

    let telefone = ''
    let emailCliente = ''
    let nomeCliente = ''
    try {
      const cid = order.getString('customer_id')
      if (cid) {
        const cust = $app.findRecordById('customers', cid)
        nomeCliente = cust.getString('name') || ''
        telefone =
          String(cust.getString('whatsapp_phone') || '').replace(/\D/g, '') ||
          String(cust.getString('phone') || '').replace(/\D/g, '')
        emailCliente = cust.getString('email') || ''
      }
    } catch (_) {}

    telefone = String(req.phone || telefone).replace(/\D/g, '')
    emailCliente = String(req.email_to || emailCliente).trim()

    let autorizadas = []
    try {
      const fila = $app.findRecordsByFilter(
        'fiscal_queue',
        'order = {:o} && status = "autorizada"',
        '-created',
        10,
        0,
        { o: orderId },
      )
      autorizadas = fila || []
    } catch (_) {}

    if (autorizadas.length === 0) {
      return e.json(400, {
        ok: false,
        error:
          'Esta OS ainda nao tem nota autorizada. Nada a enviar — confira a fila fiscal em ' +
          osCodigo +
          '.',
        sem_nota: true,
      })
    }

    // ---- o PDF do DANFE ----
    let pdfB64 = ''
    let pdfNome = ''
    try {
      const arqs = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:o}",
        '',
        3,
        0,
        { o: osCodigo },
      )
      if (arqs && arqs.length > 0) {
        pdfB64 = String(arqs[0].getString('saida') || '')
        let meta = {}
        try {
          meta = JSON.parse(arqs[0].getString('meta') || '{}')
        } catch (_) {
          meta = {}
        }
        pdfNome = String(meta.nome || '') || 'nota-' + osCodigo + '.pdf'
      }
    } catch (_) {}

    // ---- link assinado para o PDF ----
    // O e-mail NAO anexa arquivo neste ambiente (medido de novo em 28/12 com
    // SMTP proprio: o defeito e o binding do JSVM, nao o servidor). Entao o
    // e-mail leva este LINK, que abre o PDF no celular sem login. O token e
    // sha256(os|parametro|segredo) e a rota /nota_pdf confere — mesmo esquema
    // ja usado e testado. A assinatura e feita aqui, no servidor: o segredo
    // nunca sai daqui.
    let pdfLink = ''
    if (pdfB64) {
      try {
        const st = $app.findFirstRecordByFilter('settings', "id != ''")
        const segredo = String(st.getString('dfe_worker_token') || '').trim()
        const arqs = $app.findRecordsByFilter(
          'server_commands',
          "solicitante = 'sistemas-nota' && parametro ~ {:o}",
          '',
          1,
          0,
          { o: osCodigo },
        )
        if (segredo && arqs && arqs.length > 0) {
          const parametro = String(arqs[0].getString('parametro') || '')
          const tk = $security.sha256(osCodigo + '|' + parametro + '|' + segredo).slice(0, 32)
          pdfLink =
            'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev' +
            '/backend/v1/nota_pdf?os=' +
            encodeURIComponent(osCodigo) +
            '&t=' +
            tk
        }
      } catch (_) {}
    }

    // ---- texto da mensagem ----
    const linhas = []
    linhas.push('*' + (nomeCliente || 'Cliente') + '*, segue a nota da OS ' + osCodigo + '.')
    linhas.push('')
    for (let i = 0; i < autorizadas.length; i++) {
      const n = autorizadas[i]
      const tipo = n.getString('document_type') === 'nfe' ? 'NF-e' : 'NFS-e'
      linhas.push(
        tipo +
          ' n ' +
          String(Number(n.get('number') || 0)) +
          '/' +
          String(n.getString('series') || '') +
          (n.getString('access_key') ? '\nChave: ' + n.getString('access_key') : ''),
      )
      linhas.push('')
    }

    let textoBoleto = ''
    if (querBoleto) {
      try {
        const titulos = $app.findRecordsByFilter(
          'accounts_receivable',
          'order = {:o}',
          'due_date',
          20,
          0,
          { o: orderId },
        )
        const partes = []
        for (let i = 0; i < titulos.length; i++) {
          const t = titulos[i]
          partes.push(
            'Vencimento ' +
              String(t.getString('due_date') || '') +
              ' — R$ ' +
              Number(t.get('amount') || 0)
                .toFixed(2)
                .replace('.', ',') +
              ' (' +
              String(t.getString('status') || 'pendente') +
              ')',
          )
        }
        if (partes.length > 0) {
          textoBoleto = '\n*Boleto:*\n' + partes.join('\n\n')
          textoBoleto += '\n\nA linha digitavel vai num aviso separado assim que o banco liberar.'
        }
      } catch (_) {}
    }
    if (textoBoleto) linhas.push(textoBoleto)

    if (pdfLink) {
      linhas.push('')
      linhas.push('*Baixe o PDF da nota aqui:*')
      linhas.push(pdfLink)
    }

    linhas.push('')
    linhas.push('Qualquer duvida e so chamar.')

    const texto = linhas.join('\n')
    const assunto = 'Nota da OS ' + osCodigo + ' — RPA Auto Parts'

    const resultado = {
      ok: true,
      os: osCodigo,
      tem_pdf: !!pdfB64,
      pdf_nome: pdfNome,
      whatsapp: { tentado: false, enviado: false, erro: '' },
      email: { tentado: false, enviado: false, erro: '', anexou_pdf: false },
    }
    if (!pdfB64) {
      resultado.aviso_pdf =
        'O PDF do DANFE ainda nao chegou ao CRM. O worker sobe sozinho no proximo ciclo; ate la ' +
        'vai o resumo com a chave.'
    }

    // ---------------------------------------------------------- WhatsApp
    if (querWhats) {
      resultado.whatsapp.tentado = true
      if (!telefone) {
        resultado.whatsapp.erro = 'Este cliente nao tem telefone cadastrado.'
      } else {
        let st = null
        try {
          st = $app.findFirstRecordByFilter('settings', "id != ''")
        } catch (_) {
          st = null
        }
        // OPS: `zapi_instance_id` — NAO `zapi_instance`. Em 28/12 eu reescrevi esta
        // rota com o nome errado e o envio recusou com "Z-API nao configurada em
        // settings" mesmo com a Z-API funcionando (o dono viu no print). Os nomes
        // certos estao em whatsapp_test_zapi.js: zapi_instance_id / zapi_token /
        // zapi_client_token.
        const inst = st ? String(st.getString('zapi_instance_id') || '').trim() : ''
        const tok = st ? String(st.getString('zapi_token') || '').trim() : ''
        const cli = st ? String(st.getString('zapi_client_token') || '').trim() : ''

        if (!inst || !tok) {
          resultado.whatsapp.erro = 'Z-API nao configurada em settings.'
        } else {
          const base = 'https://api.z-api.io/instances/' + inst + '/token/' + tok
          const cab = { 'Content-Type': 'application/json' }
          if (cli) cab['Client-Token'] = cli

          const legenda =
            (nomeCliente || 'Ola') +
            ', segue a nota fiscal da OS ' +
            osCodigo +
            '. Qualquer duvida e so chamar.'

          try {
            if (pdfB64) {
              // Documento com o PDF. A Z-API exige DATA URI, nao base64 puro.
              const resp = $http.send({
                url: base + '/send-document/pdf',
                method: 'POST',
                headers: cab,
                body: JSON.stringify({
                  phone: telefone,
                  document: 'data:application/pdf;base64,' + pdfB64,
                  fileName: pdfNome || 'nota-' + osCodigo + '.pdf',
                  caption: legenda,
                }),
                timeout: 60,
              })
              if (resp.statusCode >= 200 && resp.statusCode < 300) {
                resultado.whatsapp.enviado = true
                resultado.whatsapp.como = 'documento'
              } else {
                resultado.whatsapp.erro =
                  'Z-API respondeu ' +
                  resp.statusCode +
                  ': ' +
                  String(resp.body || '').slice(0, 200)
              }
            } else {
              const resp = $http.send({
                url: base + '/send-text',
                method: 'POST',
                headers: cab,
                body: JSON.stringify({ phone: telefone, message: texto }),
                timeout: 60,
              })
              if (resp.statusCode >= 200 && resp.statusCode < 300) {
                resultado.whatsapp.enviado = true
                resultado.whatsapp.como = 'texto'
              } else {
                resultado.whatsapp.erro =
                  'Z-API respondeu ' +
                  resp.statusCode +
                  ': ' +
                  String(resp.body || '').slice(0, 200)
              }
            }
          } catch (wErr) {
            resultado.whatsapp.erro = String(wErr && wErr.message ? wErr.message : wErr)
          }
        }
      }
    }

    // ------------------------------------------------------------- e-mail
    if (querEmail) {
      resultado.email.tentado = true
      if (!emailCliente) {
        resultado.email.erro = 'Este cliente nao tem e-mail cadastrado.'
      } else {
        try {
          const mailer = $app.newMailClient()
          const msg = new MailerMessage()
          msg.from = {
            address: $app.settings().meta.senderAddress || 'noreply@mail.goskip.dev',
            name: $app.settings().meta.senderName || 'RPA Auto Parts',
          }
          msg.to = [{ address: emailCliente }]
          msg.subject = assunto
          msg.text = texto.replace(/\*+/g, '')
          // DEFEITO QUE O DONO VIU (28/12): o link NAO era clicavel — tinha que
          // copiar e colar no navegador. Causa: a URL contem `&` e o escape de
          // HTML trocava `&` por `&amp;` ANTES da comparacao, entao
          // `replace(pdfLink, ...)` nunca encontrava o endereco e a ancora nunca
          // era criada. O texto saia com a URL crua, sem <a href>.
          //
          // Correcao: guardar a URL atras de um MARCADOR antes de escapar e
          // trocar o marcador pela ancora DEPOIS do escape.
          const MARCA_PDF = '@@LINK_PDF@@'
          let htmlTexto = texto
          if (pdfLink) htmlTexto = htmlTexto.split(pdfLink).join(MARCA_PDF)
          htmlTexto = htmlTexto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          if (pdfLink) {
            htmlTexto = htmlTexto
              .split(MARCA_PDF)
              .join(
                '<a href="' +
                  pdfLink +
                  '" style="display:inline-block;padding:10px 18px;background:#1d4ed8;' +
                  'color:#ffffff;border-radius:6px;text-decoration:none;font-weight:bold">' +
                  'Abrir o PDF da nota</a>',
              )
          }
          msg.html =
            '<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">' +
            htmlTexto.replace(/\*(.+?)\*/g, '<b>$1</b>').replace(/\n/g, '<br>') +
            '</div>'
          mailer.send(msg)
          // O anexo nao e possivel neste ambiente (medido). Fica registrado na
          // resposta para a tela avisar, em vez de o usuario achar que o PDF
          // foi por e-mail.
          resultado.email.anexou_pdf = false
          resultado.email.link_pdf = pdfLink
          resultado.email.enviado = true
        } catch (mailErr) {
          resultado.email.erro = String(mailErr && mailErr.message ? mailErr.message : mailErr)
        }
      }
    }

    // Registro de envio: fica na fila fiscal. `orders` NAO tem campo de envio
    // (set em campo inexistente e ignorado em silencio no JSVM).
    try {
      const marcas = []
      if (resultado.whatsapp.enviado) {
        marcas.push('WhatsApp (' + (resultado.whatsapp.como || 'texto') + ')')
      }
      if (resultado.email.enviado) marcas.push('e-mail (com link do PDF)')
      if (marcas.length > 0 && autorizadas.length > 0) {
        const alvo = autorizadas[0]
        const quando = new Date().toISOString()
        alvo.set('response', 'ENVIADA AO CLIENTE por ' + marcas.join(' + ') + ' em ' + quando)
        $app.save(alvo)
        resultado.registrado_em = quando
      }
    } catch (_) {}

    console.log(
      '[NOTA-ENVIADA]',
      JSON.stringify({
        os: osCodigo,
        whatsapp: resultado.whatsapp.enviado,
        como: resultado.whatsapp.como || '',
        email: resultado.email.enviado,
        tem_pdf: !!pdfB64,
        link: !!pdfLink,
        erro_w: resultado.whatsapp.erro || null,
        erro_e: resultado.email.erro || null,
      }),
    )

    resultado.ok =
      (!querWhats || resultado.whatsapp.enviado) && (!querEmail || resultado.email.enviado)
    return e.json(200, resultado)
  },
  $apis.requireAuth(),
)
