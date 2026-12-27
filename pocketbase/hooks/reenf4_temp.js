// TEMPORARIO — reenfileirar o PED-0011 (4a vez), dentro da autorizacao do dono
// de 26/12 ("pode reenfileirar"). Removido logo apos o uso.
//
// O item caiu de novo por falha LOCAL: "unable to get local issuer certificate"
// — o Node nao confiava na cadeia da Sefin. A Sefin nunca viu o payload.
// Corrigido na 0.0.998. Mesma regra: reaproveita o registro, numero 4.
routerAdd('GET', '/backend/v1/reenf4', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'xWnnEsiYBEq2jITGwpRGGbKE5hmpVRd2n4zVxewf') {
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
    return e.json(500, { ok: false, error: String(err) })
  }
  if (!alvo) return e.json(404, { ok: false, error: 'nenhum item rejeitado do PED-0011' })

  const antes = {
    numero: Number(alvo.get('number') || 0),
    serie: alvo.getString('series'),
    erro: String(alvo.getString('error_message') || '').slice(0, 150),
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
    return e.json(500, { ok: false, error: String(err) })
  }
  console.log('[FISCAL-REENFILEIRADO-4]', JSON.stringify({ os: 'PED-0011', numero: antes.numero }))
  return e.json(200, { ok: true, antes: antes, mensagem: 'PED-0011 pendente, n ' + antes.numero })
})
