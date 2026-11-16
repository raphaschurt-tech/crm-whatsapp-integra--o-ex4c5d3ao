// TEMPORARIO — diagnostico: testa quais modelos a chave OpenAI da conta aceita. Remover depois.
routerAdd('GET', '/backend/v1/ai/model-check', (e) => {
  const q = e.requestInfo().query
  if (String(q['t'] || '') !== 'diag7f3a91') {
    return e.json(403, { ok: false })
  }
  let key = ''
  try {
    const recs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    key = recs && recs.length ? String(recs[0].getString('openai_api_key') || '') : ''
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  if (!key) return e.json(200, { ok: false, error: 'openai_api_key vazia' })

  const alvos = [
    'gpt-6.1-terra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-terra',
    'gpt-4o',
    'gpt-4o-mini',
  ]
  const resultado = []
  for (let i = 0; i < alvos.length; i++) {
    const m = alvos[i]
    let status = 0
    let erro = ''
    let ok = false
    try {
      const res = $http.send({
        url: 'https://api.openai.com/v1/chat/completions',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model: m,
          messages: [
            {
              role: 'user',
              content: 'Responda só: Boa noite, Nome! Tudo bem? Como posso te ajudar?',
            },
          ],
          max_tokens: 40,
          temperature: 0,
        }),
        timeout: 25,
      })
      status = res.statusCode
      if (status >= 200 && status < 300) {
        ok = true
        const txt =
          res.json && res.json.choices && res.json.choices[0] && res.json.choices[0].message
            ? String(res.json.choices[0].message.content || '')
            : ''
        resultado.push({ modelo: m, ok: ok, status: status, resposta: txt.slice(0, 120) })
        continue
      }
      const body = res.json || {}
      erro = String((body.error && body.error.message) || res.body || '').slice(0, 160)
    } catch (httpErr) {
      erro = String(httpErr).slice(0, 160)
    }
    resultado.push({ modelo: m, ok: ok, status: status, erro: erro })
  }
  console.log('[MODEL-CHECK]', JSON.stringify(resultado))
  return e.json(200, { ok: true, resultado: resultado })
})
