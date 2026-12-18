// ============================================
// pocketbase/hooks/ai_escalation_notify.js
// AVISO DE ESCALADA NO WHATSAPP DO DONO — via model hooks em chat_control
// ============================================
// Regra do JSVM (Skip Cloud): cada callback roda em VM separada. NADA de
// globalThis compartilhado nem função de topo usada dentro de callback: toda a
// lógica fica INLINE. Sem migration nova: o dedupe é a transição de human_mode.
//
// Gatilho: onRecordAfterCreateSuccess + onRecordAfterUpdateSuccess em
// chat_control. Cobre a transferência da IA (ai_message_worker.js), o comando
// /atendente (whatsapp_webhook.js) e qualquer caminho futuro.
//
// Destino: 5511947518805 via Z-API /send-text (credenciais em settings).
// Horário: Brasília (UTC-3). Nunca quebra a escalada: try/finally com e.next().
// ============================================

// ⚠️ HISTÓRICO (01/12): arquivo reconstruído após uma sequência de patches
// deixar blocos duplicados nele. Mantido o comportamento; mudanças do dia:
// (1) não avisar quando ELE está atendendo nem quando ele escreveu primeiro;
// (2) motivo real da IA; (3) conversa decodificada (campo `text` vem em BYTES);
// (4) recorte das últimas mensagens; (5) "O QUE ELE QUER" = última fala do cliente.
//
// 17/12 — PEDIDO DO RAPHAEL (voz): "chega repetindo várias vezes o início da
// conversa... o motivo que ele realmente mandou não fala. Se der um resumo do
// que ele tá falando é o ideal".
// Causas provadas no caso do Pedro (17/12 20:00):
//   (a) a Z-API entrega o MESMO messageId duas vezes e o webhook gravava duas
//       linhas — a mesma fala ocupava metade do recorte. Agora há DEDUPE.
//   (b) o aviso copiava as mensagens cruas em 160 caracteres, sem dizer o que
//       o cliente quer. Agora a IA escreve um RESUMO curto.
//   (c) o dono pediu poder desligar: `escalation_summary_enabled` (para de
//       gastar IA e mantém o aviso) e `escalation_notify_enabled` (sem aviso).
//
// 18/12 — O RESUMO VEIO ERRADO (reclamação dele, mesmo caso do Pedro):
//   "ele enviou as imagens oferecendo um serviço, não tem nada a ver com o que
//    você tá falando aí... tem que analisar toda a conversa".
//   Causa: `txt` era cortado em 160 caracteres ANTES de ir para a IA. A
//   mensagem do Pedro tem 748 e o pedido real está no FIM ("criei uns dois
//   modelinhos... a gente pode ver uma curva de 10 a 20 peças"). A IA leu só
//   a apresentação e chutou "estoque das fotos".
//   Correções: (1) a IA recebe o texto INTEIRO; (2) `curto` fica só para
//   exibir no aviso; (3) prompt proíbe supor assunto e manda ler até o fim.

onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const humanMode = Boolean(rec.get('human_mode'))
    const phone = String(rec.get('phone') || '').trim()
    const chatControlId = String(rec.id || '')

    if (!phone) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'missing_phone' }))
      return
    }
    if (!humanMode) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'human_mode_off' }))
      return
    }

    const pausedBy = String(rec.get('paused_by') || '').trim()
    const pausedReason = String(rec.get('paused_reason') || '').trim()

    // ---------- ELE ESTÁ ATENDENDO: NÃO AVISAR ----------
    // PEDIDO (01/12, por voz): "coisas que eu já estou conversando com ele, não
    // precisa me encaminhar, porque eu já estou vendo lá". Quando paused_by é
    // 'atendente', quem assumiu foi ele: o aviso só enche o WhatsApp.
    // NÃO vale quando quem transferiu foi a IA ('ia_transfer'): aí é preciso.
    if (pausedBy === 'atendente' || pausedReason === 'atendente_respondeu') {
      console.log(
        '[ESCALATION-NOTIFY-SKIP]',
        JSON.stringify({ reason: 'dono_escreveu_primeiro', phone: phone, transition: 'create' }),
      )
      return
    }

    console.log(
      '[ESCALATION-NOTIFY-START]',
      JSON.stringify({ chatControlId: chatControlId, phone: phone, transition: 'create' }),
    )

    // ---------- Nome em customers (tolera com/sem DDI 55) ----------
    let canonPhone = phone.replace(/\D/g, '')
    if (canonPhone.startsWith('55') && canonPhone.length >= 12) {
      canonPhone = canonPhone.slice(2)
    }
    let customerName = ''
    try {
      const rawDigits = phone.replace(/\D/g, '')
      const foundCusts = $app.findRecordsByFilter(
        'customers',
        'phone ~ {:p1} || phone ~ {:p2}',
        '-created',
        1,
        0,
        { p1: rawDigits, p2: canonPhone },
      )
      if (foundCusts && foundCusts.length > 0) {
        const rawName = String(
          foundCusts[0].getString('name') || foundCusts[0].getString('contact_name') || '',
        ).trim()
        const isDigits = /^[0-9+\s()-]+$/.test(rawName) || rawName === phone
        if (rawName && !isDigits) customerName = rawName
      }
    } catch (nameErr) {
      console.log('[ESCALATION-NOTIFY-NAME-ERR]', String(nameErr))
    }

    // ---------- Telefone formatado ----------
    let phoneDisplay = phone
    if (canonPhone.length === 11) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 7) + '-' + canonPhone.slice(7)
    } else if (canonPhone.length === 10) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 6) + '-' + canonPhone.slice(6)
    }

    // ---------- Motivo: o da IA, nunca o rótulo interno ----------
    // "atendente_respondeu" já saiu impresso como "o atendente assumiu a
    // conversa" em conversa que o dono nunca abriu (01/12).
    let reasonKey = pausedReason || pausedBy || 'atendimento_humano'
    if (reasonKey === 'atendente_respondeu' || reasonKey === 'sistema')
      reasonKey = 'atendimento_humano'
    let reasonLabel = reasonKey
    if (reasonKey === 'reclamacao') reasonLabel = 'Reclamação'
    else if (reasonKey === 'nota') reasonLabel = 'Nota Fiscal'
    else if (reasonKey === 'cobranca') reasonLabel = 'Cobrança'
    else if (reasonKey === 'interesse_compra') reasonLabel = 'Interesse de Compra'
    else if (reasonKey === 'aplicacao') reasonLabel = 'Aplicação de Peça'
    else if (reasonKey === 'servico') reasonLabel = 'Serviço / mão de obra'
    else if (reasonKey === 'prazo') reasonLabel = 'Prazo'
    else if (reasonKey === 'preco') reasonLabel = 'Pedido de preço'
    else if (reasonKey === 'estoque') reasonLabel = 'Consulta de estoque'
    else if (reasonKey === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
    else if (reasonKey === 'ia_transfer') reasonLabel = 'Transferência da IA'
    else if (reasonKey === 'atendimento_humano') reasonLabel = 'Atendimento humano'

    // ---------- Assunto de reserva ----------
    let subject = ''
    try {
      const sums = $app.findRecordsByFilter(
        'chat_summaries',
        'canonical_phone = {:cp}',
        '-created',
        1,
        0,
        { cp: canonPhone },
      )
      if (sums && sums.length > 0) {
        const preview = String(sums[0].getString('last_message_preview') || '').trim()
        if (preview) {
          const clean = preview.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ')
          subject = clean.length > 80 ? clean.slice(0, 77) + '...' : clean
        }
      }
    } catch (_) {}
    if (!subject) {
      if (reasonKey === 'reclamacao') subject = 'Reclamação ou insatisfação com atendimento/peça'
      else if (reasonKey === 'nota') subject = 'Problema ou dúvida sobre nota fiscal / DANFE'
      else if (reasonKey === 'cobranca') subject = 'Dúvida ou solicitação sobre cobrança/financeiro'
      else if (reasonKey === 'interesse_compra') subject = 'Interesse de compra / cotação formal'
      else if (reasonKey === 'aplicacao') subject = 'Dúvida de aplicação de peça (requer atendente)'
      else if (reasonKey === 'comando_atendente') subject = 'Cliente solicitou atendente humano'
      else if (reasonKey === 'ia_transfer') subject = 'Transferência automática da IA'
      else subject = 'Solicitação de atendimento humano'
    }

    // ---------- Horário Brasília (UTC-3) ----------
    let timeStr = '00:00'
    try {
      const spDate = new Date(Date.now() - 3 * 3600 * 1000)
      const hh = String(spDate.getUTCHours()).padStart(2, '0')
      const mm = String(spDate.getUTCMinutes()).padStart(2, '0')
      timeStr = hh + ':' + mm
    } catch (_) {}

    // ---------- Nota da transferência ----------
    let notaTransf = ''
    try {
      notaTransf = String(rec.get('transfer_note') || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
    } catch (_) {}
    if (notaTransf.length > 90) notaTransf = notaTransf.slice(0, 87) + '...'

    // ---------- A CONVERSA (recorte curto) ----------
    // PEDIDO (01/12, por voz): "se você pegar a conversa inteira fica muito
    // grande" e "coisas que eu já estou conversando não precisa". Vai só o
    // recorte das últimas 4 mensagens, sempre com uma fala do cliente.
    let conversa = ''
    let ultimaFalaCliente = ''
    // ⚠️ linhasConversa PRECISA nascer aqui, fora do try: o resumo com IA lê
    // esta variável depois do catch. Declarada dentro do try, daria
    // "ReferenceError: linhasConversa is not defined" e derrubaria o aviso.
    let linhasConversa = []
    try {
      // ⭐ O campo `text` chega como ARRAY DE BYTES ([123,34,109,...] =
      // {"message":"..."}). String() devolve "123,34,109..." e nada casa: era
      // a causa do "(sem mensagens registradas)" (medido 01/12).
      const lerCampo = (valor) => {
        try {
          if (valor === null || valor === undefined) return ''
          if (Array.isArray(valor)) {
            // UTF-8 de verdade: byte a byte devolvia "tambÃ©m" no lugar de "também".
            const bytes = []
            for (let i = 0; i < valor.length; i++) bytes.push(Number(valor[i]) & 0xff)
            let texto = ''
            let i = 0
            while (i < bytes.length) {
              const b1 = bytes[i]
              if (b1 < 0x80) {
                texto += String.fromCharCode(b1)
                i += 1
              } else if (b1 >= 0xc0 && b1 < 0xe0 && i + 1 < bytes.length) {
                texto += String.fromCharCode(((b1 & 0x1f) << 6) | (bytes[i + 1] & 0x3f))
                i += 2
              } else if (b1 >= 0xe0 && b1 < 0xf0 && i + 2 < bytes.length) {
                texto += String.fromCharCode(
                  ((b1 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f),
                )
                i += 3
              } else if (b1 >= 0xf0 && i + 3 < bytes.length) {
                let cp =
                  ((b1 & 0x07) << 18) |
                  ((bytes[i + 1] & 0x3f) << 12) |
                  ((bytes[i + 2] & 0x3f) << 6) |
                  (bytes[i + 3] & 0x3f)
                cp -= 0x10000
                texto += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
                i += 4
              } else {
                texto += String.fromCharCode(b1)
                i += 1
              }
            }
            return texto
          }
          if (typeof valor === 'string') return valor
          return JSON.stringify(valor)
        } catch (_) {
          return ''
        }
      }

      const digitosCliente = phone.replace(/\D/g, '').slice(-8)
      const recentes = $app.findRecordsByFilter('webhook_received', 'id != ""', '-created', 60, 0)
      const hist = []
      for (let ri = 0; ri < recentes.length; ri++) {
        let pdig = ''
        try {
          const rawP = recentes[ri].get('phone')
          let sP = ''
          if (typeof rawP === 'string') sP = rawP
          else if (Array.isArray(rawP) && rawP.length > 0 && typeof rawP[0] === 'number') {
            let pct = ''
            for (let bi = 0; bi < rawP.length; bi++) {
              const b = Number(rawP[bi]) & 0xff
              pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
            }
            sP = decodeURIComponent(pct)
          } else if (rawP && typeof rawP === 'object') {
            sP = String(rawP.phone || rawP.number || '')
          }
          try {
            const pj = JSON.parse(sP)
            if (pj && typeof pj === 'object') sP = String(pj.phone || pj.number || '')
          } catch (_) {}
          pdig = sP.replace(/\D/g, '')
        } catch (_) {}
        if (pdig.indexOf(digitosCliente) !== -1) hist.push(recentes[ri])
        if (hist.length >= 16) break
      }

      // ⭐ DEDUPE (17/12): a Z-API entrega o MESMO messageId duas vezes e o
      // webhook grava duas linhas. Era isso que fazia o aviso repetir a mesma
      // fala ("Boa noite, sei que passou o expediente...") ocupando o recorte
      // inteiro. Aqui, o mesmo messageId só entra UMA vez no histórico.
      const histUnico = []
      const idsVistos = {}
      for (let hd = 0; hd < hist.length; hd++) {
        let idMsg = ''
        try {
          idMsg = String(hist[hd].get('messageId') || '').trim()
        } catch (_) {
          idMsg = ''
        }
        if (idMsg === '') {
          try {
            idMsg = 'txt:' + String(lerCampo(hist[hd].get('text')) || '').slice(0, 120)
          } catch (_) {
            idMsg = 'idx:' + hd
          }
        }
        if (idsVistos[idMsg]) continue
        idsVistos[idMsg] = true
        histUnico.push(hist[hd])
      }

      linhasConversa = []
      for (let hi = histUnico.length - 1; hi >= 0; hi--) {
        const h = histUnico[hi]
        let txt = ''
        try {
          const s = lerCampo(h.get('text'))
          let bruto = ''
          try {
            const pp = JSON.parse(s)
            bruto = String(pp.message || pp.text || '')
          } catch (_) {
            const mm2 = s.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
            bruto = mm2 ? mm2[1] : s
          }
          txt = bruto
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        } catch (_) {}
        if (!txt) continue
        // ⭐ 18/12 (caso Pedro): o texto era cortado em 160 caracteres ANTES de
        // chegar à IA. A mensagem do Pedro tinha 748 e ela leu só até "...moro
        // em São Paulo, estou cursando direito" — nunca viu que ele oferecia
        // modelos de arte para o anúncio, e resumiu como "estoque das fotos".
        // Não foi análise errada: o conteúdo nunca chegou. Agora `txt` vai
        // INTEIRO para a IA e `curto` é só o recorte que aparece no aviso.
        const curto = txt.length > 160 ? txt.slice(0, 157) + '...' : txt
        const deMim = Boolean(h.get('fromMe'))
        let hora = ''
        try {
          const cri = String(h.getString('created') || '')
          const mh = cri.match(/T(\d{2}):(\d{2})/)
          if (mh) {
            const hhBr = (Number(mh[1]) - 3 + 24) % 24
            hora = String(hhBr).padStart(2, '0') + ':' + mh[2]
          }
        } catch (_) {}
        linhasConversa.push({ deMim: deMim, hora: hora, txt: txt, curto: curto })
      }

      // Recorte: últimas 4 mensagens; se nenhuma for do cliente, puxa a última
      // fala dele e mantém o recorte em 4 linhas.
      let recorte = linhasConversa.slice(-4)
      if (recorte.length > 0) {
        const temCliente = recorte.some((l) => !l.deMim)
        if (!temCliente) {
          const base = linhasConversa.length - recorte.length
          for (let ci = base - 1; ci >= 0; ci--) {
            if (!linhasConversa[ci].deMim) {
              recorte = [linhasConversa[ci]].concat(recorte.slice(0, 3))
              break
            }
          }
        }
      }
      conversa = recorte
        .map(
          (l) =>
            (l.deMim ? 'Rafael' : 'Cliente') + (l.hora ? ' (' + l.hora + ')' : '') + ': ' + l.curto,
        )
        .join('\n')

      // A pergunta a responder sai da própria conversa (última fala do cliente).
      // Antes vinha de uma segunda busca que falhava calada e o aviso caía em
      // "Solicitação de atendimento humano" (caso Fernando, 01/12).
      for (let qi = linhasConversa.length - 1; qi >= 0; qi--) {
        if (!linhasConversa[qi].deMim) {
          ultimaFalaCliente = linhasConversa[qi].curto
          break
        }
      }

      console.log(
        '[ESCALATION-CONVERSA-DEBUG]',
        JSON.stringify({
          precisa: digitosCliente,
          lidos: recentes.length,
          achados: hist.length,
          unicos: histUnico.length,
          linhas: linhasConversa.length,
          recorte: recorte.length,
          tamanho: conversa.length,
        }),
      )
    } catch (eConv) {
      console.log('[ESCALATION-CONVERSA-ERR]', String(eConv).slice(0, 300))
    }

    // ---------- Interruptores (17/12) ----------
    // Raphael: "se eu pedir para cancelar essa escalada, para de consumir?
    // mas eu quero continuar por enquanto". Lidos de settings, com padrão LIGADO
    // para não mudar comportamento se o campo ainda não existir.
    let resumoLigado = true
    let avisoLigado = true
    try {
      const setEsc = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setEsc && setEsc.length > 0) {
        const vRes = setEsc[0].get('escalation_summary_enabled')
        if (vRes === false) resumoLigado = false
        const vAv = setEsc[0].get('escalation_notify_enabled')
        if (vAv === false) avisoLigado = false
      }
    } catch (_) {}

    if (!avisoLigado) {
      console.log(
        '[ESCALATION-NOTIFY-OFF]',
        JSON.stringify({ reason: 'desligado em settings', phone: phone }),
      )
      return
    }

    // ---------- Resumo com IA (17/12, reforçado 18/12) ----------
    // A IA lê a conversa INTEIRA (texto sem corte) e escreve um resumo curto.
    // Desligando `escalation_summary_enabled`, não há chamada de IA nenhuma.
    let resumoIA = ''
    if (resumoLigado && linhasConversa.length > 0) {
      try {
        let historicoIA = ''
        for (let li = 0; li < linhasConversa.length; li++) {
          const l = linhasConversa[li]
          historicoIA += (l.deMim ? 'Atendente: ' : 'Cliente: ') + l.txt + '\n'
        }
        const respIA = $ai.chat({
          model: 'fast',
          messages: [
            {
              role: 'system',
              content:
                'Voce resume conversas de WhatsApp para o dono de uma autopecas (RPA Auto Pecas). ' +
                'Responda em portugues do Brasil, no maximo 4 linhas curtas. ' +
                'REGRAS OBRIGATORIAS:\n' +
                '1. Leia a conversa INTEIRA antes de resumir. A mensagem do cliente pode ser ' +
                'longa e o pedido real costuma estar no FINAL, nao no comeco.\n' +
                '2. NUNCA suponha o assunto. Nao diga que o cliente quer peca, estoque, preco ' +
                'ou prazo se ele nao escreveu isso. Muitos contatos NAO sao sobre peca: ' +
                'podem ser vendedor oferecendo servico, fornecedor, curriculo, cobranca.\n' +
                '3. Se o cliente esta OFERECENDO algo a loja (servico, arte, produto, ' +
                'marketing), diga isso com clareza e o que ele propoe.\n' +
                '4. Nao copie saudacao nem o texto do cliente. Nao invente numero, prazo ou ' +
                'valor que nao esteja escrito.\n' +
                'Formato: (1) quem e o cliente e o que ele quer ou propoe, em uma frase; ' +
                '(2) o que ja foi respondido a ele; (3) o que falta decidir ou responder. ' +
                'Sem rotulos, sem cumprimentar.',
            },
            {
              role: 'user',
              content: 'Conversa:\n' + historicoIA + '\nMotivo da transferencia: ' + reasonLabel,
            },
          ],
        })
        resumoIA = String(
          (respIA && respIA.choices && respIA.choices[0] && respIA.choices[0].message
            ? respIA.choices[0].message.content
            : '') || '',
        ).trim()
        console.log(
          '[ESCALATION-RESUMO-IA]',
          JSON.stringify({ ok: resumoIA.length > 0, tamanho: resumoIA.length }),
        )
      } catch (eIA) {
        // IA fora do ar não pode impedir o aviso: cai no texto de reserva.
        console.log('[ESCALATION-RESUMO-IA-ERR]', String(eIA).slice(0, 200))
        resumoIA = ''
      }
    }

    // ---------- Mensagem final ----------
    const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
    let corpoAviso = ''
    if (resumoIA) {
      // Caminho novo: resumo da IA + a última fala do cliente, uma vez só.
      corpoAviso =
        '*RESUMO*\n' +
        resumoIA +
        (ultimaFalaCliente ? '\n\n*ÚLTIMA MENSAGEM DO CLIENTE*\n' + ultimaFalaCliente : '')
    } else {
      // Sem IA (desligada ou falhou): mantém o formato antigo, mas já sem as
      // mensagens duplicadas (o dedupe por messageId roda antes).
      corpoAviso =
        '*CONVERSA*\n' +
        (conversa || '(sem mensagens registradas)') +
        '\n\n*O QUE ELE QUER*\n' +
        (ultimaFalaCliente || subject)
    }

    const finalMessage =
      '🔔 *ESCALADA* — ' +
      clientPart +
      '\nMotivo: ' +
      reasonLabel +
      // 17/12: a nota da transferência era o INÍCIO da conversa colado no
      // cabeçalho — exatamente o que ele reclamou ("repete o início da
      // conversa"). Com resumo, ela é redundante; sem resumo, ainda serve.
      (notaTransf && !resumoIA ? ' | ' + notaTransf : '') +
      ' · ' +
      timeStr +
      '\n\n' +
      corpoAviso +
      '\n\n_Para responder: segure ESTA mensagem, escolha Responder e escreva. ' +
      'A IA arruma o texto e envia a ele._'

    console.log(
      '[ESCALATION-NOTIFY-PREPARED]',
      JSON.stringify({
        target: '5511947518805',
        message: finalMessage,
        motivo: reasonLabel,
        comResumoIA: resumoIA.length > 0,
      }),
    )

    // ---------- Vínculo para o comando /r ----------
    // Um vínculo NOVO por aviso. A trava do whatsapp_webhook compara o
    // referenceMessageId da resposta do dono com notice_message_id.
    try {
      const antigos = $app.findRecordsByFilter(
        'escalation_outbox',
        'owner_phone = {:o} && status = {:s}',
        '-created',
        50,
        0,
        { o: '5511947518805', s: 'aguardando' },
      )
      for (let oi = 0; oi < antigos.length; oi++) {
        try {
          antigos[oi].set('status', 'substituido')
          $app.save(antigos[oi])
        } catch (_) {}
      }
      const outCol = $app.findCollectionByNameOrId('escalation_outbox')
      const novoOut = new Record(outCol)
      novoOut.set('owner_phone', '5511947518805')
      novoOut.set('client_phone', phone)
      novoOut.set('cliente_nome', customerName || '')
      novoOut.set('motivo', reasonKey)
      novoOut.set('assunto', subject)
      novoOut.set('status', 'aguardando')
      $app.save(novoOut)
      console.log(
        '[ESCALATION-OUTBOX-SAVED]',
        JSON.stringify({ clientId: novoOut.id, motivo: reasonKey, origem: 'create' }),
      )
    } catch (outboxErr) {
      console.log('[ESCALATION-OUTBOX-ERR]', String(outboxErr).slice(0, 200))
    }

    // ---------- Z-API: credenciais em settings ----------
    let zapiCfg = null
    try {
      const setRecs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setRecs && setRecs.length > 0) {
        const s = setRecs[0]
        const inst = String(s.getString('zapi_instance_id') || '').trim()
        const tok = String(s.getString('zapi_token') || '').trim()
        const clTok = String(s.getString('zapi_client_token') || '').trim()
        if (inst && tok && clTok) {
          zapiCfg = { instance: inst, token: tok, clientToken: clTok }
        }
      }
    } catch (setErr) {
      console.log('[ESCALATION-NOTIFY-SETTINGS-ERR]', String(setErr))
    }

    if (!zapiCfg) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: 'zapi_not_configured' }),
      )
      return
    }

    // ---------- Envio ----------
    try {
      const zapiSendUrl =
        'https://api.z-api.io/instances/' +
        encodeURIComponent(zapiCfg.instance) +
        '/token/' +
        encodeURIComponent(zapiCfg.token) +
        '/send-text'
      const res = $http.send({
        url: zapiSendUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Client-Token': zapiCfg.clientToken,
        },
        body: JSON.stringify({ phone: '5511947518805', message: finalMessage }),
        timeout: 10,
      })
      const status = res.statusCode
      if (status >= 200 && status < 300) {
        let idAviso = ''
        try {
          const corpo = res.json || {}
          idAviso = String(corpo.messageId || corpo.id || '').trim()
        } catch (_) {}
        if (idAviso) {
          try {
            const outsAviso = $app.findRecordsByFilter(
              'escalation_outbox',
              'owner_phone = {:o} && status = {:s}',
              '-created',
              1,
              0,
              { o: '5511947518805', s: 'aguardando' },
            )
            if (outsAviso && outsAviso.length > 0) {
              outsAviso[0].set('notice_message_id', idAviso)
              $app.save(outsAviso[0])
            }
          } catch (_) {}
        }
        console.log(
          '[ESCALATION-NOTIFY-SENT]',
          JSON.stringify({ target: '5511947518805', status: status, noticeMessageId: idAviso }),
        )
      } else {
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: status, body: String(res.body || '').slice(0, 200) }),
        )
      }
    } catch (httpErr) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: String(httpErr).slice(0, 200) }),
      )
    }
  } catch (fatalErr) {
    console.log('[ESCALATION-NOTIFY-FATAL-ERR]', String(fatalErr))
  } finally {
    e.next()
  }
}, 'chat_control')

onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const chatControlId = String(rec.id || '')
    const phone = String(rec.get('phone') || '').trim()
    const humanMode = Boolean(rec.get('human_mode'))

    let prevHumanMode = false
    try {
      prevHumanMode = Boolean(rec.original().get('human_mode'))
    } catch (origErr) {
      console.log('[ESCALATION-NOTIFY-ORIG-ERR]', String(origErr))
      prevHumanMode = humanMode
    }

    if (!phone) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'missing_phone' }))
      return
    }
    if (!humanMode) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'human_mode_off' }))
      return
    }
    if (prevHumanMode) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'already_human_mode' }))
      return
    }

    const pausedBy = String(rec.get('paused_by') || '').trim()
    const pausedReason = String(rec.get('paused_reason') || '').trim()

    // ---------- ELE ESTÁ ATENDENDO: NÃO AVISAR ----------
    // PEDIDO (01/12, por voz): "coisas que eu já estou conversando com ele, não
    // precisa me encaminhar, porque eu já estou vendo lá".
    if (pausedBy === 'atendente' || pausedReason === 'atendente_respondeu') {
      console.log(
        '[ESCALATION-NOTIFY-SKIP]',
        JSON.stringify({ reason: 'dono_ja_respondeu', phone: phone }),
      )
      return
    }

    console.log(
      '[ESCALATION-NOTIFY-START]',
      JSON.stringify({ chatControlId: chatControlId, phone: phone, transition: 'update' }),
    )

    // ---------- REPETIÇÃO: avisamos este cliente há pouco? ----------
    // PEDIDO (01/12, por voz): "algumas vezes repete". Uma conversa que sai e
    // volta do modo humano gerava aviso novo a cada volta. Se o último aviso
    // para este cliente saiu há menos de 10 min e ainda está aberto, não manda
    // outro: o que ele precisa já está no anterior.
    try {
      const repetido = $app.findRecordsByFilter(
        'escalation_outbox',
        'client_phone = {:c}',
        '-created',
        1,
        0,
        { c: phone },
      )
      if (repetido && repetido.length > 0) {
        const r0 = repetido[0]
        const statusAnt = String(r0.getString('status') || '')
        const criStr = String(r0.getString('created') || '')
        let minutos = 999
        try {
          const dt = new Date(criStr.replace(' ', 'T'))
          minutos = (Date.now() - dt.getTime()) / 60000
        } catch (_) {}
        if (statusAnt === 'aguardando' && minutos < 10) {
          console.log(
            '[ESCALATION-NOTIFY-SKIP]',
            JSON.stringify({
              reason: 'aviso_recente',
              cliente: phone,
              minutos: Math.round(minutos),
            }),
          )
          return
        }
      }
    } catch (_) {}

    // ---------- Nome em customers (tolera com/sem DDI 55) ----------
    let canonPhone = phone.replace(/\D/g, '')
    if (canonPhone.startsWith('55') && canonPhone.length >= 12) {
      canonPhone = canonPhone.slice(2)
    }
    let customerName = ''
    try {
      const rawDigits = phone.replace(/\D/g, '')
      const foundCusts = $app.findRecordsByFilter(
        'customers',
        'phone ~ {:p1} || phone ~ {:p2}',
        '-created',
        1,
        0,
        { p1: rawDigits, p2: canonPhone },
      )
      if (foundCusts && foundCusts.length > 0) {
        const rawName = String(
          foundCusts[0].getString('name') || foundCusts[0].getString('contact_name') || '',
        ).trim()
        const isDigits = /^[0-9+\s()-]+$/.test(rawName) || rawName === phone
        if (rawName && !isDigits) customerName = rawName
      }
    } catch (nameErr) {
      console.log('[ESCALATION-NOTIFY-NAME-ERR]', String(nameErr))
    }

    // ---------- Telefone formatado ----------
    let phoneDisplay = phone
    if (canonPhone.length === 11) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 7) + '-' + canonPhone.slice(7)
    } else if (canonPhone.length === 10) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 6) + '-' + canonPhone.slice(6)
    }

    // ---------- Motivo: o da IA, nunca o rótulo interno ----------
    let reasonKey = pausedReason || pausedBy || 'atendimento_humano'
    if (reasonKey === 'atendente_respondeu' || reasonKey === 'sistema')
      reasonKey = 'atendimento_humano'
    let reasonLabel = reasonKey
    if (reasonKey === 'reclamacao') reasonLabel = 'Reclamação'
    else if (reasonKey === 'nota') reasonLabel = 'Nota Fiscal'
    else if (reasonKey === 'cobranca') reasonLabel = 'Cobrança'
    else if (reasonKey === 'interesse_compra') reasonLabel = 'Interesse de Compra'
    else if (reasonKey === 'aplicacao') reasonLabel = 'Aplicação de Peça'
    else if (reasonKey === 'servico') reasonLabel = 'Serviço / mão de obra'
    else if (reasonKey === 'prazo') reasonLabel = 'Prazo'
    else if (reasonKey === 'preco') reasonLabel = 'Pedido de preço'
    else if (reasonKey === 'estoque') reasonLabel = 'Consulta de estoque'
    else if (reasonKey === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
    else if (reasonKey === 'ia_transfer') reasonLabel = 'Transferência da IA'
    else if (reasonKey === 'atendimento_humano') reasonLabel = 'Atendimento humano'

    // ---------- Assunto de reserva ----------
    let subject = ''
    try {
      const sums = $app.findRecordsByFilter(
        'chat_summaries',
        'canonical_phone = {:cp}',
        '-created',
        1,
        0,
        { cp: canonPhone },
      )
      if (sums && sums.length > 0) {
        const preview = String(sums[0].getString('last_message_preview') || '').trim()
        if (preview) {
          const clean = preview.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ')
          subject = clean.length > 80 ? clean.slice(0, 77) + '...' : clean
        }
      }
    } catch (_) {}
    if (!subject) {
      if (reasonKey === 'reclamacao') subject = 'Reclamação ou insatisfação com atendimento/peça'
      else if (reasonKey === 'nota') subject = 'Problema ou dúvida sobre nota fiscal / DANFE'
      else if (reasonKey === 'cobranca') subject = 'Dúvida ou solicitação sobre cobrança/financeiro'
      else if (reasonKey === 'interesse_compra') subject = 'Interesse de compra / cotação formal'
      else if (reasonKey === 'aplicacao') subject = 'Dúvida de aplicação de peça (requer atendente)'
      else if (reasonKey === 'comando_atendente') subject = 'Cliente solicitou atendente humano'
      else if (reasonKey === 'ia_transfer') subject = 'Transferência automática da IA'
      else subject = 'Solicitação de atendimento humano'
    }

    // ---------- Horário Brasília (UTC-3) ----------
    let timeStr = '00:00'
    try {
      const spDate = new Date(Date.now() - 3 * 3600 * 1000)
      const hh = String(spDate.getUTCHours()).padStart(2, '0')
      const mm = String(spDate.getUTCMinutes()).padStart(2, '0')
      timeStr = hh + ':' + mm
    } catch (_) {}

    // ---------- Nota da transferência ----------
    let notaTransf = ''
    try {
      notaTransf = String(rec.get('transfer_note') || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
    } catch (_) {}
    if (notaTransf.length > 90) notaTransf = notaTransf.slice(0, 87) + '...'

    // ---------- A CONVERSA (recorte curto) ----------
    let conversa = ''
    let ultimaFalaCliente = ''
    // ⚠️ linhasConversa PRECISA nascer aqui, fora do try: o resumo com IA lê
    // esta variável depois do catch. Declarada dentro do try, daria
    // "ReferenceError: linhasConversa is not defined" e derrubaria o aviso.
    let linhasConversa = []
    try {
      // ⭐ `text` chega como ARRAY DE BYTES: decodifica UTF-8 de verdade.
      const lerCampo = (valor) => {
        try {
          if (valor === null || valor === undefined) return ''
          if (Array.isArray(valor)) {
            const bytes = []
            for (let i = 0; i < valor.length; i++) bytes.push(Number(valor[i]) & 0xff)
            let texto = ''
            let i = 0
            while (i < bytes.length) {
              const b1 = bytes[i]
              if (b1 < 0x80) {
                texto += String.fromCharCode(b1)
                i += 1
              } else if (b1 >= 0xc0 && b1 < 0xe0 && i + 1 < bytes.length) {
                texto += String.fromCharCode(((b1 & 0x1f) << 6) | (bytes[i + 1] & 0x3f))
                i += 2
              } else if (b1 >= 0xe0 && b1 < 0xf0 && i + 2 < bytes.length) {
                texto += String.fromCharCode(
                  ((b1 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f),
                )
                i += 3
              } else if (b1 >= 0xf0 && i + 3 < bytes.length) {
                let cp =
                  ((b1 & 0x07) << 18) |
                  ((bytes[i + 1] & 0x3f) << 12) |
                  ((bytes[i + 2] & 0x3f) << 6) |
                  (bytes[i + 3] & 0x3f)
                cp -= 0x10000
                texto += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
                i += 4
              } else {
                texto += String.fromCharCode(b1)
                i += 1
              }
            }
            return texto
          }
          if (typeof valor === 'string') return valor
          return JSON.stringify(valor)
        } catch (_) {
          return ''
        }
      }

      const digitosCliente = phone.replace(/\D/g, '').slice(-8)
      const recentes = $app.findRecordsByFilter('webhook_received', 'id != ""', '-created', 60, 0)
      const hist = []
      for (let ri = 0; ri < recentes.length; ri++) {
        let pdig = ''
        try {
          const rawP = recentes[ri].get('phone')
          let sP = ''
          if (typeof rawP === 'string') sP = rawP
          else if (Array.isArray(rawP) && rawP.length > 0 && typeof rawP[0] === 'number') {
            let pct = ''
            for (let bi = 0; bi < rawP.length; bi++) {
              const b = Number(rawP[bi]) & 0xff
              pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
            }
            sP = decodeURIComponent(pct)
          } else if (rawP && typeof rawP === 'object') {
            sP = String(rawP.phone || rawP.number || '')
          }
          try {
            const pj = JSON.parse(sP)
            if (pj && typeof pj === 'object') sP = String(pj.phone || pj.number || '')
          } catch (_) {}
          pdig = sP.replace(/\D/g, '')
        } catch (_) {}
        if (pdig.indexOf(digitosCliente) !== -1) hist.push(recentes[ri])
        if (hist.length >= 16) break
      }

      // ⭐ DEDUPE (17/12)
      const histUnico = []
      const idsVistos = {}
      for (let hd = 0; hd < hist.length; hd++) {
        let idMsg = ''
        try {
          idMsg = String(hist[hd].get('messageId') || '').trim()
        } catch (_) {
          idMsg = ''
        }
        if (idMsg === '') {
          try {
            idMsg = 'txt:' + String(lerCampo(hist[hd].get('text')) || '').slice(0, 120)
          } catch (_) {
            idMsg = 'idx:' + hd
          }
        }
        if (idsVistos[idMsg]) continue
        idsVistos[idMsg] = true
        histUnico.push(hist[hd])
      }

      linhasConversa = []
      for (let hi = histUnico.length - 1; hi >= 0; hi--) {
        const h = histUnico[hi]
        let txt = ''
        try {
          const s = lerCampo(h.get('text'))
          let bruto = ''
          try {
            const pp = JSON.parse(s)
            bruto = String(pp.message || pp.text || '')
          } catch (_) {
            const mm2 = s.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
            bruto = mm2 ? mm2[1] : s
          }
          txt = bruto
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        } catch (_) {}
        if (!txt) continue
        // ⭐ 18/12: texto INTEIRO para a IA; recorte só para exibir.
        const curto = txt.length > 160 ? txt.slice(0, 157) + '...' : txt
        const deMim = Boolean(h.get('fromMe'))
        let hora = ''
        try {
          const cri = String(h.getString('created') || '')
          const mh = cri.match(/T(\d{2}):(\d{2})/)
          if (mh) {
            const hhBr = (Number(mh[1]) - 3 + 24) % 24
            hora = String(hhBr).padStart(2, '0') + ':' + mh[2]
          }
        } catch (_) {}
        linhasConversa.push({ deMim: deMim, hora: hora, txt: txt, curto: curto })
      }

      let recorte = linhasConversa.slice(-4)
      if (recorte.length > 0) {
        const temCliente = recorte.some((l) => !l.deMim)
        if (!temCliente) {
          const base = linhasConversa.length - recorte.length
          for (let ci = base - 1; ci >= 0; ci--) {
            if (!linhasConversa[ci].deMim) {
              recorte = [linhasConversa[ci]].concat(recorte.slice(0, 3))
              break
            }
          }
        }
      }
      conversa = recorte
        .map(
          (l) =>
            (l.deMim ? 'Rafael' : 'Cliente') + (l.hora ? ' (' + l.hora + ')' : '') + ': ' + l.curto,
        )
        .join('\n')

      for (let qi = linhasConversa.length - 1; qi >= 0; qi--) {
        if (!linhasConversa[qi].deMim) {
          ultimaFalaCliente = linhasConversa[qi].curto
          break
        }
      }

      console.log(
        '[ESCALATION-CONVERSA-DEBUG]',
        JSON.stringify({
          precisa: digitosCliente,
          lidos: recentes.length,
          achados: hist.length,
          unicos: histUnico.length,
          linhas: linhasConversa.length,
          recorte: recorte.length,
          tamanho: conversa.length,
        }),
      )
    } catch (eConv) {
      console.log('[ESCALATION-CONVERSA-ERR]', String(eConv).slice(0, 300))
    }

    // ---------- Interruptores (17/12) ----------
    let resumoLigado = true
    let avisoLigado = true
    try {
      const setEsc = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setEsc && setEsc.length > 0) {
        const vRes = setEsc[0].get('escalation_summary_enabled')
        if (vRes === false) resumoLigado = false
        const vAv = setEsc[0].get('escalation_notify_enabled')
        if (vAv === false) avisoLigado = false
      }
    } catch (_) {}

    if (!avisoLigado) {
      console.log(
        '[ESCALATION-NOTIFY-OFF]',
        JSON.stringify({ reason: 'desligado em settings', phone: phone }),
      )
      return
    }

    // ---------- Resumo com IA (17/12, reforçado 18/12) ----------
    let resumoIA = ''
    if (resumoLigado && linhasConversa.length > 0) {
      try {
        let historicoIA = ''
        for (let li = 0; li < linhasConversa.length; li++) {
          const l = linhasConversa[li]
          historicoIA += (l.deMim ? 'Atendente: ' : 'Cliente: ') + l.txt + '\n'
        }
        const respIA = $ai.chat({
          model: 'fast',
          messages: [
            {
              role: 'system',
              content:
                'Voce resume conversas de WhatsApp para o dono de uma autopecas (RPA Auto Pecas). ' +
                'Responda em portugues do Brasil, no maximo 4 linhas curtas. ' +
                'REGRAS OBRIGATORIAS:\n' +
                '1. Leia a conversa INTEIRA antes de resumir. A mensagem do cliente pode ser ' +
                'longa e o pedido real costuma estar no FINAL, nao no comeco.\n' +
                '2. NUNCA suponha o assunto. Nao diga que o cliente quer peca, estoque, preco ' +
                'ou prazo se ele nao escreveu isso. Muitos contatos NAO sao sobre peca: ' +
                'podem ser vendedor oferecendo servico, fornecedor, curriculo, cobranca.\n' +
                '3. Se o cliente esta OFERECENDO algo a loja (servico, arte, produto, ' +
                'marketing), diga isso com clareza e o que ele propoe.\n' +
                '4. Nao copie saudacao nem o texto do cliente. Nao invente numero, prazo ou ' +
                'valor que nao esteja escrito.\n' +
                'Formato: (1) quem e o cliente e o que ele quer ou propoe, em uma frase; ' +
                '(2) o que ja foi respondido a ele; (3) o que falta decidir ou responder. ' +
                'Sem rotulos, sem cumprimentar.',
            },
            {
              role: 'user',
              content: 'Conversa:\n' + historicoIA + '\nMotivo da transferencia: ' + reasonLabel,
            },
          ],
        })
        resumoIA = String(
          (respIA && respIA.choices && respIA.choices[0] && respIA.choices[0].message
            ? respIA.choices[0].message.content
            : '') || '',
        ).trim()
        console.log(
          '[ESCALATION-RESUMO-IA]',
          JSON.stringify({ ok: resumoIA.length > 0, tamanho: resumoIA.length }),
        )
      } catch (eIA) {
        // IA fora do ar não pode impedir o aviso: cai no texto de reserva.
        console.log('[ESCALATION-RESUMO-IA-ERR]', String(eIA).slice(0, 200))
        resumoIA = ''
      }
    }

    // ---------- Mensagem final ----------
    const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
    let corpoAviso = ''
    if (resumoIA) {
      corpoAviso =
        '*RESUMO*\n' +
        resumoIA +
        (ultimaFalaCliente ? '\n\n*ÚLTIMA MENSAGEM DO CLIENTE*\n' + ultimaFalaCliente : '')
    } else {
      corpoAviso =
        '*CONVERSA*\n' +
        (conversa || '(sem mensagens registradas)') +
        '\n\n*O QUE ELE QUER*\n' +
        (ultimaFalaCliente || subject)
    }

    const finalMessage =
      '🔔 *ESCALADA* — ' +
      clientPart +
      '\nMotivo: ' +
      reasonLabel +
      // 17/12: a nota da transferência era o INÍCIO da conversa colado no
      // cabeçalho — exatamente o que ele reclamou ("repete o início da
      // conversa"). Com resumo, ela é redundante; sem resumo, ainda serve.
      (notaTransf && !resumoIA ? ' | ' + notaTransf : '') +
      ' · ' +
      timeStr +
      '\n\n' +
      corpoAviso +
      '\n\n_Para responder: segure ESTA mensagem, escolha Responder e escreva. ' +
      'A IA arruma o texto e envia a ele._'

    console.log(
      '[ESCALATION-NOTIFY-PREPARED]',
      JSON.stringify({
        target: '5511947518805',
        message: finalMessage,
        motivo: reasonLabel,
        comResumoIA: resumoIA.length > 0,
      }),
    )

    // ---------- Vínculo para o comando /r ----------
    try {
      const antigos = $app.findRecordsByFilter(
        'escalation_outbox',
        'owner_phone = {:o} && status = {:s}',
        '-created',
        50,
        0,
        { o: '5511947518805', s: 'aguardando' },
      )
      for (let oi = 0; oi < antigos.length; oi++) {
        try {
          antigos[oi].set('status', 'substituido')
          $app.save(antigos[oi])
        } catch (_) {}
      }
      const outCol = $app.findCollectionByNameOrId('escalation_outbox')
      const novoOut = new Record(outCol)
      novoOut.set('owner_phone', '5511947518805')
      novoOut.set('client_phone', phone)
      novoOut.set('cliente_nome', customerName || '')
      novoOut.set('motivo', reasonKey)
      novoOut.set('assunto', subject)
      novoOut.set('status', 'aguardando')
      $app.save(novoOut)
      console.log(
        '[ESCALATION-OUTBOX-SAVED]',
        JSON.stringify({ clientId: novoOut.id, motivo: reasonKey, origem: 'update' }),
      )
    } catch (outboxErr) {
      console.log('[ESCALATION-OUTBOX-ERR]', String(outboxErr).slice(0, 200))
    }

    // ---------- Z-API: credenciais em settings ----------
    let zapiCfg = null
    try {
      const setRecs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setRecs && setRecs.length > 0) {
        const s = setRecs[0]
        const inst = String(s.getString('zapi_instance_id') || '').trim()
        const tok = String(s.getString('zapi_token') || '').trim()
        const clTok = String(s.getString('zapi_client_token') || '').trim()
        if (inst && tok && clTok) {
          zapiCfg = { instance: inst, token: tok, clientToken: clTok }
        }
      }
    } catch (setErr) {
      console.log('[ESCALATION-NOTIFY-SETTINGS-ERR]', String(setErr))
    }

    if (!zapiCfg) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: 'zapi_not_configured' }),
      )
      return
    }

    // ---------- Envio ----------
    try {
      const zapiSendUrl =
        'https://api.z-api.io/instances/' +
        encodeURIComponent(zapiCfg.instance) +
        '/token/' +
        encodeURIComponent(zapiCfg.token) +
        '/send-text'
      const res = $http.send({
        url: zapiSendUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Client-Token': zapiCfg.clientToken,
        },
        body: JSON.stringify({ phone: '5511947518805', message: finalMessage }),
        timeout: 10,
      })
      const status = res.statusCode
      if (status >= 200 && status < 300) {
        let idAviso = ''
        try {
          const corpo = res.json || {}
          idAviso = String(corpo.messageId || corpo.id || '').trim()
        } catch (_) {}
        if (idAviso) {
          try {
            const outsAviso = $app.findRecordsByFilter(
              'escalation_outbox',
              'owner_phone = {:o} && status = {:s}',
              '-created',
              1,
              0,
              { o: '5511947518805', s: 'aguardando' },
            )
            if (outsAviso && outsAviso.length > 0) {
              outsAviso[0].set('notice_message_id', idAviso)
              $app.save(outsAviso[0])
            }
          } catch (_) {}
        }
        console.log(
          '[ESCALATION-NOTIFY-SENT]',
          JSON.stringify({ target: '5511947518805', status: status, noticeMessageId: idAviso }),
        )
      } else {
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: status, body: String(res.body || '').slice(0, 200) }),
        )
      }
    } catch (httpErr) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: String(httpErr).slice(0, 200) }),
      )
    }
  } catch (fatalErr) {
    console.log('[ESCALATION-NOTIFY-FATAL-ERR]', String(fatalErr))
  } finally {
    e.next()
  }
}, 'chat_control')
