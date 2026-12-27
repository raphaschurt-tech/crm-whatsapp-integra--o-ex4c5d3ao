// AUTOR: Sistemas (27/12/2026)
//
// CAMPO `meta` EM server_commands — para a auto-atualizacao do agente da VPS.
//
// POR QUE (erro medido em 27/12 16:35): a rota arq_worker gravava a versao e o
// sha256 do arquivo em `error_message`, supondo que esse campo existisse nesta
// colecao. Ele NAO existe: `rec.set('error_message', ...)` numa colecao sem o
// campo e ignorado em silencio, sem erro. Resultado real: a rota respondia
// {"ok":true} e o agente via `versao: ""` e `escolhido: null`, entao a
// auto-atualizacao NUNCA disparava — a v1007 ficou 20 minutos sem entrar e eu
// concluí, errado, que o agente v2 nao estava rodando.
//
// LICAO: antes de gravar em campo de colecao, conferir que o campo existe na
// definicao (skip_cloud_get_collection_details). `set` em campo inexistente nao
// falha — ele mente que deu certo.
//
// O campo guarda JSON: {"versao":"0.0.1007-...","sha256":"<hex>"}.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')

    if (!col.fields.getByName('meta')) {
      col.fields.add(
        new TextField({
          name: 'meta',
          required: false,
          max: 500,
          help:
            'JSON livre do registro. Usado pela fila de arquivos do worker: ' +
            '{"versao":"...","sha256":"..."}.',
        }),
      )
    }

    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('server_commands')
    const f = col.fields.getByName('meta')
    if (f) col.fields.removeById(f.id)
    app.save(col)
  },
)
