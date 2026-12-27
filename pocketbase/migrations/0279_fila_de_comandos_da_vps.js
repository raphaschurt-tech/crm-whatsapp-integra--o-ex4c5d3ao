// AUTOR: Sistemas (27/12/2026)
// 0279 — Fila de comandos para a VPS.
//
// POR QUE EXISTE: eu nao tenho como operar a VPS. Medido em 26 e 27/12: nao ha
// ssh/scp no meu ambiente, a porta 22 esta bloqueada daqui para fora, e o
// hPanel da Hostinger fica atras do Cloudflare ("Verify you are human"), que
// barra navegador automatizado. O unico caminho que os dois lados alcancam e o
// HTTPS do CRM — a VPS fala com ele a cada ciclo, e eu tambem.
//
// DESENHO, e onde esta a seguranca:
//   1. Eu escrevo o pedido nesta colecao.
//   2. Um agente na VPS le os pendentes a cada minuto.
//   3. O agente compara a acao contra uma LISTA FECHADA e valida o parametro
//      por regex. Nao existe shell livre: fora da lista, ele recusa.
//   4. A saida volta para o mesmo registro e eu leio.
//
// O QUE ISSO *NAO* E: nao e backdoor com shell. Quem escrever aqui so dispara
// as acoes previstas, com parametros revalidados pelo agente. Para ampliar,
// muda-se o agente na VPS (com o dono) — nunca o CRM sozinho.
//
// ACESSO: nenhuma regra de API publica. Nem admin entra por /api/collections.
// A troca com a VPS passa pelas rotas de hooks/server_commands.js, com o token
// do worker.
migrate(
  (app) => {
    try {
      app.findCollectionByNameOrId('server_commands')
      return // ja existe: migration idempotente
    } catch (_) {}

    const colecao = new Collection({
      name: 'server_commands',
      type: 'base',
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: 'acao',
          type: 'select',
          required: true,
          maxSelect: 1,
          // LISTA FECHADA. O agente na VPS recusa qualquer coisa fora daqui.
          values: [
            'status',
            'atualizar_worker',
            'rodar_ciclo',
            'rodar_dry',
            'ver_log',
            'reiniciar_pm2',
            'listar_pm2',
          ],
        },
        // Parametro livre, mas sempre validado pelo agente conforme a acao.
        { name: 'parametro', type: 'text', max: 200 },
        {
          name: 'status',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['pendente', 'executando', 'concluido', 'recusado', 'erro'],
        },
        { name: 'solicitante', type: 'text', max: 60 },
        { name: 'saida', type: 'text', max: 100000 },
        { name: 'executado_em', type: 'date' },
        { name: 'duracao_ms', type: 'number' },
      ],
      // Um indice por campo declarado. `created` e campo de sistema e nao pode
      // ser indexado por aqui — foi o que derrubou a primeira tentativa.
      indexes: ['CREATE INDEX idx_sc_status ON server_commands (status)'],
    })
    app.save(colecao)
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('server_commands'))
    } catch (_) {}
  },
)
