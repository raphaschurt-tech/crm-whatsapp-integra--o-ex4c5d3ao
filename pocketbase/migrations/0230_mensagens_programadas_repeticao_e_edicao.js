/// <reference path="../pb_data/types.d.ts" />
// 0230 — Mensagens programadas: repetição, conta a pagar e edição
//
// PEDIDO (09/12, por áudio):
//   1. "quando salvar o disparo, coloca um botão do lado de fora, sem abrir, editar"
//      — hoje só existe Cancelar/Tentar/Excluir; mensagem salva não abre mais.
//   2. "dentro do novo disparo programado, coloca repetir mensalmente, semanalmente,
//      anualmente, aí já faz a programação do período que eu desejar"
//   3. "se tem uma conta que vence no dia tal, eu sei mandar a mensagem hoje:
//      vence tal" — aviso de vencimento, inclusive para o que não vem no DDA
//      (conta de telefone, energia).
//
// CAMPOS NOVOS em scheduled_messages (todos opcionais: nada do que existe quebra):
//   repeat_rule   '' | semanal | mensal | anual
//   repeat_until  última data permitida para gerar a próxima ocorrência
//   repeat_count  quantas vezes ao todo (0 ou vazio = sem limite)
//   repeat_done   quantas já foram geradas (a próxima sabe em que pé está)
//   group_id      liga todas as ocorrências do mesmo agendamento
//   due_date      vencimento da conta (para o aviso "vence dia X")
//   lead_days     quantos dias ANTES do vencimento a mensagem deve sair
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('scheduled_messages')

    const campos = [
      { name: 'repeat_rule', type: 'text', max: 20 },
      { name: 'repeat_until', type: 'date' },
      { name: 'repeat_count', type: 'number' },
      { name: 'repeat_done', type: 'number' },
      { name: 'group_id', type: 'text', max: 40 },
      { name: 'due_date', type: 'date' },
      { name: 'lead_days', type: 'number' },
    ]

    let mudou = false
    for (let i = 0; i < campos.length; i++) {
      const c = campos[i]
      if (!col.fields.getByName(c.name)) {
        if (c.type === 'text') {
          col.fields.add(new TextField({ name: c.name, max: c.max }))
        } else if (c.type === 'date') {
          col.fields.add(new DateField({ name: c.name }))
        } else {
          col.fields.add(new NumberField({ name: c.name }))
        }
        mudou = true
      }
    }
    if (mudou) app.save(col)

    // Índice para o disparador achar as ocorrências de um mesmo agendamento
    // e para varrer o que está pendente sem varrer a tabela inteira.
    try {
      const col2 = app.findCollectionByNameOrId('scheduled_messages')
      const idx = col2.indexes || []
      const temGrupo = idx.some((i) => String(i).indexOf('idx_sched_group') >= 0)
      if (!temGrupo) {
        col2.indexes = idx.concat(['CREATE INDEX idx_sched_group ON scheduled_messages (group_id)'])
        app.save(col2)
      }
    } catch (_) {}
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('scheduled_messages')
      const remover = [
        'repeat_rule',
        'repeat_until',
        'repeat_count',
        'repeat_done',
        'group_id',
        'due_date',
        'lead_days',
      ]
      for (let i = 0; i < remover.length; i++) {
        if (col.fields.getByName(remover[i])) col.fields.removeByName(remover[i])
      }
      app.save(col)
    } catch (_) {}
  },
)
