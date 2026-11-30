/// <reference path="../pb_data/types.d.ts" />
// 0193 — Mensagens agendadas + calendário de feriados compartilhado
//
// PEDIDO (30/11): "não dá para criar uma automação no CRM para disparos
// programados?" e "cálculo vale transporte tem como estar vinculado a isso?"
//
// PROBLEMA QUE RESOLVE: até aqui, disparo programado (ex.: mandar os valores do
// vale transporte para quem sobe o pagamento) dependia de um agente externo
// acordar naquele dia. Se ele falhasse, ninguém ficava sabendo. Aqui o próprio
// CRM guarda a mensagem, dispara sozinho e registra o que aconteceu.
//
// DUAS COLEÇÕES:
//   1. scheduled_messages — a fila do que vai sair, com status e tentativas.
//   2. holidays — o calendário oficial (nacional/estadual/municipal). Nasce
//      porque o vale transporte só pode pagar dia útil, e hoje o feriado de
//      cada modelo é digitado à mão no campo `holidays` de cada template.
//      Com uma lista compartilhada, o cálculo do vale e o disparo programado
//      leem a MESMA fonte.
migrate(
  (app) => {
    // ---------- holidays: calendário compartilhado ----------
    let existeFeriados = false
    try {
      app.findCollectionByNameOrId('holidays')
      existeFeriados = true
    } catch (_) {
      existeFeriados = false
    }

    if (!existeFeriados) {
      const feriados = new Collection({
        name: 'holidays',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != ''",
        fields: [
          // Data no formato AAAA-MM-DD (texto para não sofrer com fuso)
          { name: 'date', type: 'text', max: 10, required: true },
          { name: 'name', type: 'text', max: 120 },
          // nacional | estadual | municipal
          { name: 'scope', type: 'text', max: 20 },
          // SP, ou vazio quando vale para todos
          { name: 'state', type: 'text', max: 2 },
          // Capital, Campinas... vazio quando vale para todos
          { name: 'city', type: 'text', max: 80 },
          // verdadeiro quando o dia é trabalhado mesmo sendo data comemorativa
          { name: 'is_working_day', type: 'bool' },
          { name: 'notes', type: 'text', max: 500 },
          { name: 'created', type: 'autodate', onCreate: true },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: ['CREATE UNIQUE INDEX idx_holidays_date_city ON holidays (date, city)'],
      })
      app.save(feriados)

      // Feriados já conhecidos para o começo de 2027 (usados no vale transporte).
      // 08/12/2026 NÃO entra: não é feriado na capital paulista (é em Campinas,
      // Guarulhos etc.). Só entra feriado que a RPA realmente não trabalha.
      const colF = app.findCollectionByNameOrId('holidays')
      const semear = [
        {
          date: '2027-01-01',
          name: 'Confraternização Universal',
          scope: 'nacional',
          city: '',
        },
        {
          date: '2027-01-25',
          name: 'Aniversário de São Paulo (capital)',
          scope: 'municipal',
          city: 'São Paulo',
        },
        { date: '2027-02-08', name: 'Carnaval', scope: 'nacional', city: '' },
        { date: '2027-02-09', name: 'Carnaval', scope: 'nacional', city: '' },
        { date: '2027-04-02', name: 'Sexta-feira Santa', scope: 'nacional', city: '' },
        { date: '2027-04-21', name: 'Tiradentes', scope: 'nacional', city: '' },
        { date: '2027-05-01', name: 'Dia do Trabalho', scope: 'nacional', city: '' },
      ]
      for (let i = 0; i < semear.length; i++) {
        const r = new Record(colF)
        r.set('date', semear[i].date)
        r.set('name', semear[i].name)
        r.set('scope', semear[i].scope)
        r.set('city', semear[i].city)
        r.set('is_working_day', false)
        try {
          app.save(r)
        } catch (_) {
          // já existe, seguir
        }
      }
    }

    // ---------- scheduled_messages: a fila de disparos ----------
    let existeFila = false
    try {
      app.findCollectionByNameOrId('scheduled_messages')
      existeFila = true
    } catch (_) {
      existeFila = false
    }

    if (!existeFila) {
      const fila = new Collection({
        name: 'scheduled_messages',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: '@request.auth.id != ""',
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != ''",
        fields: [
          // Telefone só com dígitos, com DDI (ex.: 553599180088)
          { name: 'phone', type: 'text', max: 20, required: true },
          { name: 'recipient_name', type: 'text', max: 120 },
          // Vínculo opcional ao cadastro, quando existir
          { name: 'customer', type: 'text', max: 40 },
          { name: 'message', type: 'editor', required: true },
          // Quando deve sair (data/hora, gravada em horário de Brasília)
          { name: 'send_at', type: 'date', required: true },
          // pendente | enviando | enviado | erro | cancelado
          { name: 'status', type: 'text', max: 20 },
          // marcador livre para ligar o disparo a uma função (ex.: vale_transporte)
          { name: 'kind', type: 'text', max: 40 },
          { name: 'attempts', type: 'number' },
          { name: 'last_error', type: 'text', max: 1000 },
          { name: 'sent_at', type: 'date' },
          { name: 'zapi_message_id', type: 'text', max: 80 },
          { name: 'notes', type: 'text', max: 1000 },
          { name: 'created', type: 'autodate', onCreate: true },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_sched_status_sendat ON scheduled_messages (status, send_at)',
          'CREATE INDEX idx_sched_kind ON scheduled_messages (kind)',
        ],
      })
      app.save(fila)
    }

    // ---------- em settings: quem recebe o aviso do vale transporte ----------
    // Quando o vale é calculado, o CRM passa a agendar sozinho a mensagem com os
    // valores para quem sobe o pagamento. Sem telefone configurado, ele
    // simplesmente não agenda — não quebra o cálculo.
    try {
      const setCol = app.findCollectionByNameOrId('settings')
      let mudou = false
      if (!setCol.fields.getByName('vale_payer_phone')) {
        setCol.fields.add(new TextField({ name: 'vale_payer_phone', max: 20 }))
        mudou = true
      }
      if (!setCol.fields.getByName('vale_payer_name')) {
        setCol.fields.add(new TextField({ name: 'vale_payer_name', max: 120 }))
        mudou = true
      }
      if (mudou) app.save(setCol)
    } catch (errSet) {
      // settings é coleção de sistema; se não der, seguimos sem o aviso automático
    }
  },
  (app) => {
    try {
      const col1 = app.findCollectionByNameOrId('scheduled_messages')
      if (col1) app.delete(col1)
    } catch (_) {}
    try {
      const col2 = app.findCollectionByNameOrId('holidays')
      if (col2) app.delete(col2)
    } catch (_) {}
  },
)
