migrate(
  (app) => {
    // REPARO 2 (25/11) — corrige a 0182, que religou ZERO mensagens.
    // Causa: no JSVM do PocketBase, `rec.get('phone')` num campo JSON devolve JSONRaw,
    // que NAO passa em `typeof p === 'object'`. A 0182 testava isso e nunca entrava.
    // Aqui lemos com getString + JSON.parse (padrao do projeto) e religamos todas as
    // mensagens que ficaram presas em LID quando o mapa LID->telefone ja existe.

    const mapa = {}
    let mapas = 0
    try {
      const lidRecs = app.findRecordsByFilter('whatsapp_lid_maps', '', '-created', 5000, 0)
      for (let i = 0; i < lidRecs.length; i++) {
        const lid = String(lidRecs[i].getString('lid') || '')
        const tel = String(lidRecs[i].getString('phone') || '')
        if (lid && tel) {
          mapa[lid] = tel
          mapas++
        }
      }
    } catch (eMap) {
      console.log('[MIGR-0183] erro lendo mapas:', String(eMap).slice(0, 150))
    }
    console.log('[MIGR-0183] mapas LID carregados: ' + mapas)

    // Onde achar o LID: campo `phone` ou `chat` (ambos JSON com {isLid, phone}).
    const lidDoRegistro = (rec) => {
      const campos = ['phone', 'chat']
      for (let c = 0; c < campos.length; c++) {
        let bruto = ''
        try {
          bruto = rec.getString(campos[c]) || ''
        } catch (_) {
          bruto = ''
        }
        if (!bruto) continue
        try {
          const obj = JSON.parse(bruto)
          if (obj && obj.isLid && obj.phone) return String(obj.phone)
        } catch (_) {}
      }
      return ''
    }

    let religadas = 0
    let semMapa = 0
    let total = 0
    let page = 1
    const passo = 500
    while (page <= 40) {
      let lote = []
      try {
        lote = app.findRecordsByFilter(
          'webhook_received',
          'id != ""',
          'created',
          passo,
          (page - 1) * passo,
        )
      } catch (eLer) {
        console.log('[MIGR-0183] erro leitura pagina ' + page + ': ' + String(eLer).slice(0, 120))
        break
      }
      if (!lote || lote.length === 0) break
      for (let i = 0; i < lote.length; i++) {
        const rec = lote[i]
        const fone = lidDoRegistro(rec)
        if (!fone) continue
        total++
        const tel = mapa[fone]
        if (!tel) {
          semMapa++
          continue
        }
        try {
          rec.set('phone', { phone: tel })
          rec.set('chat', { phone: tel })
          app.save(rec)
          religadas++
        } catch (eSave) {
          if (religadas < 3) {
            console.log('[MIGR-0183] erro save: ' + String(eSave).slice(0, 150))
          }
        }
      }
      if (lote.length < passo) break
      page++
    }
    console.log(
      '[MIGR-0183] presas em LID: ' +
        total +
        ' | religadas: ' +
        religadas +
        ' | sem mapa ainda: ' +
        semMapa,
    )
  },
  (app) => {
    console.log('[MIGR-0183] rollback nao reverte religacao de historico')
  },
)
