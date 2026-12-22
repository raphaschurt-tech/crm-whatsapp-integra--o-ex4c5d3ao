// ============================================
// pocketbase/hooks/ai_escalation_notifier.js
// ROTA DE TESTE /backend/v1/ai/test-escalation-notify — 100% INLINE
// ============================================
// Regra do JSVM (guia Skip Cloud): callbacks de rota/hook rodam em VM separada.
// NADA de globalThis, NADA de função de topo reutilizada dentro do callback:
// toda a lógica de envio fica inline no corpo do routerAdd.
//
// A notificação REAL de escalada (criação/update de chat_control) vive em
// pocketbase/hooks/ai_escalation_notify.js — este arquivo é só a rota de teste.
//
// Aceita os mesmos parâmetros de body de antes: phone, reason, incomingText, bypassDedupe.
// Chamada sem body envia mensagem de verdade e responde {"ok":true,"result":{"sent":true,"status":200,...}}.
// Rota de teste é manual: SEM dedupe — sempre envia.
// ============================================

routerAdd(
  'POST',
  '/backend/v1/ai/test-escalation-notify',
  (e) => {
    // Somente administradores (ou superusers) podem disparar a rota de teste.
    const papelAdmin =
      e.auth &&
      (e.auth.collection().name === '_superusers' ||
        String(e.auth.getString('role') || '') === 'admin')
    if (!papelAdmin) {
      return e.json(403, { ok: false, error: 'forbidden' })
    }
    try {
      let reqBody = {}
      try {
        reqBody = e.requestInfo().body || {}
      } catch (_) {
        reqBody = {}
      }

      const phone = reqBody.phone ? String(reqBody.phone).trim() : '11999990000'
      const reason = reqBody.reason ? String(reqBody.reason).trim() : 'reclamacao'
      const incomingText = reqBody.incomingText
        ? String(reqBody.incomingText).trim()
        : 'peça veio com defeito e prazo estourou'
      // bypassDedupe aceito por compatibilidade; a rota de teste nunca deduplica.
      const bypassDedupe = Boolean(reqBody.bypassDedupe)

      if (!phone) {
        console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'missing_phone' }))
        return e.json(200, {
          ok: true,
          result: { sent: false, skipped: true, reason: 'missing_phone' },
        })
      }

      console.log(
        '[ESCALATION-NOTIFY-START]',
        JSON.stringify({ chatControlId: 'test-route', phone: phone, transition: 'create' }),
      )

      // ---------- Canonical phone ----------
      let canonPhone = phone.replace(/\D/g, '')
      if (canonPhone.startsWith('55') && canonPhone.length >= 12) {
        canonPhone = canonPhone.slice(2)
      }

      // ---------- Nome do cliente em customers (tolera com/sem DDI 55) ----------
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
          if (rawName && !isDigits) {
            customerName = rawName
          }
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

      // ---------- Rótulo do motivo ----------
      let reasonLabel = reason
      if (reason === 'reclamacao') reasonLabel = 'Reclamação'
      else if (reason === 'nota') reasonLabel = 'Nota Fiscal'
      else if (reason === 'cobranca') reasonLabel = 'Cobrança'
      else if (reason === 'interesse_compra') reasonLabel = 'Interesse de Compra'
      else if (reason === 'aplicacao') reasonLabel = 'Aplicação de Peça'
      else if (reason === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
      else if (reason === 'ia_transfer') reasonLabel = 'Transferência da IA'

      // ---------- Assunto ----------
      let subject = ''
      if (incomingText && incomingText !== '/atendente' && incomingText.length > 3) {
        const clean = incomingText.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ')
        subject = clean.length > 80 ? clean.slice(0, 77) + '...' : clean
      } else {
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
      }
      if (!subject) {
        if (reason === 'reclamacao') subject = 'Reclamação ou insatisfação com atendimento/peça'
        else if (reason === 'nota') subject = 'Problema ou dúvida sobre nota fiscal / DANFE'
        else if (reason === 'cobranca') subject = 'Dúvida ou solicitação sobre cobrança/financeiro'
        else if (reason === 'interesse_compra') subject = 'Interesse de compra / cotação formal'
        else if (reason === 'aplicacao') subject = 'Dúvida de aplicação de peça (requer atendente)'
        else if (reason === 'comando_atendente') subject = 'Cliente solicitou atendente humano'
        else if (reason === 'ia_transfer') subject = 'Transferência automática da IA'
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

      // ---------- Mensagem final ----------
      const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
      const finalMessage =
        '🔔 ESCALADA — Cliente ' +
        clientPart +
        ' | Motivo: ' +
        reasonLabel +
        ' | Assunto: ' +
        subject +
        ' | ' +
        timeStr

      console.log(
        '[ESCALATION-NOTIFY-PREPARED]',
        JSON.stringify({
          target: '5511947518805',
          message: finalMessage,
          motivo: reasonLabel,
          assunto: subject,
        }),
      )

      // ---------- Vínculo para o comando /r (rota de teste) ----------
      try {
        const outColT = $app.findCollectionByNameOrId('escalation_outbox')
        const novoOutT = new Record(outColT)
        novoOutT.set('owner_phone', '5511947518805')
        novoOutT.set('client_phone', phone)
        novoOutT.set('cliente_nome', customerName || '')
        novoOutT.set('motivo', reason)
        novoOutT.set('assunto', subject)
        novoOutT.set('status', 'aguardando')
        $app.save(novoOutT)
        console.log(
          '[ESCALATION-OUTBOX-SAVED]',
          JSON.stringify({ origem: 'rota_teste', clientId: novoOutT.id }),
        )
      } catch (outTErr) {
        console.log('[ESCALATION-OUTBOX-ERR]', String(outTErr).slice(0, 200))
      }

      // ---------- Z-API: credenciais de settings ----------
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
        return e.json(200, {
          ok: true,
          result: { sent: false, status: 0, error: 'zapi_not_configured', message: finalMessage },
        })
      }

      // ---------- Envio Z-API ----------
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
          console.log(
            '[ESCALATION-NOTIFY-SENT]',
            JSON.stringify({
              target: '5511947518805',
              status: status,
              chatControlId: 'test-route',
            }),
          )
          return e.json(200, {
            ok: true,
            result: { sent: true, status: status, message: finalMessage },
          })
        } else {
          const bodyStr = String(res.body || '')
          console.log(
            '[ESCALATION-NOTIFY-FAILED]',
            JSON.stringify({ status: status, body: bodyStr.slice(0, 200) }),
          )
          return e.json(200, {
            ok: true,
            result: {
              sent: false,
              status: status,
              error: bodyStr.slice(0, 200),
              message: finalMessage,
            },
          })
        }
      } catch (httpErr) {
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: 0, body: String(httpErr).slice(0, 200) }),
        )
        return e.json(200, {
          ok: true,
          result: {
            sent: false,
            status: 0,
            error: String(httpErr).slice(0, 200),
            message: finalMessage,
          },
        })
      }
    } catch (fatalErr) {
      console.log('[ESCALATION-NOTIFY-FATAL-ERR]', String(fatalErr))
      return e.json(200, { ok: true, result: { sent: false, error: String(fatalErr) } })
    }
  },
  $apis.requireAuth(),
)

