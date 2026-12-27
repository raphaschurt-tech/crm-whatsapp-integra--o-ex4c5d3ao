// TEMPORARIO — reenfileirar o PED-0011 (2a vez), autorizado pelo dono em
// 26/12/2026 ("pode reenfileirar"). Removido logo apos o uso.
//
// O item ficou `rejeitada` por falha LOCAL outra vez: "Unsupported PKCS12 PFX
// data" — o Node/OpenSSL recusou o formato do .pfx. A Sefin nunca viu o
// conteudo. Corrigido em fiscalModule.js (0.0.984): o mTLS passa a ser montado
// com o certificado e a chave em PEM, extraidos pelo node-forge.
//
// Mesma regra da vez anterior: reaproveita o item, mesmo numero (4), nao cria
// registro novo — nota so ocupa numero quando e autorizada.
routerAdd('GET', '/backend/v1/reenf2', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'BUKfl2HX7OtQd8aqJVSNUESDBWFtrQz8MDYU83gb') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  let alvo = null
  try {
    const achados = $app.findRecordsByFilter(
      'fiscal_queue',
      'order_code = "PED-0011" && document_type = "nfse"',
      '-updated',
      5,
      0,
    )
    for (let i = 0; i < achados.length; i++) {
      if (achados[i].getString('status') === 'rejeitada') {
        alvo = achados[i]
        break
      }
    }
  } catch (err) {
    return e.json(500, { ok: false, error: 'consulta falhou: ' + String(err) })
  }

  if (!alvo) return e.json(404, { ok: false, error: 'nenhum item rejeitado do PED-0011' })

  const antes = {
    numero: Number(alvo.get('number') || 0),
    serie: alvo.getString('series'),
    erro: String(alvo.getString('error_message') || '').slice(0, 200),
  }

  alvo.set('status', 'pendente')
  alvo.set('attempts', 0)
  alvo.set('error_message', '')
  alvo.set('response', '')
  alvo.set('access_key', '')
  alvo.set('protocol', '')
  alvo.set('sent_at', null)
  alvo.set('finished_at', null)
  try {
    $app.save(alvo)
  } catch (err) {
    return e.json(500, { ok: false, error: 'nao consegui salvar: ' + String(err) })
  }

  console.log('[FISCAL-REENFILEIRADO-2]', JSON.stringify({ os: 'PED-0011', numero: antes.numero }))
  return e.json(200, {
    ok: true,
    antes: antes,
    mensagem: 'PED-0011 pendente de novo, n ' + antes.numero,
  })
})
