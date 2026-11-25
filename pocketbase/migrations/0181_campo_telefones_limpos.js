migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0181] customers nao encontrada:', String(err).slice(0, 150))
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

    // phones_all = TODOS os numeros do cadastro, so digitos, separados por ';'
    // Motivo: 3.950 cadastros tem telefone gravado como "(11) 91245-2830". A busca
    // da IA compara digitos ("11912452830") e nao achava esses cadastros — o cliente
    // escrevia e o sistema o tratava como desconhecido.
    if (!existentes['phones_all']) {
      try {
        col.fields.add(new TextField({ name: 'phones_all', required: false }))
        app.save(col)
        console.log('[MIGR-0181] campo phones_all criado')
      } catch (e) {
        console.log('[MIGR-0181-ERR]', String(e).slice(0, 150))
      }
    } else {
      console.log('[MIGR-0181] phones_all ja existia')
    }

    // ---------- Preenche a base existente ----------
    const soDigitos = (v) => String(v || '').replace(/\D/g, '')
    const numeroUtil = (dg) => {
      if (!dg) return ''
      if (dg.length < 10 || dg.length > 13) return ''
      return dg
    }
    let atualizados = 0
    let semNumero = 0
    let page = 1
    const passo = 300
    while (page <= 60) {
      let lote = []
      try {
        lote = app.findRecordsByFilter(
          'customers',
          'id != ""',
          'created',
          passo,
          (page - 1) * passo,
        )
      } catch (e) {
        console.log('[MIGR-0181-ERR] leitura pagina ' + page + ': ' + String(e).slice(0, 120))
        break
      }
      if (!lote || lote.length === 0) break
      for (let i = 0; i < lote.length; i++) {
        const rec = lote[i]
        const lista = []
        const vistos = {}
        const acrescenta = (bruto) => {
          const partes = String(bruto || '').split(/[;,/|]/)
          for (let p = 0; p < partes.length; p++) {
            const dg = numeroUtil(soDigitos(partes[p]))
            if (dg && !vistos[dg]) {
              vistos[dg] = 1
              lista.push(dg)
            }
            // grava tambem a versao sem DDI, para casar com quem escreve sem 55
            if (dg && dg.indexOf('55') === 0 && dg.length >= 12) {
              const sem = dg.slice(2)
              if (sem && !vistos[sem]) {
                vistos[sem] = 1
                lista.push(sem)
              }
            }
          }
        }
        acrescenta(rec.get('phone'))
        acrescenta(rec.get('whatsapp_phone'))
        acrescenta(rec.get('phones_extra'))
        const novo = lista.join(';')
        if (!novo) {
          semNumero++
          continue
        }
        try {
          if (String(rec.get('phones_all') || '') !== novo) {
            rec.set('phones_all', novo)
            app.save(rec)
            atualizados++
          }
        } catch (e) {
          console.log('[MIGR-0181-ERR] save ' + rec.id + ': ' + String(e).slice(0, 100))
        }
      }
      if (lote.length < passo) break
      page++
    }
    console.log(
      '[MIGR-0181] phones_all preenchido: ' +
        atualizados +
        ' atualizados, ' +
        semNumero +
        ' sem numero',
    )
  },
  (app) => {
    console.log('[MIGR-0181] rollback: campo mantido de proposito')
  },
)
