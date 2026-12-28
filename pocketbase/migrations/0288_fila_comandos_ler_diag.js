// AUTOR: Sistemas (28/12/2026)
//
// `ler_diag` na lista fechada de `server_commands.acao`.
//
// POR QUE IMPORTA: quando a SEFAZ recusa com 656, o worker grava o corpo cru
// em `diag-656-<ts>.xml` dentro de /root/worker-dfe. Esse XML tem o `ultNSU`
// que a SEFAZ espera — e é exatamente o dado que decide o tratamento:
//
//   xMotivo "Deve ser aguardado 1 hora..."   -> consultou cedo demais apos 137
//   xMotivo "Deve ser utilizado o ultNSU..." -> consulta FORA DE SEQUENCIA
//
// A biblioteca nfewizard descarta esse campo na conversao para JSON, por isso
// o worker loga `[DFE-656-ADOTA-NSU] Sem adocao. nsuSefaz=''` e nunca consegue
// se alinhar sozinho: ele sabe que errou e nao sabe qual numero deveria usar.
//
// Sem essa acao eu so vejo o sintoma ("656 de novo"), nunca o numero real.
// Foi o que travou o diagnostico em 28/12.
//
// SEGURANCA: o agente valida o nome por regex (`diag-656-<numeros>.xml`) e,
// sem parametro, pega o mais recente de DIR. Nada de caminho livre.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const campo = col.fields.getByName('acao')
    if (!campo) throw new Error('campo acao nao encontrado em server_commands')

    const atuais = campo.values || []
    if (atuais.indexOf('ler_diag') === -1) atuais.push('ler_diag')
    campo.values = atuais
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const campo = col.fields.getByName('acao')
    if (!campo) return
    campo.values = (campo.values || []).filter(function (v) {
      return v !== 'ler_diag'
    })
    app.save(col)
  },
)
