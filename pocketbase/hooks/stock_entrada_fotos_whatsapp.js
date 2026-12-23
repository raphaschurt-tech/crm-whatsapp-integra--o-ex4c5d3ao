// pocketbase/hooks/stock_entrada_fotos_whatsapp.js
//
// LISTA as fotos que chegaram pelo WhatsApp e ainda não foram usadas numa
// entrada (pedido do Raphael, 22/12/2026):
//   "quando meu whatsapp ou próprio whatsapp de atendimento captura, e pode
//    deixar disponível até conferência no fechamento depois pode descartar"
//
// Quem guarda é o hook stock_foto_whatsapp.js (no instante em que a imagem
// chega). Aqui só lista as `disponivel` dos últimos 30 dias, mais a mais
// recente usada. A tela monta o link com /api/files/stock_photo_inbox/<id>/<photo>.
//
// JSVM: tudo inline.
routerAdd(
  'GET',
  '/backend/v1/stock/entrada/fotos-whatsapp',
  (e) => {
    try {
      const lista = []
      let fotos = []
      try {
        fotos = $app.findRecordsByFilter('stock_photo_inbox', 'status = {:s}', '-created', 60, 0, {
          s: 'disponivel',
        })
      } catch (errList) {
        return e.json(500, { ok: false, error: String(errList) })
      }
      for (let i = 0; i < fotos.length; i++) {
        const f = fotos[i]
        const arquivo = String(f.getString('photo') || '')
        if (!arquivo) continue
        lista.push({
          id: f.id,
          photo: arquivo,
          phone: f.getString('phone'),
          caption: f.getString('caption'),
          received_at: String(f.get('received_at') || f.get('created') || ''),
          status: f.getString('status'),
          url: '/api/files/stock_photo_inbox/' + f.id + '/' + arquivo,
        })
      }
      return e.json(200, { ok: true, fotos: lista, total: lista.length })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)
