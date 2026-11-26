// Reconciliação do contador de NÃO LIDAS com o estado real do WhatsApp.
//
// Problema: o CRM só zera unread_count quando a conversa é aberta DENTRO do CRM.
// Quando o Raphael (ou qualquer atendente) lê a conversa direto no celular, o CRM
// continua mostrando o badge azul e a etiqueta "Novo".
//
// Solução: a própria Z-API é uma sessão do WhatsApp, então o campo "unread" do
// chat reflete o que foi lido no aparelho. A cada 5 minutos vasculhamos as
// conversas com unread_count > 0 no CRM e perguntamos à Z-API quantas mensagens
// ela considera não lidas. Quando a Z-API diz 0, o CRM zera também.
//
// MODO DE OPERAÇÃO (settings.ai_unread_reconcile_live):
//   - false/ausente -> SÓ MEDE e loga [UNREAD-RECONCILE-DRY]. Nenhuma escrita.
//   - true          -> aplica a correção no CRM.
//
// Regra de segurança: só mexemos quando a Z-API responde EXPLICITAMENTE um número.
// Resposta vazia, erro, timeout ou campo ausente NÃO altera nada (perder mensagem
// não lida é muito pior do que mostrar badge a mais).
//
// NOTA JSVM: toda a lógica fica DENTRO do callback. O Pool do PocketBase executa
// cada callback em uma VM separada, então função/const no topo do arquivo não
// existe em tempo de execução (Hook scoping error).

cronAdd('whatsapp-unread-reconcile', '*/5 * * * *', () => {
  console.log('[UNREAD-RECONCILE-START]', new Date().toISOString())

  // 0. Credenciais Z-API + modo de operação
  let cfg = null
  try {
    const lista = $app.findRecordsByFilter(
      'settings',
      "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
      '-created',
      10,
      0,
    )
    if (lista && lista.length === 1) cfg = lista[0]
  } catch (err) {
    console.log('[UNREAD-RECONCILE-ERR] falha ao ler settings: ' + (err.message || String(err)))
    return
  }

  if (!cfg) {
    console.log('[UNREAD-RECONCILE-SKIP] credenciais Z-API ausentes ou ambiguas')
    return
  }

  const modoAplicar = Boolean(cfg.get('ai_unread_reconcile_live'))
  const inst = String(cfg.get('zapi_instance_id') || '')
  const token = String(cfg.get('zapi_token') || '')
  const clientToken = String(cfg.get('zapi_client_token') || '')
  const headers = { 'Content-Type': 'application/json', 'Client-Token': clientToken }

  // 1. Conversas marcadas como não lidas no CRM
  let pendencias = []
  try {
    pendencias = $app.findRecordsByFilter(
      'chat_summaries',
      'unread_count > 0',
      '-last_message_at',
      20,
      0,
    )
  } catch (err) {
    console.log(
      '[UNREAD-RECONCILE-ERR] falha ao listar chat_summaries: ' + (err.message || String(err)),
    )
    return
  }

  if (!pendencias || pendencias.length === 0) {
    console.log('[UNREAD-RECONCILE-FINISH] nenhuma conversa pendente')
    return
  }

  const zeradas = []
  const ajustadas = []
  const mantidas = []
  const falhas = []

  for (let i = 0; i < pendencias.length; i++) {
    const rec = pendencias[i]
    const canonica = String(rec.getString('canonical_phone') || '')
    const atual = Number(rec.get('unread_count')) || 0

    // 2. Telefone no formato que a Z-API usa (55 + DDD + numero)
    let bruto = ''
    try {
      bruto = String(rec.getString('raw_phone') || '')
    } catch (_) {
      bruto = ''
    }
    let digitos = bruto.replace(/\D/g, '')
    if (!digitos) digitos = canonica.replace(/\D/g, '')
    if (digitos.length === 10 || digitos.length === 11) digitos = '55' + digitos

    if (digitos.length < 12 || digitos.length > 13) {
      falhas.push({ canonica: canonica, motivo: 'telefone_invalido' })
      continue
    }

    // 3. Perguntar à Z-API o estado real do chat
    let lido = null
    let detalheErro = ''
    try {
      const res = $http.send({
        url:
          'https://api.z-api.io/instances/' +
          encodeURIComponent(inst) +
          '/token/' +
          encodeURIComponent(token) +
          '/chats/' +
          digitos,
        method: 'GET',
        headers: headers,
        timeout: 20,
      })

      if (res.statusCode >= 200 && res.statusCode < 300 && res.json) {
        const corpo = res.json
        const valor =
          corpo.unread !== undefined && corpo.unread !== null ? corpo.unread : corpo.messagesUnread
        if (valor !== undefined && valor !== null && String(valor).trim() !== '') {
          const numero = Number(String(valor).replace(/[^0-9]/g, ''))
          if (!isNaN(numero)) lido = numero
          else detalheErro = 'unread_nao_numerico'
        } else {
          detalheErro = 'campo_unread_ausente'
        }
      } else {
        detalheErro = 'http_' + res.statusCode
      }
    } catch (ex) {
      detalheErro = 'excecao: ' + String(ex.message || ex).slice(0, 80)
    }

    // 4. Decidir (leitura falhou: não mexe em nada)
    if (lido === null) {
      falhas.push({ canonica: canonica, motivo: detalheErro })
      continue
    }

    if (lido === 0 && atual > 0) {
      if (!modoAplicar) {
        zeradas.push({ canonica: canonica, antes: atual, aplicado: false })
        console.log(
          '[UNREAD-RECONCILE-DRY] ' +
            JSON.stringify({ fim: digitos.slice(-4), crm: atual, zapi: 0, acao: 'zeraria' }),
        )
        continue
      }
      try {
        rec.set('unread_count', 0)
        $app.save(rec)
        zeradas.push({ canonica: canonica, antes: atual, aplicado: true })
        console.log(
          '[UNREAD-RECONCILE-CLEARED] ' +
            JSON.stringify({ fim: digitos.slice(-4), antes: atual, zapi: 0 }),
        )
      } catch (saveErr) {
        falhas.push({
          canonica: canonica,
          motivo: 'save: ' + String(saveErr.message || saveErr).slice(0, 70),
        })
      }
    } else if (lido > 0 && lido !== atual) {
      if (!modoAplicar) {
        ajustadas.push({ canonica: canonica, de: atual, para: lido, aplicado: false })
        console.log(
          '[UNREAD-RECONCILE-DRY] ' +
            JSON.stringify({ fim: digitos.slice(-4), crm: atual, zapi: lido, acao: 'ajustaria' }),
        )
        continue
      }
      try {
        rec.set('unread_count', lido)
        $app.save(rec)
        ajustadas.push({ canonica: canonica, de: atual, para: lido, aplicado: true })
        console.log(
          '[UNREAD-RECONCILE-ADJUSTED] ' +
            JSON.stringify({ fim: digitos.slice(-4), de: atual, para: lido }),
        )
      } catch (saveErr) {
        falhas.push({
          canonica: canonica,
          motivo: 'save: ' + String(saveErr.message || saveErr).slice(0, 70),
        })
      }
    } else {
      mantidas.push({ canonica: canonica, valor: atual })
    }
  }

  console.log(
    '[UNREAD-RECONCILE-FINISH] ' +
      JSON.stringify({
        modo: modoAplicar ? 'aplicando' : 'medindo',
        verificadas: pendencias.length,
        zeradas: zeradas.length,
        ajustadas: ajustadas.length,
        mantidas: mantidas.length,
        falhas: falhas.length,
        detalheFalhas: falhas.slice(0, 5),
      }),
  )
})
