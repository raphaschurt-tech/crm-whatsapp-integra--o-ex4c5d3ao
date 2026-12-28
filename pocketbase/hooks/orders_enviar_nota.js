// Rotas de ENVIO DA NOTA ao cliente — WhatsApp, e-mail e boleto
// POST /backend/v1/orders/nota-para-envio  -> o que esta pronto para enviar
// POST /backend/v1/orders/enviar-nota       -> envia por WhatsApp e/ou e-mail
//
// CORRECAO DE 28/12 — O CLIENTE RECEBIA SO A NOTA DO PRODUTO.
// O dono viu: "eu não tinha notado que a nota de serviço não foi junto, então
// agora antes do cancelamento temos que enviar a nota de serviço junto com a de
// produto por que a OS tem serviço e produto".
//
// Causa: esta rota pegava o PRIMEIRO registro de `server_commands` que casasse
// com a OS e mandava so ele. O worker grava DOIS arquivos por OS — `danfe`
// (produto) e `nfse-doc` (servico) — e eu usava o primeiro que viesse.
// Agora carrega todos, separa por tipo e envia os dois:
//   - WhatsApp: duas mensagens de documento (a Z-API aceita uma por chamada);
//   - e-mail: dois botoes, um por documento (o ambiente nao anexa arquivo).
//
// LIMITE HONESTO: o e-mail NAO anexa arquivo neste ambiente. Medi as tres formas
// de `attachments` de novo com SMTP proprio e todas recusam ("could not convert
// ... to io.Reader"): o defeito e o binding do JSVM, nao o servidor. Por isso o
// e-mail leva LINK assinado de cada documento, que abre no celular sem login.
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

    // OS DOCUMENTOS — os dois tipos, separados
    let temPdf = false
    let pdfNome = ''
    let temPdfNfse = false
    let pdfNfseNome = ''
    try {
      const arqs = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:o}",
        '',
        10,
        0,
        { o: osCodigo },
      )
      for (let i = 0; i < arqs.length; i++) {
        let meta = {}
        try {
          meta = JSON.parse(arqs[i].getString('meta') || '{}')
        } catch (_) {
          meta = {}
        }
        const tp = String(meta.tipo || '')
        const saida = String(arqs[i].getString('saida') || '')
        if (!saida) continue
        if (tp === 'nfse-doc') {
          if (!temPdfNfse) {
            temPdfNfse = true
            pdfNfseNome = String(meta.nome || '') || 'nfse-' + osCodigo + '.pdf'
          }
        } else if (!temPdf) {
          temPdf = true
          pdfNome = String(meta.nome || '') || 'danfe-' + osCodigo + '.pdf'
        }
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
      tem_pdf_nfse: temPdfNfse,
      pdf_nfse_nome: pdfNfseNome,
      pode_enviar: autorizadas.length > 0,
      canais: {
        whatsapp: !!cliente.telefone,
        email: !!cliente.email,
        boleto: boletos.length > 0,
      },
      aviso_email:
        'O WhatsApp vai com os PDFs anexados (produto e servico). Por e-mail vao os LINKS ' +
        'de cada documento, porque anexar arquivo no e-mail nao funciona neste ambiente.',
      aviso_servico:
        temPdfNfse || autorizadas.length < 2
          ? ''
          : 'A nota de SERVICO foi autorizada mas o documento dela ainda nao chegou ao CRM. ' +
            'O worker gera e sobe no proximo ciclo; se demorar, confira o log do worker.',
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

    // ---- OS DOIS DOCUMENTOS ----
    // A OS tem SERVICO e PRODUTO: 'danfe' (produto) e 'nfse-doc' (servico).
    let pdfB64 = ''
    let pdfNome = ''
    let pdfNfseB64 = ''
    let pdfNfseNome = ''
    let parametroDanfe = ''
    let parametroNfse = ''
    try {
      const arqs = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:o}",
        '',
        10,
        0,
        { o: osCodigo },
      )
      for (let i = 0; i < arqs.length; i++) {
        let meta = {}
        try {
          meta = JSON.parse(arqs[i].getString('meta') || '{}')
        } catch (_) {
          meta = {}
        }
        const tp = String(meta.tipo || '')
        const saida = String(arqs[i].getString('saida') || '')
        if (!saida) continue
        const par = String(arqs[i].getString('parametro') || '')
        if (tp === 'nfse-doc') {
          if (!pdfNfseB64) {
            pdfNfseB64 = saida
            pdfNfseNome = String(meta.nome || '') || 'nfse-' + osCodigo + '.pdf'
            parametroNfse = par
          }
        } else if (!pdfB64) {
          pdfB64 = saida
          pdfNome = String(meta.nome || '') || 'danfe-' + osCodigo + '.pdf'
          parametroDanfe = par
        }
      }
    } catch (_) {}

    // ---- LINKS ASSINADOS (para o e-mail) ----
    let segredo = ''
    try {
      const stL = $app.findFirstRecordByFilter('settings', "id != ''")
      segredo = String(stL.getString('dfe_worker_token') || '').trim()
    } catch (_) {
      segredo = ''
    }
    let pdfLink = ''
    if (pdfB64 && segredo && parametroDanfe) {
      try {
        const tk = $security.sha256(osCodigo + '|' + parametroDanfe + '|' + segredo).slice(0, 32)
        pdfLink =
          'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev' +
          '/backend/v1/nota_pdf?os=' +
          encodeURIComponent(osCodigo) +
          '&t=' +
          tk
      } catch (_) {}
    }
    let pdfNfseLink = ''
    if (pdfNfseB64 && segredo && parametroNfse) {
      try {
        const tk2 = $security.sha256(osCodigo + '|' + parametroNfse + '|' + segredo).slice(0, 32)
        pdfNfseLink =
          'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev' +
          '/backend/v1/nota_pdf?os=' +
          encodeURIComponent(osCodigo) +
          '&t=' +
          tk2
      } catch (_) {}
    }

    // ---- TEXTO ----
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
      linhas.push('*Nota do produto (NF-e):*')
      linhas.push(pdfLink)
    }
    if (pdfNfseLink) {
      linhas.push('')
      linhas.push('*Nota do servico (NFS-e):*')
      linhas.push(pdfNfseLink)
    }

    linhas.push('')
    linhas.push('Qualquer duvida e so chamar.')

    const texto = linhas.join('\n')
    const assunto = 'Nota da OS ' + osCodigo + ' — RPA Auto Parts'

    const resultado = {
      ok: true,
      os: osCodigo,
      tem_pdf: !!pdfB64,
      tem_pdf_nfse: !!pdfNfseB64,
      pdf_nome: pdfNome,
      pdf_nfse_nome: pdfNfseNome,
      whatsapp: { tentado: false, enviado: false, erro: '' },
      email: { tentado: false, enviado: false, erro: '', anexou_pdf: false },
    }
    if (!pdfB64 && !pdfNfseB64) {
      resultado.aviso_pdf =
        'Nenhum PDF chegou ao CRM ainda. O worker gera e sobe no proximo ciclo; ate la vai o ' +
        'resumo com as chaves.'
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
        // OPS: `zapi_instance_id`. Em 28/12 eu reescrevi esta rota com
        // `zapi_instance` e o envio passou a recusar com "Z-API nao configurada"
        // mesmo com a Z-API funcionando. Os nomes certos estao em
        // whatsapp_test_zapi.js.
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
            if (pdfB64 || pdfNfseB64) {
              // A Z-API aceita UM documento por chamada: mando o do produto e,
              // se houver, o do servico logo depois. A OS tem os dois.
              let enviados = 0
              let erroUltimo = ''
              const pares = []
              if (pdfB64)
                pares.push({
                  b64: pdfB64,
                  nome: pdfNome || 'danfe-' + osCodigo + '.pdf',
                  cap: legenda,
                })
              if (pdfNfseB64)
                pares.push({
                  b64: pdfNfseB64,
                  nome: pdfNfseNome || 'nfse-' + osCodigo + '.pdf',
                  cap: 'Nota do servico (NFS-e) - OS ' + osCodigo,
                })
              for (let d = 0; d < pares.length; d++) {
                const resp = $http.send({
                  url: base + '/send-document/pdf',
                  method: 'POST',
                  headers: cab,
                  body: JSON.stringify({
                    phone: telefone,
                    document: 'data:application/pdf;base64,' + pares[d].b64,
                    fileName: pares[d].nome,
                    caption: pares[d].cap,
                  }),
                  timeout: 60,
                })
                if (resp.statusCode >= 200 && resp.statusCode < 300) enviados++
                else
                  erroUltimo =
                    'Z-API respondeu ' +
                    resp.statusCode +
                    ': ' +
                    String(resp.body || '').slice(0, 150)
              }
              if (enviados > 0) {
                resultado.whatsapp.enviado = true
                resultado.whatsapp.como =
                  enviados === 2 ? 'documentos (produto + servico)' : 'documento'
                resultado.whatsapp.documentos = enviados
              }
              if (erroUltimo) resultado.whatsapp.erro = erroUltimo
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
          // As URLs viram MARCADOR antes do escape de HTML: elas contem `&`, e
          // escapar `&` para `&amp;` antes da troca fazia a comparacao falhar e
          // o link saia cru (nao clicavel) — defeito que o dono viu em 28/12.
          const MARCA_PDF = '@@LINK_PDF@@'
          const MARCA_NFSE = '@@LINK_NFSE@@'
          let htmlTexto = texto
          if (pdfLink) htmlTexto = htmlTexto.split(pdfLink).join(MARCA_PDF)
          if (pdfNfseLink) htmlTexto = htmlTexto.split(pdfNfseLink).join(MARCA_NFSE)
          htmlTexto = htmlTexto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          if (pdfNfseLink) {
            htmlTexto = htmlTexto
              .split(MARCA_NFSE)
              .join(
                '<a href="' +
                  pdfNfseLink +
                  '" style="display:inline-block;padding:10px 18px;background:#15803d;' +
                  'color:#ffffff;border-radius:6px;text-decoration:none;font-weight:bold">' +
                  'Abrir a nota do servico (NFS-e)</a>',
              )
          }
          if (pdfLink) {
            htmlTexto = htmlTexto
              .split(MARCA_PDF)
              .join(
                '<a href="' +
                  pdfLink +
                  '" style="display:inline-block;padding:10px 18px;background:#1d4ed8;' +
                  'color:#ffffff;border-radius:6px;text-decoration:none;font-weight:bold">' +
                  'Abrir a nota do produto (NF-e)</a>',
              )
          }
          msg.html =
            '<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">' +
            htmlTexto.replace(/\*(.+?)\*/g, '<b>$1</b>').replace(/\n/g, '<br>') +
            '</div>'
          mailer.send(msg)
          // O anexo nao e possivel neste ambiente (medido). Registro os links
          // para a tela poder avisar em vez de o usuario achar que o PDF foi.
          resultado.email.anexou_pdf = false
          resultado.email.link_pdf = pdfLink
          resultado.email.link_nfse = pdfNfseLink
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
      if (resultado.email.enviado) marcas.push('e-mail (com links dos PDFs)')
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
        danfe: !!pdfB64,
        nfse: !!pdfNfseB64,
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
