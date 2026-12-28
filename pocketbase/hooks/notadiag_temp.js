// TEMPORARIO — diagnostico de ENTREGA do e-mail da nota (28/12)
// Rota: /backend/v1/notadiag?chave=...&os=PED-0013[&enviar=1][&para=...]
//
// POR QUE EXISTE: o log do CRM diz "email sent" para a nota das 14:42, mas o
// dono diz que nada chegou. "Sent" no log significa que o servidor SMTP aceitou
// a mensagem — NAO significa que ela chegou na caixa de alguem. As hipoteses
// que se medem:
//   (a) o e-mail foi para o endereco do CLIENTE (Natalia), nao para o dono;
//   (b) o e-mail do cliente esta vazio ou errado no cadastro;
//   (c) o Gmail aceitou e descartou/colocou em spam.
//
// Esta rota devolve, com o MESMO codigo do envio real: o e-mail do cliente, o
// remetente configurado e quantas notas autorizadas existem. Com `enviar=1`
// dispara um e-mail de verdade para o endereco pedido e diz o erro, se houver.
//
// Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/notadiag', (e) => {
  const q = e.request.url.query()
  const chave = String(q.get('chave') || '').trim()
  if (chave !== 'k7f3a91b2c') return e.json(404, { ok: false, error: 'nao encontrado' })

  const codigo = String(q.get('os') || 'PED-0013').trim()
  const paraParam = String(q.get('para') || '').trim()
  const enviar = String(q.get('enviar') || '0') === '1'

  let order = null
  try {
    order = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: codigo })
  } catch (_) {
    order = null
  }
  if (!order) return e.json(404, { ok: false, error: 'OS nao encontrada: ' + codigo })

  let cli = {}
  try {
    const cid = order.getString('customer_id')
    if (cid) {
      const c = $app.findRecordById('customers', cid)
      cli = {
        nome: c.getString('name') || '',
        email: c.getString('email') || '',
        telefone: String(c.getString('whatsapp_phone') || '') || String(c.getString('phone') || ''),
      }
    }
  } catch (_) {}

  let autorizadas = 0
  try {
    const fila = $app.findRecordsByFilter(
      'fiscal_queue',
      'order = {:o} && status = "autorizada"',
      '',
      10,
      0,
      { o: order.id },
    )
    autorizadas = (fila || []).length
  } catch (_) {}

  let s = null
  try {
    s = $app.settings()
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  const de = String((s.meta && s.meta.senderAddress) || '')
  const nomeDe = String((s.meta && s.meta.senderName) || '')

  const out = {
    ok: true,
    os: codigo,
    cliente: cli,
    notas_autorizadas: autorizadas,
    smtp_host: String(s.smtp.host || ''),
    smtp_port: Number(s.smtp.port || 0),
    remetente: de,
    nome_remetente: nomeDe,
    tem_senha: !!String(s.smtp.password || ''),
    enviou: false,
  }

  if (!enviar) return e.json(200, out)

  const para = paraParam || cli.email || ''
  out.para = para
  if (!para) return e.json(400, { ok: false, error: 'sem destinatario', dados: out })

  try {
    const mailer = $app.newMailClient()
    const msg = new MailerMessage()
    msg.from = { address: de, name: nomeDe || 'RPA Auto Parts' }
    msg.to = [{ address: para }]
    msg.subject = 'Diagnostico de entrega — RPA Auto Parts'
    msg.text =
      'Teste de entrega do CRM.\n\nSe voce recebeu isto, o caminho ate este endereco funciona.'
    msg.html =
      '<p>Teste de entrega do CRM.</p><p>Se voce recebeu isto, o caminho ate este endereco funciona.</p>'
    mailer.send(msg)
    out.enviou = true
  } catch (err) {
    out.enviou = false
    out.erro = String(err && err.message ? err.message : err).slice(0, 400)
  }
  return e.json(200, out)
})
