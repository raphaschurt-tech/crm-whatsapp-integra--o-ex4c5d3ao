// TEMPORARIO — reenfileirar o PED-0011 (7a vez), dentro da autorizacao do dono
// de 26/12 ("pode reenfileirar"). Removido logo apos o uso.
//
// A tentativa anterior chegou a Sefin e voltou HTTP 500 / E999. Confirmei no
// banco que a nota NAO foi gerada (sem chave de acesso, OS em "rejeitado"),
// entao reenviar e seguro. Causa achada validando o XML contra o XSD oficial:
// faltava o grupo <trib> em <valores>. Corrigido na 0.0.1001.
routerAdd('GET', '/backend/v1/reenf7', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'LFU3JX9sv1ksXpqaROJ6ISkHFNq4zU956TTiT7D0') {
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
    return e.json(500, { ok: false, error: String(err) })
  }
  console.log('[FISCAL-REENFILEIRADO-7]', JSON.stringify({ os: 'PED-0011', numero: antes.numero }))
  return e.json(200, { ok: true, antes: antes, mensagem: 'PED-0011 pendente, n ' + antes.numero })
})
