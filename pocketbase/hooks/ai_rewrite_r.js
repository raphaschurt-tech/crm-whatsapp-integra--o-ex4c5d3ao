// ============================================
// /r — o dono responde pelo aviso de escalada e a IA reformula antes de enviar
// ============================================
// Fluxo:
//  1) O CRM manda o aviso de escalada no WhatsApp do dono e grava o vínculo na
//     colecao escalation_outbox (owner_phone -> client_phone).
//  2) O dono responde NA CONVERSA DO AVISO (o chat onde recebeu o 🔔).
//  3) Este hook reconhece a resposta, reformula com a IA (sem inventar nada) e
//     envia ao cliente pelo Z-API.
//  4) A resposta do dono NUNCA vai crua para o cliente: só a versao reformulada.
//
// Regras do JSVM do Skip: lógica 100% INLINE, sem globalThis, sem helper de outro arquivo.

const OWNER_PHONE = '5511947518805'

routerAdd('POST', '/backend/v1/whatsapp/webhook-r', (e) => {
  return e.json(200, { ok: true, note: 'use o webhook principal' })
})

// Callback do webhook principal é tratado em whatsapp_webhook.js; aqui só a rota
// de teste manual, que exercita a mesma lógica inline.
routerAdd('POST', '/backend/v1/ai/rewrite-test', (e) => {
  let body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {}
  if (String(body.token || '') !== 'diag7f3a91') {
    return e.json(403, { ok: false })
  }
  const texto = String(body.texto || '').trim()
  const cliente = String(body.cliente || '5511947518805').trim()
  if (!texto) return e.json(400, { ok: false, error: 'texto obrigatorio' })

  let openaiKey = ''
  try {
    const recs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    openaiKey = recs && recs.length ? String(recs[0].get('openai_api_key') || '') : ''
  } catch (_) {}
  if (!openaiKey) return e.json(200, { ok: false, error: 'openai_api_key ausente' })

  const instrucao = [
    'Você reescreve a mensagem de um atendente da RPA AUTO PARTS antes de ela ir para o cliente no WhatsApp.',
    '',
    'REGRA DE OURO: você pode mudar o TOM, nunca o CONTEÚDO.',
    '',
    'PROIBIDO acrescentar informação que não esteja no texto original: preço, prazo, data, desconto, produto, estoque, quantidade.',
    'PROIBIDO acrescentar AÇÃO ou COMPROMISSO que o atendente não assumiu. Exemplos de erro grave:',
    '  - original "não sei ainda" -> ERRADO escrever "vou verificar e te falo".',
    '  - original "vou ver com o chefe" -> ERRADO escrever "já te retorno hoje".',
    '  - original "essa peça acabou" -> ERRADO escrever "posso encomendar para você".',
    'PROIBIDO acrescentar palavra solta no fim ("por favor", "ok", "combinado", "qualquer coisa") se não estiver no original.',
    'PROIBIDO usar emoji.',
    '',
    'O QUE VOCÊ DEVE FAZER: deixar a mensagem CORDIAL e acolhedora usando apenas palavras de cortesia — "claro", "sem problema", "com certeza", "desculpe", "fico feliz em ajudar". Cortesia é forma, não é fato.',
    '',
    'Se o original já é cordial, mexa o mínimo possível. Se o original é seco, aqueça só o tratamento.',
    'Se o original não responde a pergunta do cliente, sua versão também não responde — não invente resposta.',
    '',
    'Nunca use: "Como posso ajudar?", "estou à disposição", "é só avisar", "prezado cliente", "informamos que".',
    '',
    'Responda SOMENTE com a mensagem final. Sem aspas, sem explicação, sem rótulo.',
  ].join('\n')

  const res = $http.send({
    url: 'https://api.openai.com/v1/chat/completions',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + openaiKey },
    body: JSON.stringify({
      model: 'gpt-6.1-terra',
      messages: [
        { role: 'system', content: instrucao },
        { role: 'user', content: texto },
      ],
      max_completion_tokens: 300,
      reasoning_effort: 'none',
    }),
    timeout: 30,
  })

  if (res.statusCode < 200 || res.statusCode >= 300) {
    const errBody = res.json || {}
    return e.json(200, {
      ok: false,
      status: res.statusCode,
      error: String((errBody.error && errBody.error.message) || res.body || '').slice(0, 300),
    })
  }
  const out =
    res.json && res.json.choices && res.json.choices[0] && res.json.choices[0].message
      ? String(res.json.choices[0].message.content || '').trim()
      : ''
  console.log(
    '[AI-REWRITE-TEST]',
    JSON.stringify({
      original: texto.slice(0, 200),
      reformulado: out.slice(0, 200),
      cliente: cliente,
    }),
  )
  return e.json(200, { ok: true, original: texto, reformulado: out })
})
