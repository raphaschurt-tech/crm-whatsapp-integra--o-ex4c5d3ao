// TEMPORARIO — diagnostico unico. SER APAGADO DEPOIS DE LER O LOG.
//
// Por que existe (26/12/2026): o PED-0011 voltou `rejeitada` na VPS e o motivo
// esta gravado em fiscal_queue.error_message / .response, mas nenhuma rota
// devolve isso sem o token do worker — que so esta na VPS, a qual nao tenho
// acesso. Este hook le os registros rejeitados UMA VEZ no boot do backend e
// imprime no log do servidor, que eu consigo ler pela ferramenta de logs.
//
// NAO altera, NAO apaga, NAO reprocessa nada. So leitura + console.log.
// try/catch em volta de tudo: se falhar, o backend sobe normalmente.
onBootstrap((e) => {
  try {
    let fila = []
    try {
      fila = $app.findRecordsByFilter('fiscal_queue', 'status = "rejeitada"', '-updated', 5, 0)
    } catch (_) {
      fila = []
    }
    console.log('[DIAG-FISCAL] rejeitadas encontradas: ' + fila.length)
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      const erro = String(r.getString('error_message') || '').slice(0, 900)
      const resp = String(r.getString('response') || '').slice(0, 2400)
      console.log(
        '[DIAG-FISCAL] tipo=' +
          r.getString('document_type') +
          ' serie=' +
          r.getString('series') +
          ' numero=' +
          String(r.get('number') || 0) +
          ' os=' +
          r.getString('order_code') +
          ' tentativas=' +
          String(r.get('attempts') || 0),
      )
      console.log('[DIAG-FISCAL-ERRO] ' + erro)
      console.log('[DIAG-FISCAL-RESP] ' + resp)
    }
  } catch (err) {
    console.log('[DIAG-FISCAL] falhou: ' + String(err))
  }
  e.next()
})
