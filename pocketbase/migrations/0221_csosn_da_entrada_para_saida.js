/// <reference path="../pb_data/types.d.ts" />
// 0221 — Codigo tributario vindo da nota de ENTRADA (CSOSN/CST)
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "os produtos que vierem, a gente tem que fazer entrada da nota para lancar
//    o estoque e lancar contas a pagar e tudo mais. E ja olhar o CSOSN 102 ou
//    500. Porque ai, na hora da entrada, a gente ja seleciona a forma tambem de
//    saida, automaticamente... eu nao sei como e isso, mas a gente ja visualiza
//    isso na chegada, ja para emitir a nota na saida da forma correta."
//
//   "Se uma nota real do produto contradizer, ja faz alteracao, porque o que
//    manda nao e criar um alerta pra mim resolver, pra mim definir. Nao, e: por
//    exemplo, o produto la em estoque, a gente vai fazer, chegou e ta de uma
//    forma, e ele chegou de outra forma, acerta, acerta a saida dela, pra nao
//    pagar duas vezes."
//
//   "Cada fornecedor vai emitir uma nota de uma maneira diferente. Entao, cada
//    produto nosso e um fornecedor especifico... cada fornecedor tem que ser
//    tratado de uma maneira diferente, individual, desse procedimento."
//
// Por isso o codigo mora nos DOIS lugares:
//   - no produto, como padrao daquele SKU (tax_code / has_st / tax_source);
//   - no vinculo fornecedor+codigo (nfe_product_mappings), porque o mesmo SKU
//     comprado de outro fornecedor pode vir com tributacao diferente.
// A ultima nota real SEMPRE sobrescreve (regra dele: acerta, nao pergunta).
migrate(
  (app) => {
    // ---------------------------------------- 1. produto: codigo tributario
    try {
      const prod = app.findCollectionByNameOrId('products')

      if (!prod.fields.getByName('tax_code')) {
        // CSOSN de saida: 102 (venda normal), 500 (ICMS ja recolhido por ST),
        // 400 (nao tributada), 103 (isencao na faixa), 900 (outros).
        prod.fields.add(
          new SelectField({
            name: 'tax_code',
            required: false,
            maxSelect: 1,
            values: ['102', '103', '400', '500', '900'],
          }),
        )
      }
      if (!prod.fields.getByName('has_st')) {
        prod.fields.add(new BoolField({ name: 'has_st', required: false }))
      }
      if (!prod.fields.getByName('tax_source')) {
        // De onde veio a classificacao: nfe:<chave da nota> | manual | padrao
        prod.fields.add(new TextField({ name: 'tax_source', required: false, max: 120 }))
      }
      app.save(prod)
      console.log('[0221] products: tax_code + has_st + tax_source')
    } catch (e) {
      console.log('[0221] products ERRO: ' + String(e))
    }

    // ---------------------- 2. vinculo fornecedor+codigo guarda a tributacao
    try {
      const map = app.findCollectionByNameOrId('nfe_product_mappings')
      if (!map.fields.getByName('tax_code')) {
        map.fields.add(new TextField({ name: 'tax_code', required: false, max: 10 }))
      }
      if (!map.fields.getByName('has_st')) {
        map.fields.add(new BoolField({ name: 'has_st', required: false }))
      }
      if (!map.fields.getByName('tax_origin')) {
        // csosn | cst | ausente
        map.fields.add(new TextField({ name: 'tax_origin', required: false, max: 20 }))
      }
      if (!map.fields.getByName('tax_updated_at')) {
        map.fields.add(new TextField({ name: 'tax_updated_at', required: false, max: 40 }))
      }
      app.save(map)
      console.log('[0221] nfe_product_mappings: tax_code + has_st + tax_origin')
    } catch (e) {
      console.log('[0221] nfe_product_mappings ERRO: ' + String(e))
    }

    // --------------------- 3. nota de entrada: o que foi lido, item a item
    try {
      const nfe = app.findCollectionByNameOrId('nfe_processed')
      if (!nfe.fields.getByName('tax_summary')) {
        // JSON: { itens_com_st, itens_sem_st, itens_sem_codigo, detalhe:[...] }
        nfe.fields.add(new TextField({ name: 'tax_summary', required: false, max: 20000 }))
      }
      app.save(nfe)
      console.log('[0221] nfe_processed: tax_summary')
    } catch (e) {
      console.log('[0221] nfe_processed ERRO: ' + String(e))
    }

    // ------------------------- 4. dados da empresa que a NF-e de saida exige
    try {
      const st = app.findCollectionByNameOrId('settings')
      const novos = [
        // Nome, fantasia e endereco do emitente vao na propria nota.
        new TextField({ name: 'company_name', required: false, max: 120 }),
        new TextField({ name: 'company_trade_name', required: false, max: 120 }),
        new TextField({ name: 'company_ie', required: false, max: 20 }),
        new TextField({ name: 'company_street', required: false, max: 200 }),
        new TextField({ name: 'company_number', required: false, max: 20 }),
        new TextField({ name: 'company_complement', required: false, max: 100 }),
        new TextField({ name: 'company_neighborhood', required: false, max: 100 }),
        new TextField({ name: 'company_city', required: false, max: 100 }),
        new TextField({ name: 'company_state', required: false, max: 2 }),
        new TextField({ name: 'company_zip', required: false, max: 10 }),
        new TextField({ name: 'company_phone', required: false, max: 20 }),
        // CRT: 1 = Simples, 2 = Simples com excesso de sublimite, 3 = Normal.
        new TextField({ name: 'company_crt', required: false, max: 1 }),
        // CFOP de venda dentro e fora do estado (padrao do Simples na revenda).
        new TextField({ name: 'fiscal_cfop_interno', required: false, max: 4 }),
        new TextField({ name: 'fiscal_cfop_interestadual', required: false, max: 4 }),
      ]
      for (let i = 0; i < novos.length; i++) {
        if (!st.fields.getByName(novos[i].name)) st.fields.add(novos[i])
      }
      app.save(st)
      console.log('[0221] settings: dados do emitente da NF-e')
    } catch (e) {
      console.log('[0221] settings ERRO: ' + String(e))
    }
  },
  (app) => {
    try {
      const prod = app.findCollectionByNameOrId('products')
      prod.fields.removeByName('tax_code')
      prod.fields.removeByName('has_st')
      prod.fields.removeByName('tax_source')
      app.save(prod)
    } catch (e) {}
  },
)
