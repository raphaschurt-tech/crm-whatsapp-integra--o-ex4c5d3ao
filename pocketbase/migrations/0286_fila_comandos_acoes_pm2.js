// AUTOR: Sistemas (28/12/2026)
//
// ACOES DA FILA DE COMANDOS DA VPS — `server_commands.acao` e um campo SELECT,
// ou seja, uma LISTA FECHADA no banco. Acrescentar a acao no codigo do agente
// nao basta: sem o valor aqui, o PocketBase recusa o registro com
//   "GoError: acao: Invalid value salvar_pm2."
// e o comando nunca sai do CRM. Aconteceu em 28/12 quando publiquei o agente
// 1.4 com as acoes novas e tentei enfileirar.
//
// O QUE ENTRA:
//   atualizar_agente  — ja existia no agente desde 1.3 e eu nunca consegui usar
//                       pela fila, porque faltava no select. Serve para forcar a
//                       conferencia de versao do worker na hora.
//   salvar_pm2        — `pm2 save`. Sem isso a VPS nao sobe `rpa-fiscal` nem
//                       `agente-crm` sozinha depois de reiniciar: o pm2 guarda a
//                       lista so em memoria e o fiscal fica parado em silencio.
//   iniciar_pm2       — start/restart idempotente (confere com `pm2 describe`).
//                       Criado porque em 28/12 eu mandei `pm2 restart rpa-fiscal`
//                       num processo que nunca tinha sido criado e a resposta foi
//                       "Process or Namespace not found".
//
// O QUE NAO MUDA: a lista e o agente continuam sendo barreira dupla. O CRM
// recusa acao fora da lista e o agente, na VPS, recusa tambem — ele monta o
// comando a partir de uma lista fixa, sem shell livre e sem parametro arbitrario.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const campo = col.fields.getByName('acao')
    if (!campo) throw new Error('campo acao nao encontrado em server_commands')

    const atuais = campo.values || []
    const novas = ['atualizar_agente', 'salvar_pm2', 'iniciar_pm2']
    for (let i = 0; i < novas.length; i++) {
      if (atuais.indexOf(novas[i]) === -1) atuais.push(novas[i])
    }
    campo.values = atuais
    app.save(col)
  },
  (app) => {
    // Volta para a lista original. Os registros que usarem as acoes novas
    // viram orfaos — por isso o down e destrutivo apenas para eles, nao para a
    // fila inteira.
    const col = app.findCollectionByNameOrId('server_commands')
    const campo = col.fields.getByName('acao')
    if (!campo) return
    const originais = [
      'status',
      'atualizar_worker',
      'rodar_ciclo',
      'rodar_dry',
      'ver_log',
      'reiniciar_pm2',
      'listar_pm2',
    ]
    campo.values = originais
    app.save(col)
  },
)
