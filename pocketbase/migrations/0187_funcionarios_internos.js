migrate(
  (app) => {
    // FUNCIONARIOS / NUMEROS INTERNOS (pedido do Raphael, 26/11)
    // Ele: "hoje os funcionarios que eu tenho aqui e o Flavio, o Kennedy e o Caetano,
    // pode desligar a IA para eles". A IA respondia funcionario como se fosse cliente.
    //
    // Campo em `customers`: quando true, a IA NUNCA responde este numero.
    // Serve tambem para conversa interna (9% dos blocos eram o dono falando com eles).
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0187] customers nao encontrada:', String(err).slice(0, 120))
      return
    }
    if (!col) return

    let existentes = {}
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        if (campos[i] && campos[i].name) existentes[campos[i].name] = true
      }
    } catch (_) {}

    const novos = [
      ['is_internal', 'bool', 'Numero interno (funcionario). A IA nunca responde.'],
      ['internal_role', 'text', 'Funcao do interno: atendente, mecanico, financeiro...'],
    ]
    let criados = 0
    for (let i = 0; i < novos.length; i++) {
      const nome = novos[i][0]
      const tipo = novos[i][1]
      if (existentes[nome]) continue
      try {
        if (tipo === 'bool') {
          col.fields.add(new BoolField({ name: nome, required: false }))
        } else {
          col.fields.add(new TextField({ name: nome, required: false }))
        }
        criados++
      } catch (eF) {
        console.log('[MIGR-0187-ERR] campo ' + nome + ': ' + String(eF).slice(0, 120))
      }
    }
    if (criados > 0) {
      try {
        app.save(col)
        console.log('[MIGR-0187] campos criados: ' + criados)
      } catch (eS) {
        console.log('[MIGR-0187-ERR] save: ' + String(eS).slice(0, 150))
        return
      }
    } else {
      console.log('[MIGR-0187] campos ja existiam')
    }

    // ------------------------------------------------------------------
    // Marca os tres funcionarios como internos (por telefone, nao por nome —
    // nome pode repetir; telefone e o que identifica a conversa).
    // ------------------------------------------------------------------
    const funcionarios = [
      ['5511947162596', 'atendente'],
      ['5511954602345', 'atendente'],
      ['5511953531471', 'atendente'],
    ]
    let marcados = 0
    let naoAchados = 0
    for (let f = 0; f < funcionarios.length; f++) {
      const tel = funcionarios[f][0]
      const semDdi = tel.length >= 12 && tel.indexOf('55') === 0 ? tel.slice(2) : tel
      let achados = []
      try {
        achados = app.findRecordsByFilter(
          'customers',
          'phones_all ~ {:t1} || phones_all ~ {:t2} || phone ~ {:t1} || phone ~ {:t2}',
          '-created',
          3,
          0,
          { t1: tel, t2: semDdi },
        )
      } catch (eBusca) {
        console.log('[MIGR-0187-BUSCA-ERR] ' + tel + ': ' + String(eBusca).slice(0, 100))
      }
      if (!achados || achados.length === 0) {
        naoAchados++
        console.log('[MIGR-0187] sem cadastro para ' + tel.slice(0, 4) + '****' + tel.slice(-2))
        continue
      }
      for (let a = 0; a < achados.length; a++) {
        try {
          achados[a].set('is_internal', true)
          achados[a].set('internal_role', funcionarios[f][1])
          app.save(achados[a])
          marcados++
        } catch (eSave) {
          console.log('[MIGR-0187-SAVE-ERR]', String(eSave).slice(0, 120))
        }
      }
    }
    console.log('[MIGR-0187] internos marcados: ' + marcados + ' | sem cadastro: ' + naoAchados)
  },
  (app) => {
    console.log('[MIGR-0187] rollback: campos e marcacao mantidos de proposito')
  },
)