// Gatilho de teste via GET na MESMA rota: apenas faz proxy do POST acima
// (a lógica continua única e inline no POST). Permite validar a rota de teste
// sem cliente HTTP POST. Parâmetros opcionais via query: phone, reason, incomingText.
routerAdd(
  'GET',
  '/backend/v1/ai/test-escalation-notify',
  (e) => {
    const papelAdmin =
      e.auth &&
      (e.auth.collection().name === '_superusers' ||
        String(e.auth.getString('role') || '') === 'admin')
    if (!papelAdmin) {
      return e.json(403, { ok: false, error: 'forbidden' })
    }
    try {
      const q = e.requestInfo().query || {}
      const body = {}
      if (q.phone) body.phone = String(q.phone)
      if (q.reason) body.reason = String(q.reason)
      if (q.incomingText) body.incomingText = String(q.incomingText)
      const res = $http.send({
        url: 'https://crm-whatsapp-integracao-aee3e.shrd03.internal.goskip.dev/backend/v1/ai/test-escalation-notify',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: String(e.request.header.get('Authorization') || ''),
        },
        body: JSON.stringify(body),
        timeout: 15,
      })
      let parsed = null
      try {
        parsed = JSON.parse(String(res.body || 'null'))
      } catch (_) {
        parsed = { raw: String(res.body || '').slice(0, 400) }
      }
      return e.json(200, { proxiedStatus: res.statusCode, result: parsed })
    } catch (gErr) {
      console.log('[ESCALATION-NOTIFY-GET-PROXY-ERR]', String(gErr))
      return e.json(200, { ok: false, error: String(gErr).slice(0, 300) })
    }
  },
  $apis.requireAuth(),
)
