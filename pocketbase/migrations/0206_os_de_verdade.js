/// <reference path="../pb_data/types.d.ts" />
// 0206 — A OS de verdade (Passo 1 do plano fechado com o Raphael)
//
// PEDIDO (áudio 04/12 19:49, e as decisões de 03/12 21:24):
//   "em vendas, uma aba orçamento que já existe. Depois aprovado, abriria uma
//    ordem de serviço. E essa OS a gente pode ter que ter um campo e fazer o
//    descritivo dos produtos que vão ser substituídos. A gente usava uma via do
//    cliente, uma via administração, uma via produção, só que a gente nunca
//    entregava. Então eu queria deixar só a via produção. E cortesia não
//    precisava escrever cortesia, a gente deixasse uma observação... seria
//    produto, serviço e observação, e o campo já determinado nesse orçamento se
//    é nota ou sem nota. ... forma de pagamento, selecionaria no orçamento,
//    muitas vezes o cliente muda na hora de retirar. ... quando for buscar o
//    produto que tiver reservado, tem que aparecer que tem estoque, porém tá
//    reservado para OS tal."
//
// O QUE TRAVAVA (medido no esquema antes de escrever isto):
//   orders.quote_id        required=true  -> não abre OS sem orçamento (balcão)
//   order_items.product_id required=true  -> não aceita linha de SERVIÇO
//   orders      -> sem observação, sem nota/sem-nota, sem forma de pagamento
//   order_items -> sem tipo produto/serviço, sem descritivo, sem cortesia
//   Os dois estão com 0 registros, então mudar a estrutura não estraga nada.
//
// O QUE ESTA MIGRAÇÃO FAZ: prepara as gavetas. O hook e a tela vêm depois.
migrate(
  (app) => {
    // ---------------------------------------------------------------- orders
    let orders = null
    try {
      orders = app.findCollectionByNameOrId('orders')
    } catch (_) {
      return
    }

    // cliente como LIGAÇÃO (o client_name continua como retrato do momento,
    // porque o nome do documento pode mudar depois e a OS impressa não pode
    // mudar junto)
    if (!orders.fields.getByName('customer_id')) {
      orders.fields.add(
        new RelationField({
          name: 'customer_id',
          required: false,
          collectionId: app.findCollectionByNameOrId('customers').id,
          cascadeDelete: false,
          maxSelect: 1,
        }),
      )
    }

    // observação livre — o que ele escreve à mão na folha
    if (!orders.fields.getByName('notes')) {
      orders.fields.add(new TextField({ name: 'notes', required: false, max: 5000 }))
    }

    // nota / sem nota, decidido NO ORÇAMENTO e herdado pela OS
    if (!orders.fields.getByName('invoice_mode')) {
      orders.fields.add(
        new SelectField({
          name: 'invoice_mode',
          required: false,
          maxSelect: 1,
          values: ['nota', 'sem_nota'],
        }),
      )
    }

    // forma de pagamento — vem do orçamento e PODE MUDAR no faturar
    const formas = [
      'pix',
      'dinheiro',
      'debito',
      'credito',
      'credito_parcelado',
      'boleto',
      'transferencia',
      'outros',
    ]
    if (!orders.fields.getByName('payment_method')) {
      orders.fields.add(
        new SelectField({
          name: 'payment_method',
          required: false,
          maxSelect: 1,
          values: formas,
        }),
      )
    }
    if (!orders.fields.getByName('installments')) {
      orders.fields.add(
        new NumberField({ name: 'installments', required: false, min: 1, onlyInt: true }),
      )
    }

    // veículo — toda OS de oficina precisa saber de que carro é
    if (!orders.fields.getByName('vehicle')) {
      orders.fields.add(new TextField({ name: 'vehicle', required: false, max: 200 }))
    }

    // código do link público de impressão (a folha que vai para a produção)
    if (!orders.fields.getByName('print_token')) {
      orders.fields.add(new TextField({ name: 'print_token', required: false, max: 40 }))
    }

    // status da OS: aberto -> em_andamento -> pronto -> faturado -> entregue
    const statusField = orders.fields.getByName('commercial_status')
    if (statusField) {
      statusField.values = ['aberto', 'em_andamento', 'pronto', 'faturado', 'entregue', 'cancelado']
      statusField.maxSelect = 1
    }

    // OS de balcão: quote_id deixa de ser obrigatório
    const quoteIdField = orders.fields.getByName('quote_id')
    if (quoteIdField) quoteIdField.required = false

    app.save(orders)

    // ----------------------------------------------------------- order_items
    let items = null
    try {
      items = app.findCollectionByNameOrId('order_items')
    } catch (_) {
      return
    }

    // linha de serviço não tem produto
    const prodField = items.fields.getByName('product_id')
    if (prodField) prodField.required = false

    if (!items.fields.getByName('item_type')) {
      items.fields.add(
        new SelectField({
          name: 'item_type',
          required: false,
          maxSelect: 1,
          values: ['produto', 'servico'],
        }),
      )
    }
    if (!items.fields.getByName('service')) {
      items.fields.add(
        new RelationField({
          name: 'service',
          required: false,
          collectionId: app.findCollectionByNameOrId('services').id,
          cascadeDelete: false,
          maxSelect: 1,
        }),
      )
    }
    // descritivo livre do serviço / do que vai ser feito
    if (!items.fields.getByName('service_description')) {
      items.fields.add(new TextField({ name: 'service_description', required: false, max: 2000 }))
    }
    // ⭐ "o descritivo do que é dos produtos que vão ser substituídos"
    if (!items.fields.getByName('replaced_part')) {
      items.fields.add(new TextField({ name: 'replaced_part', required: false, max: 500 }))
    }
    // cortesia = linha de R$ 0, que fica SÓ na OS e não vai para a nota
    if (!items.fields.getByName('is_courtesy')) {
      items.fields.add(new BoolField({ name: 'is_courtesy', required: false }))
    }

    app.save(items)

    // ---------------------------------------------------------------- quotes
    // o orçamento passa a carregar nota/sem-nota e forma de pagamento
    let quotes = null
    try {
      quotes = app.findCollectionByNameOrId('quotes')
    } catch (_) {
      quotes = null
    }
    if (quotes) {
      if (!quotes.fields.getByName('invoice_mode')) {
        quotes.fields.add(
          new SelectField({
            name: 'invoice_mode',
            required: false,
            maxSelect: 1,
            values: ['nota', 'sem_nota'],
          }),
        )
      }
      if (!quotes.fields.getByName('payment_method')) {
        quotes.fields.add(
          new SelectField({
            name: 'payment_method',
            required: false,
            maxSelect: 1,
            values: formas,
          }),
        )
      }
      if (!quotes.fields.getByName('installments')) {
        quotes.fields.add(
          new NumberField({ name: 'installments', required: false, min: 1, onlyInt: true }),
        )
      }
      app.save(quotes)
    }

    // índices úteis para a tela de OS (token de impressão e cliente)
    try {
      const ord = app.findCollectionByNameOrId('orders')
      const atuais = ord.indexes || []
      if (atuais.indexOf('CREATE INDEX idx_orders_print_token ON orders (print_token)') === -1) {
        atuais.push('CREATE INDEX idx_orders_print_token ON orders (print_token)')
      }
      if (atuais.indexOf('CREATE INDEX idx_orders_customer ON orders (customer_id)') === -1) {
        atuais.push('CREATE INDEX idx_orders_customer ON orders (customer_id)')
      }
      ord.indexes = atuais
      app.save(ord)
    } catch (eIdx) {
      console.log('[0206-INDEX-ERR]', String(eIdx).slice(0, 120))
    }

    console.log('[0206] OS de verdade: campos criados')
  },
  (app) => {
    // não desfaz: os campos são dado, e a OS vai passar a usá-los
  },
)
