// Rota: POST /backend/v1/fiscal/estado
//
// POR QUE EXISTE (25/12/2026): o campo `settings.fiscal_live_enabled` nunca foi
// lido pelo worker — a unica mencao no codigo dele era um comentario. Ou seja:
// o CRM dizia "emissao liberada" e quem decidia o ambiente era a flag
// `--producao` na maquina. A trava existia de um lado so.
//
// Esta rota e o lado do CRM: o worker chama ANTES DE CADA CICLO e so emite em
// producao se `live` for true.
//
// AUTENTICACAO (corrigido em 25/12 apos erro real na VPS):
// O `fiscalModule.js` do worker chama esta rota com o token NO CORPO da
// requisicao — `crmPost(cfg, rota, corpo)` faz
// `body: JSON.stringify({...corpo, token: cfg.token})` e manda so o
// Content-Type como cabecalho. A primeira versao desta rota lia APENAS o
// cabecalho e o query string, entao recusava o worker com "token invalido"
// (HTTP 401) mesmo com o token certo. Agora aceita as TRES formas, na mesma
// ordem de prioridade das outras rotas da fila fiscal:
//   1. cabecalho X-DFe-Token / Authorization: Bearer / X-Api-Key
//   2. corpo JSON: { token: "..." }
//   3. query string: ?dfe_token=...
//
// Resposta e minima de proposito: so o que a decisao precisa. Nao devolve
// numero, chave, payload nem nada do tomador.
//
// JSVM: tudo inline no callback (cada callback roda em pool de VM separado).
routerAdd('POST', '/backend/v1/fiscal/estado', (e) => {
  // ---- 1) cabecalho
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }

  // ---- 2) corpo JSON (e por aqui que o worker manda)
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  if (!token && corpo && corpo.token) {
    token = String(corpo.token).trim()
  }

  // ---- 3) query string
  if (!token) {
    try {
      token = String(e.request.url.query().get('dfe_token') || '').trim()
    } catch (_) {
      token = ''
    }
  }

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  if (!st) return e.json(500, { ok: false, error: 'settings vazio' })

  const esperado = String(st.getString('dfe_worker_token') || '').trim()
  if (!esperado || token !== esperado) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  // Serie efetiva: enquanto fiscal_serie_teste for true, a fila usa a serie 2.
  const serieTeste = st.get('fiscal_serie_teste') === true
  return e.json(200, {
    ok: true,
    live: st.getBool('fiscal_live_enabled') === true,
    ambiente: String(st.getString('fiscal_environment') || ''),
    serie_teste: serieTeste,
    nfse_serie: String(st.getString('fiscal_nfse_serie') || ''),
    nfe_serie: String(st.getString('fiscal_nfe_serie') || ''),
    // Instrucao pronta para o worker decidir sem interpretar:
    permite_producao: st.getBool('fiscal_live_enabled') === true && serieTeste === false,
    // ALIQUOTA DO SIMPLES para o grupo totTrib/pTotTribSN da DPS.
    // O worker le daqui ANTES de cada ciclo, entao mudar o percentual na tela
    // vale no ciclo seguinte, sem editar config.json e sem reiniciar processo.
    // Vazio = worker usa o config.json / variavel de ambiente dele.
    p_tot_trib_sn: String(st.getString('fiscal_p_tot_trib_sn') || '').trim(),
    p_tot_trib_sn_competencia: String(
      st.getString('fiscal_p_tot_trib_sn_competencia') || '',
    ).trim(),
  })
})
