// 0277 — Liga fiscal_live_enabled, autorizado pelo Raphael em 25/12/2026.
//
// AUTORIZACAO EXPRESSA (audio de 25/12 01:37):
//   "pode ligar para fazer os testes... liga o fiscal live e coordena com ele"
//
// O QUE ISSO REALMENTE FAZ (precisa ficar escrito, para ninguem se enganar):
//   fiscal_live_enabled NAO e lido pelo fiscalModule.js do worker — conferi no
//   codigo, so aparece num comentario. A trava real de emissao e a flag
//   `--producao` mais a env FISCAL_PRODUCAO_CONFIRMADA=1 na maquina. Sem a
//   flag, o worker sobe em tpAmb 2 (producao restrita / homologacao), que NAO
//   tem valor fiscal e NAO consome a numeracao de producao.
//
//   Ou seja: ligar este campo aqui registra a intencao no CRM e libera as telas,
//   mas quem decide o ambiente e a flag do worker. Nao é a chave que "liga a
//   emissao real". Se um dia o fiscalModule passar a consultar este campo, a
//   trava de verdade fica no CRM.
migrate(
  (app) => {
    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_live_enabled', true)
      app.save(st)
      console.log(
        '[0277] fiscal_live_enabled = true (ambiente continua ' +
          st.getString('fiscal_environment') +
          ', serie de teste ' +
          String(st.get('fiscal_serie_teste')) +
          ')',
      )
    } catch (err) {
      console.log('[0277-ERR] ' + String(err).slice(0, 180))
    }
  },
  (app) => {
    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_live_enabled', false)
      app.save(st)
    } catch (_) {}
  },
)
