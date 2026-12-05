/// <reference path="../pb_data/types.d.ts" />
// 0213 — Prontidão fiscal: o que falta para emitir cada documento
//
// PEDIDO DO RAPHAEL (05/12): "pode deixar pronto só faltando um NCM, não pode?
// E nota de serviço não pode já deixar pronto também, que aí não necessita do NCM?"
//
// Ele está certo: NCM é exigência da NF-e (produto). A NFS-e não usa NCM — usa
// o código de tributação nacional do serviço (item da LC 116) e o NBS.
//
// Esta migração cria o lugar onde a resposta "o que falta para emitir" fica
// guardada, e os campos fiscais que a DPS/NF-e exigem e ainda não existiam.
migrate(
  (app) => {
    // ---------------------------------------------------------------- orders
    try {
      const orders = app.findCollectionByNameOrId('orders')
      // Lista do que falta, em texto, para a tela mostrar sem recalcular.
      if (!orders.fields.getByName('fiscal_missing')) {
        orders.fields.add(new TextField({ name: 'fiscal_missing', required: false, max: 5000 }))
      }
      if (!orders.fields.getByName('fiscal_check_at')) {
        orders.fields.add(new DateField({ name: 'fiscal_check_at', required: false }))
      }
      // Número e série reservados quando a nota é preparada (não transmitida).
      if (!orders.fields.getByName('fiscal_number')) {
        orders.fields.add(new TextField({ name: 'fiscal_number', required: false, max: 20 }))
      }
      if (!orders.fields.getByName('fiscal_series')) {
        orders.fields.add(new TextField({ name: 'fiscal_series', required: false, max: 5 }))
      }
      app.save(orders)
      console.log('[0213] orders: prontidao fiscal')
    } catch (e) {
      console.log('[0213] orders ERRO: ' + String(e))
    }

    // -------------------------------------------------------------- services
    try {
      const services = app.findCollectionByNameOrId('services')
      // cTribNac: código de tributação nacional do serviço (LC 116). É o "NCM
      // do serviço" — sem ele a DPS é rejeitada pelo Emissor Nacional.
      if (!services.fields.getByName('ctrib_nac')) {
        services.fields.add(new TextField({ name: 'ctrib_nac', required: false, max: 20 }))
      }
      // NBS: Nomenclatura Brasileira de Serviços, passou a ser exigida na DPS.
      if (!services.fields.getByName('nbs_code')) {
        services.fields.add(new TextField({ name: 'nbs_code', required: false, max: 20 }))
      }
      app.save(services)
      console.log('[0213] services: ctrib_nac/nbs_code')
    } catch (e) {
      console.log('[0213] services ERRO: ' + String(e))
    }

    // -------------------------------------------------------------- settings
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('fiscal_nfse_serie')) {
        st.fields.add(new TextField({ name: 'fiscal_nfse_serie', required: false, max: 5 }))
      }
      if (!st.fields.getByName('fiscal_nfe_serie')) {
        st.fields.add(new TextField({ name: 'fiscal_nfe_serie', required: false, max: 5 }))
      }
      if (!st.fields.getByName('fiscal_next_nfse')) {
        st.fields.add(new NumberField({ name: 'fiscal_next_nfse', required: false, min: 1 }))
      }
      if (!st.fields.getByName('fiscal_next_nfe')) {
        st.fields.add(new NumberField({ name: 'fiscal_next_nfe', required: false, min: 1 }))
      }
      // CFOP e CSOSN padrão da venda dentro do estado (Simples Nacional).
      if (!st.fields.getByName('fiscal_cfop_venda')) {
        st.fields.add(new TextField({ name: 'fiscal_cfop_venda', required: false, max: 4 }))
      }
      if (!st.fields.getByName('fiscal_csosn')) {
        st.fields.add(new TextField({ name: 'fiscal_csosn', required: false, max: 3 }))
      }
      app.save(st)
      console.log('[0213] settings: serie/numero/cfop/csosn')
    } catch (e) {
      console.log('[0213] settings ERRO: ' + String(e))
    }
  },
  (app) => {},
)
