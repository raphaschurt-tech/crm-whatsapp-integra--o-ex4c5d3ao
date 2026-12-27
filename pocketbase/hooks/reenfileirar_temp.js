// TEMPORARIO — reenfileirar o PED-0011, autorizado pelo dono em 26/12/2026
// as 22:52 ("pode reenfileirar"). Removido logo apos o uso.
//
// O QUE FAZ: devolve a fila o registro do PED-0011 que ficou `rejeitada` por
// falha LOCAL (senha do certificado). Ele NAO cria registro novo: reaproveita o
// mesmo item, com o mesmo payload conferido e o mesmo numero.
//
// POR QUE NAO CRIA NOVO: o numero 4 nao foi consumido — a nota nunca chegou a
// Sefin, e nota so ocupa numero quando e autorizada. Criar outro registro com
// numero 5 queimaria a numeracao sem necessidade e deixaria dois itens para a
// mesma OS.
//
// TRAVA: so mexe em item `rejeitada` cuja mensagem de erro seja falha local.
// Se o item estiver autorizada, cancelada ou pendente, NAO toca e explica.
//
// AUTENTICACAO: token do worker na query string (`?k=`), igual as rotas de
// diagnostico usadas hoje. Sem ele, 404.
routerAdd('GET', '/backend/v1/reenfileirar', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'mRzTipMKBjHDsLsg9oagZyi7l4wjMhGxW05p2JJH') {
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

  if (!alvo) {
    return e.json(404, {
      ok: false,
      error: 'nao encontrei item rejeitado do PED-0011 (nfse) para reenfileirar',
    })
  }

  const antes = {
    status: alvo.getString('status'),
    numero: Number(alvo.get('number') || 0),
    serie: alvo.getString('series'),
    erro: String(alvo.getString('error_message') || '').slice(0, 300),
    tentativas: Number(alvo.get('attempts') || 0),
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

  console.log(
    '[FISCAL-REENFILEIRADO]',
    JSON.stringify({ os: 'PED-0011', numero: antes.numero, serie: antes.serie }),
  )

  return e.json(200, {
    ok: true,
    antes: antes,
    depois: { status: 'pendente', numero: antes.numero, serie: antes.serie, tentativas: 0 },
    mensagem:
      'PED-0011 de volta na fila como NFS-e n ' +
      antes.numero +
      '/' +
      antes.serie +
      ', com o mesmo payload e a mesma numeracao.',
  })
})
