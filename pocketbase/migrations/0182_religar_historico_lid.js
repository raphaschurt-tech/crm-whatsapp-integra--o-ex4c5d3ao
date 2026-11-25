migrate(
  (app) => {
    // REPARO (25/11): mensagens do dono chegaram com LID no lugar do telefone.
    // Caso Gildo: o Raphael escreveu "Bom dia" (13:49:11Z) e "ficou pronta a caixa"
    // (13:49:18Z) pelo celular. Caiu como {"isLid":true,"phone":"252793235456163"}.
    // O mapa LID->telefone só nasceu às 13:49:39Z, DEPOIS. Resultado: a IA não viu
    // que ele já tinha falado, não sabia de qual peça o cliente falava e cumprimentou
    // de novo como se fosse atendimento novo.
    // Aqui religamos todas as mensagens presas em LID que já têm mapa, para o
    // histórico voltar a ser contínuo. Idempotente: rodar de novo não muda nada.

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
      console.log('[MIGR-0182] erro lendo mapas:', String(eMap).slice(0, 150))
    }
    console.log('[MIGR-0182] mapas LID carregados: ' + mapas)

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
        console.log('[MIGR-0182] erro leitura pagina ' + page + ': ' + String(eLer).slice(0, 120))
        break
      }
      if (!lote || lote.length === 0) break
      for (let i = 0; i < lote.length; i++) {
        const rec = lote[i]
        let fone = ''
        try {
          const p = rec.get('phone')
          if (p && typeof p === 'object' && p.isLid && p.phone) {
            fone = String(p.phone)
          } else if (typeof p === 'string') {
            try {
              const pp = JSON.parse(p)
              if (pp && pp.isLid && pp.phone) fone = String(pp.phone)
            } catch (_) {}
          }
        } catch (_) {}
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
            console.log('[MIGR-0182] erro save: ' + String(eSave).slice(0, 140))
          }
        }
      }
      if (lote.length < passo) break
      page++
    }
    console.log(
      '[MIGR-0182] presas em LID: ' +
        total +
        ' | religadas: ' +
        religadas +
        ' | sem mapa ainda: ' +
        semMapa,
    )
  },
  (app) => {
    console.log('[MIGR-0182] rollback nao reverte religacao de historico')
  },
)
