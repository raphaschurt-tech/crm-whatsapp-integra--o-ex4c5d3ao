// AUTOR: Sistemas (27/12/2026)
//
// CAMPO `versao_seq` EM server_commands — ordena a fila de arquivos do worker.
//
// POR QUE (erro medido em 27/12 ~16:45, com dano real): a rota arq_worker
// escolhia o arquivo "mais recente" de duas formas, e as duas falharam:
//   1) comparando `getString('created')`/`getString('updated')` — esses campos
//      autodate NAO vem por getString no JSVM, vinham sempre vazios, entao a
//      escolha dava null e a auto-atualizacao nunca disparava;
//   2) trocando para "pega o primeiro do findRecordsByFilter com sort vazio" —
//      a ordem sem sort nao e a mais recente, e o agente baixou e instalou a
//      **v1001** (a mais antiga), regredindo o worker de 1006 para 1001.
//
// Solucao: um numero explicito, inteiro, que eu incremento a cada publicacao.
// Ordenar por ele e deterministico e nao depende de campo de sistema.
//
// REGRA: quem publica (rota arq_worker, op=publicar/te8f pubarq) grava
// versao_seq = maior valor existente + 1.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')

    if (!col.fields.getByName('versao_seq')) {
      col.fields.add(
        new NumberField({
          name: 'versao_seq',
          required: false,
          min: 0,
          onlyInt: true,
          help:
            'Ordem de publicacao do arquivo do worker. Maior = mais recente. ' +
            'Usado por arq_worker?op=atual para escolher o que instalar.',
        }),
      )
    }

    app.save(col)

    // Backfill: numera os arquivos ja publicados pela ordem em que eu os criei.
    // A lista abaixo e a ordem real de publicacao de 27/12 (medida pelos ids).
    const ordem = [
      'fiscalModule-v1001.js',
      'fiscalModule-v1002.js',
      'fiscalModule-v1003.js',
      'fiscalModule-v1004.js',
      'fiscalModule-v1005.js',
      'fiscalModule-v1006.js',
      'agente-crm-v2.js',
      'fiscalModule-v1007.js',
    ]
    for (let i = 0; i < ordem.length; i++) {
      try {
        const achados = app.findRecordsByFilter(
          'server_commands',
          "solicitante = 'sistemas-file' && parametro = '" + ordem[i] + "'",
          '',
          1,
          0,
        )
        if (achados && achados.length > 0) {
          achados[0].set('versao_seq', i + 1)
          app.save(achados[0])
        }
      } catch (_) {
        // sem registro para esse nome: ignora
      }
    }
  },
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const f = col.fields.getByName('versao_seq')
    if (f) col.fields.removeById(f.id)
    app.save(col)
  },
)
