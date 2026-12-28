// AUTOR: Sistemas (28/12/2026)
//
// RITMO DA CAPTURA DF-e = 4 HORAS.
//
// DECISÃO DO DONO (28/12): "quero conviver com o ritmo de 4 em 4 horas, até que
// a contabilidade volte a trabalhar e falo com eles, desde que se der uso
// indevido após o tempo volte a funcionar".
//
// POR QUE 4H E NÃO 3H: a contabilidade também consulta o mesmo CNPJ. A SEFAZ
// bloqueia 1h por CNPJ a cada consulta "cedo demais" (NT 2014.002, 3.11.4.1) e
// CADA tentativa durante o bloqueio ZERA o relógio. Com 3h de intervalo o nosso
// ciclo caía dentro da janela de bloqueio da contabilidade com frequência. Com
// 4h sobra folga: mesmo que ela consulte na hora errada, a próxima tentativa
// nossa já está 4h adiante, e o 656 deixa de ser a regra.
//
// O VALOR É LIDO PELO WORKER: `GET /backend/v1/dfe/status` devolve
// `poll_interval_hours`, e o `index.js` reagenda o cron sozinho a cada boot e a
// cada ciclo (`applyConfiguredPollInterval` -> `0 */4 * * *`). Não precisa
// reiniciar nem republicar nada na VPS: no próximo ciclo ela adota 4h.
//
// O ALARME USA ESSE MESMO CAMPO para decidir quando considerar o worker
// "parado" (3x o intervalo = 12h). Mudar aqui muda os dois juntos, de propósito.
//
// SE ALGUM DIA VOLTAR PARA 3H: é só rodar o mesmo update com 3. Nada mais
// depende do número.
migrate(
  (app) => {
    let rec = null
    try {
      rec = app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      rec = null
    }
    if (!rec) return

    const antes = Number(rec.get('dfe_poll_interval_hours') || 0)
    rec.set('dfe_poll_interval_hours', 4)
    app.save(rec)
    console.log('[MIGRATION-0290] dfe_poll_interval_hours: ' + antes + ' -> 4 (ritmo de captura)')
  },
  (app) => {
    let rec = null
    try {
      rec = app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      rec = null
    }
    if (!rec) return
    rec.set('dfe_poll_interval_hours', 3)
    app.save(rec)
  },
)
