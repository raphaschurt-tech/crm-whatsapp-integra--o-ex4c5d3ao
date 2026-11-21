migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0170] customers nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) return

    const atuais = []
    try {
      const idx = col.indexes || []
      for (let i = 0; i < idx.length; i++) atuais.push(String(idx[i]))
    } catch (_) {}

    // Índices únicos parciais: só valem quando o campo tem conteúdo.
    // Bloqueiam CNPJ/CPF repetido direto no banco, como rede de segurança
    // além do hook customer_duplicate_guard.
    const novos = [
      "CREATE UNIQUE INDEX idx_customers_cnpj_unique ON customers (cnpj) WHERE cnpj != ''",
      "CREATE UNIQUE INDEX idx_customers_cpf_unique ON customers (cpf) WHERE cpf != ''",
    ]

    let adicionados = 0
    for (let i = 0; i < novos.length; i++) {
      const sql = novos[i]
      const jaTem = atuais.some(function (a) {
        return a.indexOf(sql.substring(0, sql.indexOf(' ON '))) !== -1
      })
      if (jaTem) {
        console.log('[MIGR-0170] indice ja existia: ' + sql.substring(0, 50))
        continue
      }
      try {
        col.indexes.push(sql)
        adicionados++
      } catch (e) {
        console.log('[MIGR-0170-ERR] ' + String(e).slice(0, 180))
      }
    }

    if (adicionados > 0) {
      try {
        app.save(col)
        console.log('[MIGR-0170] indices unicos adicionados: ' + adicionados)
      } catch (err) {
        // Se a base já tiver CNPJ repetido, o índice falha. É esperado nesse caso:
        // avisa e segue, porque o hook continua bloqueando cadastro novo.
        console.log(
          '[MIGR-0170-AVISO] nao foi possivel criar indice unico (provavel duplicata existente na base): ' +
            String(err).slice(0, 220),
        )
      }
    } else {
      console.log('[MIGR-0170] nenhum indice novo')
    }
  },
  (app) => {
    console.log('[MIGR-0170] rollback: indices mantidos de proposito')
  },
)
