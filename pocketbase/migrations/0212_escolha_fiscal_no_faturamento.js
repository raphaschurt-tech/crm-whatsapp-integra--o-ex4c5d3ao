/// <reference path="../pb_data/types.d.ts" />
// 0212 — Escolha fiscal no faturamento: Romaneio / NFS-e / NF-e
//
// Desenho fechado com o Raphael em 03/12 e confirmado em 05/12:
//   "Três escolhas no botão Faturar da OS: NFS-e (serviço) | NF-e (produto) |
//    Romaneio (nada)."
//
// REGRA IMPORTANTE (desenho de 03/12): o romaneio NÃO é um quarto tipo de nota —
// é o faturamento com "sem documento fiscal". Estoque e financeiro acontecem
// IGUAL nas três opções; só muda o documento.
//
// Produto e serviço são duas notas porque são dois tributos que não cabem no
// mesmo documento. Por isso a OS pode ter `fiscal_document` diferente da nota:
// uma OS com peça + mão de obra gera NFS-e (serviço) e NF-e (peça).
//
// A nota em si NÃO é emitida por esta migração. Ela só cria o lugar onde a
// escolha mora e os campos fiscais que faltam (NCM no produto, inscrição
// municipal da empresa) — sem eles, emitir seria rejeitado pela SEFAZ/prefeitura.
migrate(
  (app) => {
    // ---------------------------------------------------------------- orders
    try {
      const orders = app.findCollectionByNameOrId('orders')
      if (!orders.fields.getByName('fiscal_document')) {
        orders.fields.add(
          new SelectField({
            name: 'fiscal_document',
            required: false,
            maxSelect: 1,
            values: ['romaneio', 'nfse', 'nfe'],
          }),
        )
      }
      // Guarda o que a escolha gerou: número/id do documento quando existir.
      if (!orders.fields.getByName('fiscal_status')) {
        orders.fields.add(
          new SelectField({
            name: 'fiscal_status',
            required: false,
            maxSelect: 1,
            values: ['nao_emitido', 'pendente_dados', 'processando', 'autorizado', 'rejeitado'],
          }),
        )
      }
      if (!orders.fields.getByName('fiscal_key')) {
        orders.fields.add(new TextField({ name: 'fiscal_key', required: false, max: 60 }))
      }
      if (!orders.fields.getByName('fiscal_note')) {
        orders.fields.add(new TextField({ name: 'fiscal_note', required: false, max: 500 }))
      }
      app.save(orders)
      console.log('[0212] orders: fiscal_document/fiscal_status/fiscal_key/fiscal_note')
    } catch (e) {
      console.log('[0212] orders ERRO: ' + String(e))
    }

    // -------------------------------------------------------------- products
    try {
      const products = app.findCollectionByNameOrId('products')
      // NCM é o que a SEFAZ exige em cada item da NF-e. HOJE ESTÁ VAZIO EM
      // TODA A BASE (6.145 produtos) — é o principal bloqueio da emissão.
      if (!products.fields.getByName('ncm')) {
        products.fields.add(new TextField({ name: 'ncm', required: false, max: 10 }))
      }
      if (!products.fields.getByName('cest')) {
        products.fields.add(new TextField({ name: 'cest', required: false, max: 9 }))
      }
      if (!products.fields.getByName('cfop_venda')) {
        products.fields.add(new TextField({ name: 'cfop_venda', required: false, max: 4 }))
      }
      app.save(products)
      console.log('[0212] products: ncm/cest/cfop_venda')
    } catch (e) {
      console.log('[0212] products ERRO: ' + String(e))
    }

    // -------------------------------------------------------------- services
    try {
      const services = app.findCollectionByNameOrId('services')
      // Código do serviço na lista municipal é obrigatório na NFS-e.
      if (!services.fields.getByName('municipal_service_code')) {
        services.fields.add(
          new TextField({ name: 'municipal_service_code', required: false, max: 20 }),
        )
      }
      if (!services.fields.getByName('iss_percent')) {
        services.fields.add(new NumberField({ name: 'iss_percent', required: false, min: 0 }))
      }
      app.save(services)
      console.log('[0212] services: municipal_service_code/iss_percent')
    } catch (e) {
      console.log('[0212] services ERRO: ' + String(e))
    }

    // -------------------------------------------------------------- settings
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('inscricao_municipal')) {
        st.fields.add(new TextField({ name: 'inscricao_municipal', required: false, max: 30 }))
      }
      if (!st.fields.getByName('cnae_principal')) {
        st.fields.add(new TextField({ name: 'cnae_principal', required: false, max: 15 }))
      }
      if (!st.fields.getByName('municipio_codigo')) {
        st.fields.add(new TextField({ name: 'municipio_codigo', required: false, max: 10 }))
      }
      if (!st.fields.getByName('regime_tributario')) {
        st.fields.add(
          new SelectField({
            name: 'regime_tributario',
            required: false,
            maxSelect: 1,
            values: ['simples', 'simples_excesso', 'lucro_presumido', 'lucro_real'],
          }),
        )
      }
      app.save(st)
      console.log('[0212] settings: inscricao_municipal/cnae_principal/municipio_codigo/regime')
    } catch (e) {
      console.log('[0212] settings ERRO: ' + String(e))
    }
  },
  (app) => {},
)
