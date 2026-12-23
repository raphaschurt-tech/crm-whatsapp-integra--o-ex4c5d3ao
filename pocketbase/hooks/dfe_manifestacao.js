// pocketbase/hooks/dfe_manifestacao.js
//
// RESULTADO DA MANIFESTAÇÃO DO DESTINATÁRIO (pedido do Raphael, 23/12/2026):
//   "quando fazemos entrada com nota tem que manifestar a nota do fornecedor"
//
// O worker DF-e (máquina da empresa, com o certificado) confirma a operação
// (evento 210200) na SEFAZ e conta o resultado aqui. Esta rota grava no
// nfe_processed: manifestacao_status (enviada/erro), manifestacao_em,
// manifestacao_protocolo e manifestacao_detalhe.
//
// Autenticação: X-DFe-Token, o mesmo das outras rotas do worker.
// Uma rota por arquivo (JSVM).
routerAdd('POST', '/backend/v1/dfe/manifestacao', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }
  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }
  if (!token) return e.json(401, { success: false, error: 'Token DFe não fornecido.' })

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }
    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')
    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const accessKey = String(body.access_key || '').replace(/\D/g, '')
    if (!accessKey || accessKey.length !== 44) {
      return e.json(400, { success: false, error: 'access_key (44 dígitos) obrigatório.' })
    }

    const ok = Boolean(body.ok)
    const cStat = String(body.c_stat || '')
    const xMotivo = String(body.x_motivo || '').slice(0, 400)
    const protocolo = String(body.protocolo || '').slice(0, 60)

    let nfe = null
    try {
      nfe = $app.findFirstRecordByFilter('nfe_processed', 'access_key = {:key}', {
        key: accessKey,
      })
    } catch (_) {}
    if (!nfe) {
      return e.json(404, { success: false, error: 'Nota não encontrada pelo access_key.' })
    }

    const agora = new Date().toISOString()
    nfe.set('manifestacao_status', ok ? 'enviada' : 'erro')
    nfe.set('manifestacao_em', agora)
    if (protocolo) nfe.set('manifestacao_protocolo', protocolo)
    nfe.set(
      'manifestacao_detalhe',
      ('cStat ' + (cStat || 'n/a') + ' — ' + (xMotivo || 'sem retorno')).slice(0, 500),
    )
    $app.save(nfe)

    console.log(
      '[DFE-MANIFESTACAO-RESULTADO]',
      JSON.stringify({
        access_key: accessKey,
        ok: ok,
        cStat: cStat,
        protocolo: protocolo,
      }),
    )

    return e.json(200, {
      success: true,
      nfe_id: nfe.id,
      manifestacao_status: nfe.getString('manifestacao_status'),
    })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})
