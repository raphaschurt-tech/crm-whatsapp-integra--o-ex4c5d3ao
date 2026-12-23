// pocketbase/hooks/stock_foto_whatsapp_limpeza.js
//
// DESCARTA AS FOTOS DE OS DEPOIS DO PRAZO (pedido do Raphael, 22/12/2026):
//   "pode deixar disponível até conferência no fechamento depois pode descartar"
//
// A foto fica em `stock_photo_inbox` até ser usada numa entrada. A vigência é
// 30 dias: depois disso (usada ou não) é apagada, e o arquivo junto com o
// registro. Quem usa na hora já leva uma cópia para stock_entry_sessions.photo,
// então a sessão continua com a foto dela.
//
// Roda uma vez por dia, de madrugada (BRT ~03:20).
cronAdd('stock-foto-whatsapp-limpeza', '20 6 * * *', () => {
  try {
    const limite = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()
    let apagadas = 0
    try {
      const velhas = $app.findRecordsByFilter(
        'stock_photo_inbox',
        'created < {:d}',
        'created',
        200,
        0,
        { d: limite },
      )
      for (let i = 0; i < velhas.length; i++) {
        try {
          $app.delete(velhas[i])
          apagadas++
        } catch (_) {}
      }
    } catch (errList) {
      console.log('[FOTO-WHATSAPP-LIMPEZA-ERR]', String(errList).slice(0, 160))
    }
    if (apagadas > 0) {
      console.log('[FOTO-WHATSAPP-LIMPEZA]', JSON.stringify({ apagadas: apagadas }))
    }
  } catch (err) {
    console.log('[FOTO-WHATSAPP-LIMPEZA-FATAL]', String(err).slice(0, 200))
  }
})
