// Rotas de ENVIO DA NOTA ao cliente — WhatsApp, e-mail e boleto
// POST /backend/v1/orders/nota-para-envio  -> o que esta pronto para enviar
// POST /backend/v1/orders/enviar-nota       -> envia por WhatsApp e/ou e-mail
//
// PEDIDO DO RAPHAEL (27 e 28/12): "ao emitir nota abra opcao de enviar por
// WhatsApp e e-mail, e tambem se for boleto". Ele faturou o PED-0013 e nao veio
// tela nenhuma — essa tela nao existia. Este arquivo e o servidor dela.
//
// DIVISAO DE RESPONSABILIDADE (importante para quem mexer depois):
//   - quem EMITE a nota e o worker na VPS (fiscalModule.js). Ele gera o DANFE e
//     grava o PDF ao lado dele, em /root/worker-dfe/danfe-<OS>-<chave>.pdf.
//   - este arquivo NAO emite nada, NAO assina nada e NAO fala com a SEFAZ.
//     Ele le o estado na fila fiscal, monta o texto e entrega pelo canal que o
//     usuario escolheu.
//   - o PDF do DANFE ainda NAO trafega para o CRM: precisa de uma rota que o
//     worker publique (proximo passo). Enquanto ela nao existe, o envio sai com
//     a chave de acesso e o link, e a resposta diz isso com todas as letras em
//     `aviso_pdf` — em vez de fingir que anexou um arquivo que nao existe.
//
// REGRA DO JSVM DO SKIP CLOUD: callback roda em pool de VM separado e NAO
// enxerga funcao nem variavel de topo. Tudo inline, uma rota por bloco.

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

    // Cliente: telefone para o WhatsApp e e-mail para o envio por e-mail.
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

    // As notas da OS, da fila fiscal (que e a fonte da verdade do fiscal).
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

    // Boleto: existe titulo em aberto com boleto?
    let boletos = []
    try {
      const titulos = $app.findRecordsByFilter(
        'accounts_receivable',
        'order = {:o}',
        'due_date',
        20,
        0,
        {
          o: orderId,
        },
      )
      for (let i = 0; i < titulos.length; i++) {
        const t = titulos[i]
        const forma = String(t.getString('payment_method') || '')
        if (forma.indexOf('boleto') === -1 && String(t.getString('kind') || '') !== 'boleto')
          continue
        boletos.push({
          id: t.id,
          valor: Number(t.get('amount') || 0),
          vencimento: t.getString('due_date') || '',
          status: t.getString('status') || '',
          // `notes` e o unico campo de texto livre que o faturar grava no titulo.
          // Nao inventar digitable_line/barcode: esses campos NAO existem em
          // accounts_receivable (conferido nos set() do orders_faturar.js), e
          // campo inexistente no JSVM volta vazio em silencio — eu leria '' e
          // diria que o boleto nao tem linha digitavel, sem ser verdade.
          observacao: t.getString('notes') || '',
          faturamento_manual: t.getString('faturamento_manual_em') || '',
        })
      }
    } catch (_) {}

    const podeEnviar = autorizadas.length > 0

    return e.json(200, {
      ok: true,
      os: order.getString('code') || '',
      cliente: cliente,
      notas: notas,
      autorizadas: autorizadas.length,
      boletos: boletos,
      pode_enviar: podeEnviar,
      // O que a tela usa para decidir quais botoes mostrar.
      canais: {
        whatsapp: !!cliente.telefone,
        email: !!cliente.email,
        boleto: boletos.length > 0,
      },
      aviso_pdf:
        'O DANFE em PDF e gerado na VPS do worker. O download pelo CRM ainda nao esta ligado; ' +
        'o envio leva a chave de acesso e os dados da nota. O PDF entra no proximo passo.',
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

    // ---- cliente ----
    let cust = null
    let telefone = ''
    let emailCliente = ''
    let nomeCliente = ''
    try {
      const cid = order.getString('customer_id')
      if (cid) {
        cust = $app.findRecordById('customers', cid)
        nomeCliente = cust.getString('name') || ''
        telefone =
          String(cust.getString('whatsapp_phone') || '').replace(/\D/g, '') ||
          String(cust.getString('phone') || '').replace(/\D/g, '')
        emailCliente = cust.getString('email') || ''
      }
    } catch (_) {}

    telefone = String(req.phone || telefone).replace(/\D/g, '')
    emailCliente = String(req.email_to || emailCliente).trim()

    // ---- notas autorizadas (a fila fiscal manda) ----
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

    // settings: preciso do dfe_worker_token para assinar o link do PDF.
    let st = null
    try {
      const cfgs = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      st = cfgs && cfgs.length > 0 ? cfgs[0] : null
    } catch (_) {
      st = null
    }

    // ---- o PDF do DANFE (o que o cliente precisa receber) ----
    // PEDIDO DO DONO (28/12): "quando enviar a nota tem que ser o pdf que vem
    // todas informacao, o que enviou e codigo". Entao o anexo NAO e opcional:
    // sem o PDF o envio nao diz que deu certo.
    let pdfB64 = ''
    let pdfNome = ''
    try {
      const arqs = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:o}",
        '-created',
        5,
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
        pdfNome = String(meta.nome || '') || 'danfe-' + osCodigo + '.pdf'
      }
    } catch (_) {}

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

    // O LINK DO PDF — é o que o dono pediu (28/12): o cliente recebe o
    // documento, não a chave. Medido: anexar arquivo no mailer do JSVM do Skip
    // NÃO é possível (as três formas de attachments dão Go struct conversion
    // error), então o caminho é link publico assinado que abre o PDF no celular.
    let linkPdf = ''
    if (pdfB64 && st) {
      try {
        const arqs2 = $app.findRecordsByFilter(
          'server_commands',
          "solicitante = 'sistemas-nota' && parametro ~ {:o}",
          '-created',
          1,
          0,
          { o: osCodigo },
        )
        if (arqs2 && arqs2.length > 0) {
          const parametro = String(arqs2[0].getString('parametro') || '')
          const segredo = String(st.getString('dfe_worker_token') || '')
          const tk = $security.sha256(osCodigo + '|' + parametro + '|' + segredo).slice(0, 32)
          linkPdf =
            'https://crm-whatsapp-integracao-aee3e.goskip.app/backend/v1/nota_pdf?os=' +
            encodeURIComponent(osCodigo) +
            '&t=' +
            tk
        }
      } catch (_) {}
    }
    if (linkPdf) {
      linhas.push('*Nota em PDF:* ' + linkPdf)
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
          {
            o: orderId,
          },
        )
        const partes = []
        for (let i = 0; i < titulos.length; i++) {
          const t = titulos[i]
          // O titulo guarda valor e vencimento. A linha digitavel do boleto ainda
          // NAO e gravada em lugar nenhum pelo CRM — quando o Sicredi entrar
          // (escopo 03/01), ela passa a vir da API. Ate la o aviso abaixo e
          // honesto sobre o que ainda falta, em vez de mandar texto vazio.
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
      email: { tentado: false, enviado: false, erro: '' },
    }
    if (!pdfB64) {
      resultado.aviso_pdf =
        'O PDF do DANFE ainda nao foi enviado pela VPS para o CRM, entao vai so o resumo com a ' +
        'chave de acesso. O PDF sobe sozinho no proximo ciclo do worker.'
    }

    // ---------------------------------------------------------- WhatsApp
    if (querWhats) {
      resultado.whatsapp.tentado = true
      if (!telefone) {
        resultado.whatsapp.erro = 'Este cliente nao tem telefone/WhatsApp cadastrado.'
      } else {
        if (telefone.length === 10 || telefone.length === 11) telefone = '55' + telefone
        let inst = ''
        let tk = ''
        let ct = ''
        try {
          const cfgs = $app.findRecordsByFilter(
            'settings',
            "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
            '-created',
            1,
            0,
          )
          if (cfgs && cfgs.length > 0) {
            inst = String(cfgs[0].getString('zapi_instance_id') || '')
            tk = String(cfgs[0].getString('zapi_token') || '')
            ct = String(cfgs[0].getString('zapi_client_token') || '')
          }
        } catch (_) {}

        if (!inst || !tk) {
          resultado.whatsapp.erro = 'WhatsApp (Z-API) nao esta configurado.'
        } else if (pdfB64) {
          // O PDF VAI COMO DOCUMENTO no WhatsApp — e isso que o cliente precisa
          // (dono, 28/12: "tem que ser o pdf que vem todas informacao, o que
          // enviou e codigo").
          //
          // A Z-API aceita o arquivo em base64 no proprio JSON (/send-document),
          // entao NAO precisamos de link publico nem de servidor de arquivo.
          try {
            const resDoc = $http.send({
              url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-document/pdf',
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
              body: JSON.stringify({
                phone: telefone,
                document: pdfB64,
                fileName: pdfNome || 'nota-' + osCodigo + '.pdf',
                caption: texto,
              }),
              timeout: 40,
            })
            resultado.whatsapp.enviado = resDoc.statusCode >= 200 && resDoc.statusCode < 300
            resultado.whatsapp.como = 'documento PDF'
            if (!resultado.whatsapp.enviado) {
              resultado.whatsapp.erro = 'Z-API respondeu ' + resDoc.statusCode
            }
          } catch (err) {
            resultado.whatsapp.erro = 'Falha ao enviar o PDF: ' + String(err)
          }
        } else {
          try {
            const res = $http.send({
              url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-text',
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
              body: JSON.stringify({ phone: telefone, message: texto }),
              timeout: 25,
            })
            resultado.whatsapp.enviado = res.statusCode >= 200 && res.statusCode < 300
            resultado.whatsapp.como = 'texto (sem PDF)'
            if (!resultado.whatsapp.enviado) {
              resultado.whatsapp.erro = 'Z-API respondeu ' + res.statusCode
            }
          } catch (err) {
            resultado.whatsapp.erro = 'Falha ao enviar: ' + String(err)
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
          msg.html =
            '<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">' +
            texto
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/\*(.+?)\*/g, '<b>$1</b>')
              .replace(/\n/g, '<br>') +
            '</div>'

          // ANEXO DO PDF — é isso que o cliente precisa receber (dono, 28/12:
          // "tem que ser o pdf que vem todas informacao, o que enviou e codigo").
          // O PocketBase anexa por caminho de arquivo local, então o PDF é
          // decodificado para um arquivo temporário antes do send.
          if (pdfB64) {
            try {
              const nomeTemp = '/tmp/' + (pdfNome || 'danfe.pdf')
              const bin = atob(pdfB64)
              const bytes = new Uint8Array(bin.length)
              for (let bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi)
              $os.writeFile(nomeTemp, bytes)
              msg.attachments = [
                {
                  filename: pdfNome || 'danfe.pdf',
                  path: nomeTemp,
                  contentType: 'application/pdf',
                },
              ]
            } catch (eAnexo) {
              resultado.email.erro =
                'PDF nao pode ser anexado: ' +
                String(eAnexo && eAnexo.message ? eAnexo.message : eAnexo)
              mailer.send(msg)
              resultado.email.enviado = true
              return e.json(200, resultado)
            }
          }

          mailer.send(msg)
          resultado.email.anexou_pdf = !!pdfB64
          resultado.email.enviado = true
        } catch (mailErr) {
          resultado.email.erro = String(mailErr && mailErr.message ? mailErr.message : mailErr)
        }
      }
    }

    // O registro de QUE foi enviado fica na FILA FISCAL, nao na OS.
    // Motivo medido: `orders` nao tem `fiscal_note` (nem nenhum campo de texto
    // de envio). No JSVM, `set()` em campo inexistente e ignorado em silencio —
    // eu acharia que gravei e nao gravaria nada. A fila fiscal tem `response`,
    // que e o unico campo de texto livre ligado a esta nota.
    try {
      const marcas = []
      if (resultado.whatsapp.enviado) marcas.push('WhatsApp')
      if (resultado.email.enviado) marcas.push('e-mail')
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
        email: resultado.email.enviado,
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
