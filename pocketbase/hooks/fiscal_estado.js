// Rota: POST /backend/v1/fiscal/estado
//
// POR QUE EXISTE (25/12/2026): o campo `settings.fiscal_live_enabled` nunca foi
// lido pelo worker — a unica mencao no codigo dele era um comentario. Ou seja:
// o CRM dizia "emissao liberada" e quem decidia o ambiente era a flag
// `--producao` na maquina. A trava existia de um lado so.
//
// Esta rota e o lado do CRM: o worker chama ANTES DE CADA CICLO com o token
// dele e so emite em producao se `live` for true. Quem mexer no campo na tela
// passa a valer de verdade, sem precisar editar nada na maquina.
//
// AUTENTICACAO: a mesma do resto da fila fiscal — token do worker
// (`settings.dfe_worker_token`), aceito em header `X-DFe-Token`/`Authorization`
// ou em `?dfe_token=`. A rota NAO e publica e NAO exige login de usuario.
//
// Resposta e minima de proposito: so o que a decisao precisa. Nao devolve
// numero, chave, payload nem nada do tomador.
//
// JSVM: tudo inline no callback (cada callback roda em pool de VM separado).
routerAdd('POST', '/backend/v1/fiscal/estado', (e) => {
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }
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
  })
})
