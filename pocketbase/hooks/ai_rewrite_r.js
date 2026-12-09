// ============================================
// /r — DESARMADO em 09/12. NÃO ENVIA NADA.
// ============================================
//
// POR QUE ESTE ARQUIVO NÃO FAZ MAIS NADA
// --------------------------------------
// Existiam DUAS implementações do /r rodando ao mesmo tempo:
//
//   1. a ROTA em `whatsapp_webhook.js` (POST /backend/v1/whatsapp/webhook), que
//      tem as travas: só envia se a mensagem do dono CITA o aviso de escalada
//      (`referenceMessageId` == `escalation_outbox.notice_message_id`), bloqueia
//      fornecedor, bloqueia texto que parece conversa com assistente, e confere
//      se a mensagem é automática do WhatsApp;
//
//   2. ESTE model hook em `webhook_received`, que NÃO tinha nenhuma dessas
//      travas: bastava existir um vínculo com status 'aguardando' para ele
//      reformular e enviar QUALQUER texto do dono ao cliente daquele vínculo.
//
// VAZAMENTO CONFIRMADO (09/12, 10:35 BRT)
// ---------------------------------------
// O dono agendou "teste teste" para si mesmo. O disparo programado entregou
// certo no número dele (5511947518805). O eco da mensagem voltou ao webhook:
//
//   13:35:06.556 [AI-REWRITE-SENT] {"original":"teste teste","reformulado":"Teste, teste.",
//                                   "cliente":"5511****58","clienteNome":"Lúcio",...}
//   13:35:06.562 [R-BLOQUEADO-SEM-REFERENCIA] {"textSample":"teste teste","idadeMin":99999}
//
// A rota BLOQUEOU (segunda linha). Este arquivo, rodando em paralelo e sem
// nenhuma trava, ENVIOU (primeira linha) — para o Lúcio, que tinha uma escalada
// de cobrança aberta desde 10:25.
//
// O QUE FICA NO LUGAR
// -------------------
// Só a rota. Ela é a única que sabe distinguir "resposta ao aviso" de "qualquer
// mensagem do dono". Este arquivo fica aqui, inerte, apenas registrando que o
// webhook recebeu a mensagem — sem $http.send, sem IA, sem envio.
//
// ⚠️ Não reativar esta lógica aqui. Se precisar mexer no /r, é no
// `whatsapp_webhook.js`, no bloco "TRAVA PRINCIPAL (24/11)".

onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const fromMe = Boolean(rec.get('fromMe'))
    if (!fromMe) return
    // Observação silenciosa: nenhuma ação, nenhum envio, nenhuma chamada externa.
    // Mantido só para o log de auditoria mostrar que o arquivo está ativo e inerte.
    const msgId = String(rec.getString('messageId') || '')
    if (msgId && msgId.indexOf('agent_') === 0) {
      console.log('[R-MODEL-HOOK-INERTE]', JSON.stringify({ messageId: msgId }))
    }
  } catch (fatal) {
    console.log('[R-ERR]', String(fatal).slice(0, 200))
  } finally {
    e.next()
  }
}, 'webhook_received')
