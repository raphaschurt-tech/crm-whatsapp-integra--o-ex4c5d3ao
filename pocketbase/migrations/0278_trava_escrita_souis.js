// AUTOR: Sistemas (25/12/2026)
// 0278 — TRAVA DE ESCRITA DO SOU.IS sobre `products`.
//
// PEDIDO DO RAPHAEL (25/12/2026, texto): "quero travar o acesso dos produtos da
// souis, vou fazer varias alteracoes nos produtos no CRM e se vier os dados da
// souis pode apagar todo o trabalho consertado, entao quero que fique travado
// comunicacao com produto com a souis".
//
// Esta migration cria o campo que a trava le: `settings.souis_escrita_liberada`.
//
// POR QUE UM CAMPO NOVO E NAO SO O `souis_sync_paused` QUE JA EXISTE:
//   1) o `souis_sync_paused` ja foi ligado/desligado para pausar sync; usa-lo
//      como "trava definitiva" mistura duas intencoes diferentes;
//   2) `souis_enabled`/`souis_sync_paused` estao no schema como TEXTO, nao
//      booleano (conferido em 25/12) — comparacao `=== true` nunca e verdadeira
//      neles. Este campo nasce BoolField de verdade;
//   3) a trava exige DUAS condicoes para religar, de proposito. Nao existe
//      caminho de "aberto por engano".
//
// O padrao e `false` = escrita bloqueada. Ou seja: aplicar esta migration
// TRAVA o SOU.IS. E o que o dono pediu.
migrate(
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('settings')

      // 1) campo booleano da trava
      let existe = false
      try {
        existe = !!col.fields.getByName('souis_escrita_liberada')
      } catch (_) {
        existe = false
      }
      if (!existe) {
        col.fields.add(new BoolField({ name: 'souis_escrita_liberada' }))
        app.save(col)
        console.log('[0278] settings.souis_escrita_liberada criado')
      }

      // 2) aplica o estado pedido pelo dono: escrita BLOQUEADA.
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('souis_escrita_liberada', false)
      // deixa o sync pausado tambem, coerente com a decisao
      try {
        st.set('souis_sync_paused', true)
      } catch (_) {}
      app.save(st)
      console.log('[0278] SOU.IS travado: souis_escrita_liberada=false, souis_sync_paused=true')
    } catch (err) {
      console.log('[0278-ERR] ' + String(err).slice(0, 200))
    }
  },
  (app) => {
    // Rollback NAO religa a escrita do SOU.IS: apenas remove o campo. Religar
    // escrita e acao consciente, nao efeito de reverter migration.
    try {
      const col = app.findCollectionByNameOrId('settings')
      col.fields.removeByName('souis_escrita_liberada')
      app.save(col)
    } catch (_) {}
  },
)
