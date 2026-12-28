// AUTOR: Sistemas (28/12/2026)
//
// `log_pm2` na lista fechada de `server_commands.acao`.
//
// POR QUE: o worker de captura (index.js) NAO escreve log em /var/log — ele so
// fala pelo stdout, que o pm2 captura em ~/.pm2/logs/. A acao `ver_log` le
// apenas /var/log, entao o log do rpa-captura ficava invisivel para mim.
//
// Foi exatamente o que travou o diagnostico em 28/12: o rpa-captura subiu,
// consultou a SEFAZ as 17:37 e voltou cStat 656, e eu nao tinha como ler o que
// ele registrou. Sem o log eu so sei o resultado, nunca a causa.
//
// A SEGURANCA NAO MUDA: o nome do processo continua validado por lista fechada
// la no agente da VPS (`rpa-captura`, `rpa-fiscal`, `agente-crm`), nunca por
// texto livre virando caminho de arquivo.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const campo = col.fields.getByName('acao')
    if (!campo) throw new Error('campo acao nao encontrado em server_commands')

    const atuais = campo.values || []
    if (atuais.indexOf('log_pm2') === -1) atuais.push('log_pm2')
    campo.values = atuais
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const campo = col.fields.getByName('acao')
    if (!campo) return
    campo.values = (campo.values || []).filter(function (v) {
      return v !== 'log_pm2'
    })
    app.save(col)
  },
)
