/// <reference path="../pb_data/types.d.ts" />
// 0219 — consultas (CEP/CNPJ/placa), boleto no cadastro do cliente e dados do veículo
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Dentro do campo de cliente, tem que ter uma opção: liberar boleto ou não."
//   "Consulta de CEP, consulta de CNPJ... consulta de CPF, não sei se tem."
//   "No orçamento e na ordem de serviço, um campo pra colocar o carro, a
//    quilometragem do carro e a placa — e na placa, já puxar o carro."
//
// O que já existia e eu NÃO vou duplicar: `customers.allows_boleto` já existe
// (criado na 0211) — o que faltava era o campo na TELA de cadastro. Aqui só
// entram os campos que não existem: token do provedor de placa e os dados do
// veículo no orçamento e na OS.
migrate(
  (app) => {
    // ------------------------------------------- 1. token do provedor de placa
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('vehicle_api_token')) {
        st.fields.add(new TextField({ name: 'vehicle_api_token', required: false, max: 300 }))
      }
      if (!st.fields.getByName('vehicle_api_provider')) {
        st.fields.add(
          new SelectField({
            name: 'vehicle_api_provider',
            required: false,
            maxSelect: 1,
            values: ['falcon', 'apibrasil'],
          }),
        )
      }
      app.save(st)
      console.log('[0219] settings: veiculo API')
    } catch (e) {
      console.log('[0219] settings ERRO: ' + String(e))
    }

    // ---------------------------------------------- 2. veículo no ORÇAMENTO
    try {
      const q = app.findCollectionByNameOrId('quotes')
      if (!q.fields.getByName('vehicle')) {
        q.fields.add(new TextField({ name: 'vehicle', required: false, max: 200 }))
      }
      if (!q.fields.getByName('vehicle_plate')) {
        q.fields.add(new TextField({ name: 'vehicle_plate', required: false, max: 10 }))
      }
      if (!q.fields.getByName('vehicle_km')) {
        q.fields.add(new NumberField({ name: 'vehicle_km', required: false, min: 0 }))
      }
      app.save(q)
      console.log('[0219] quotes: vehicle / vehicle_plate / vehicle_km')
    } catch (e) {
      console.log('[0219] quotes ERRO: ' + String(e))
    }

    // -------------------------------------------------- 3. KM na ORDEM DE SERVIÇO
    // `orders.vehicle` já existe desde o PASSO 1; falta a quilometragem e a
    // placa separada (para não depender de texto livre).
    try {
      const o = app.findCollectionByNameOrId('orders')
      if (!o.fields.getByName('vehicle_km')) {
        o.fields.add(new NumberField({ name: 'vehicle_km', required: false, min: 0 }))
      }
      if (!o.fields.getByName('vehicle_plate')) {
        o.fields.add(new TextField({ name: 'vehicle_plate', required: false, max: 10 }))
      }
      app.save(o)
      console.log('[0219] orders: vehicle_km / vehicle_plate')
    } catch (e) {
      console.log('[0219] orders ERRO: ' + String(e))
    }

    // ------------------------------------- 4. o veículo do orçamento vai p/ a OS
    // Sem código no hook de conversão isso se perderia. Garante que os campos
    // existam na OS também quando o orçamento for aprovado.
    try {
      const o = app.findCollectionByNameOrId('orders')
      if (!o.fields.getByName('vehicle_from_quote')) {
        o.fields.add(new BoolField({ name: 'vehicle_from_quote', required: false }))
      }
      app.save(o)
    } catch (e) {
      console.log('[0219] orders vehicle_from_quote ERRO: ' + String(e))
    }
  },
  (app) => {},
)
