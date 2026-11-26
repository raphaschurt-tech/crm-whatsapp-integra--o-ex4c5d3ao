// SONDA TEMPORÁRIA — DESLIGAR ATÉ 30/11/2026
// Verifica se o campo "unread" da Z-API é confiável: lista os chats da instância
// e devolve quantos têm unread > 0, junto de uma amostra.
// Token: diag7f3a91
routerAdd('GET', '/backend/v1/zz_diag_unread', (e) => {
  if (String(e.request.url.query().get('token') || '') !== 'diag7f3a91') {
    return e.json(403, { error: 'forbidden' })
  }

  const lista = $app.findRecordsByFilter(
    'settings',
    "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
    '-created',
    10,
    0,
  )
  if (!lista || lista.length !== 1) return e.json(400, { error: 'settings' })

  const cfg = lista[0]
  const inst = String(cfg.get('zapi_instance_id') || '')
  const token = String(cfg.get('zapi_token') || '')
  const clientToken = String(cfg.get('zapi_client_token') || '')
  const headers = { 'Content-Type': 'application/json', 'Client-Token': clientToken }

  // Modo 1: consulta UM telefone específico (?phone=5511...)
  const telefone = String(e.request.url.query().get('phone') || '').replace(/\D/g, '')
  if (telefone) {
    let um = null
    try {
      um = $http.send({
        url:
          'https://api.z-api.io/instances/' +
          encodeURIComponent(inst) +
          '/token/' +
          encodeURIComponent(token) +
          '/chats/' +
          telefone,
        method: 'GET',
        headers: headers,
        timeout: 30,
      })
    } catch (ex) {
      return e.json(500, { error: String(ex.message || ex) })
    }
    return e.json(200, {
      telefone: telefone,
      status: um.statusCode,
      corpo: um.json || String(um.body || '').slice(0, 400),
    })
  }

  const pagina = String(e.request.url.query().get('page') || '1')
  const tamanho = String(e.request.url.query().get('pageSize') || '100')

  let res = null
  try {
    res = $http.send({
      url:
        'https://api.z-api.io/instances/' +
        encodeURIComponent(inst) +
        '/token/' +
        encodeURIComponent(token) +
        '/chats?page=' +
        pagina +
        '&pageSize=' +
        tamanho,
      method: 'GET',
      headers: headers,
      timeout: 40,
    })
  } catch (ex) {
    return e.json(500, { error: String(ex.message || ex) })
  }

  if (res.statusCode < 200 || res.statusCode >= 300) {
    return e.json(200, { status: res.statusCode, body: String(res.body || '').slice(0, 300) })
  }

  const arr = Array.isArray(res.json) ? res.json : []
  let comNaoLidas = 0
  let soma = 0
  const amostra = []

  for (let i = 0; i < arr.length; i++) {
    const c = arr[i] || {}
    const bruto = c.unread !== undefined && c.unread !== null ? c.unread : c.messagesUnread
    const n = Number(
      String(bruto === undefined || bruto === null ? '0' : bruto).replace(/[^0-9]/g, ''),
    )
    if (!isNaN(n) && n > 0) {
      comNaoLidas++
      soma += n
      if (amostra.length < 15) {
        amostra.push({
          telefone: String(c.phone || '').slice(0, 6) + '****' + String(c.phone || '').slice(-2),
          nome: String(c.name || '').slice(0, 24),
          unread: n,
          ultimaMensagem: c.lastMessageTime,
        })
      }
    }
  }

  return e.json(200, {
    totalChatsNestaPagina: arr.length,
    chatsComNaoLidas: comNaoLidas,
    somaNaoLidas: soma,
    amostra: amostra,
    chavesDoPrimeiroChat: arr.length > 0 ? Object.keys(arr[0]) : [],
    primeiroChat: arr.length > 0 ? arr[0] : null,
  })
})
