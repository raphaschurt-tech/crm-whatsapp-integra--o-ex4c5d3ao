/// <reference path="../pb_data/types.d.ts" />
// 0250 — CADASTRO FISCAL DA EMPRESA (preenchido) + CSOSN POR MARCA
//
// Pedido do Raphael em 22/12/2026 (voz, 21h): "voce tem os dados, se perdeu
// pega em uma nota qualquer de fornecedor... nao me pergunta de novo".
//
// DADOS (da propria NF-e emitida pela RPA, n. 4076 de 27/11/2026, <enderEmit>):
//   xNome  RPA INDUSTRIA COMERCIO E CONSERTO DE PECAS PARA AUTOS LTDA
//   xFant  RPA
//   xLgr   RUA AGOSTINHO DE QUEIROZ, 94 — VILA IPOJUCA — SAO PAULO / SP
//   CEP    05057070   fone 1138329155   IE 114340263119   CRT 1 (Simples)
//
// CSOSN (regra dele, 22/12): tudo que e RPA sai como "ja pago na entrada" 500.
// DPA: a regra e a mesma (as 7 notas do fornecedor trazem 0500/5405); onde a
// ultima nota real (23820) ja gravou 102, fica o que a nota disse.
// Jahu: CST 00, nao e ST -> 102 / 5102.
//
// CFOP de venda: 500 -> 5405 (interestadual 6405); 102 -> 5102.
migrate(
  (app) => {
    // ---------- 1) dados da empresa em settings
    try {
      const s = app.findFirstRecordByFilter('settings', "id != ''")
      if (s) {
        if (!String(s.getString('company_name') || '').trim()) {
          s.set('company_name', 'RPA INDUSTRIA COMERCIO E CONSERTO DE PECAS PARA AUTOS LTDA')
        }
        if (!String(s.getString('company_trade_name') || '').trim())
          s.set('company_trade_name', 'RPA')
        if (!String(s.getString('company_ie') || '').trim()) s.set('company_ie', '114340263119')
        if (!String(s.getString('company_street') || '').trim()) {
          s.set('company_street', 'RUA AGOSTINHO DE QUEIROZ')
        }
        if (!String(s.getString('company_number') || '').trim()) s.set('company_number', '94')
        if (!String(s.getString('company_neighborhood') || '').trim()) {
          s.set('company_neighborhood', 'VILA IPOJUCA')
        }
        if (!String(s.getString('company_city') || '').trim()) s.set('company_city', 'SAO PAULO')
        if (!String(s.getString('company_state') || '').trim()) s.set('company_state', 'SP')
        if (!String(s.getString('company_zip') || '').trim()) s.set('company_zip', '05057070')
        if (!String(s.getString('company_phone') || '').trim()) s.set('company_phone', '1138329155')
        if (!String(s.getString('company_crt') || '').trim()) s.set('company_crt', '1')
        if (!String(s.getString('fiscal_cfop_interno') || '').trim()) {
          s.set('fiscal_cfop_interno', '5405')
        }
        if (!String(s.getString('fiscal_cfop_interestadual') || '').trim()) {
          s.set('fiscal_cfop_interestadual', '6405')
        }
        app.save(s)
        console.log('[0250] settings fiscal preenchido')
      }
    } catch (e) {
      console.log('[0250-ERR-SETTINGS]', String(e).slice(0, 200))
    }

    // ---------- 2) CSOSN por marca (bulk em SQL; fallback em loop)
    function aplica(brand, taxCode, hasSt, cfop) {
      let n = -1
      try {
        const q =
          "UPDATE products SET tax_code = '" +
          taxCode +
          "', has_st = " +
          (hasSt ? 'true' : 'false') +
          ", cfop_venda = '" +
          cfop +
          "' WHERE brand = '" +
          brand +
          "' AND (tax_code = '' OR tax_code IS NULL)"
        const res = app.db().newQuery(q).execute()
        n = 1
        console.log('[0250] bulk', brand, taxCode, 'ok')
      } catch (e) {
        console.log('[0250-BULK-ERR]', brand, String(e).slice(0, 160))
      }
      if (n < 0) {
        try {
          let off = 0
          for (let k = 0; k < 30; k++) {
            const lote = app.findRecordsByFilter(
              'products',
              "brand = {:b} && (tax_code = '' || tax_code = null)",
              'created',
              200,
              off,
              { b: brand },
            )
            if (!lote || lote.length === 0) break
            for (let i = 0; i < lote.length; i++) {
              const p = lote[i]
              p.set('tax_code', taxCode)
              p.set('has_st', hasSt)
              p.set('cfop_venda', cfop)
              app.save(p)
            }
            off += 200
          }
          console.log('[0250] loop', brand, 'ok')
        } catch (e2) {
          console.log('[0250-LOOP-ERR]', brand, String(e2).slice(0, 160))
        }
      }
    }

    aplica('RPA', '500', true, '5405')
    aplica('DPA', '500', true, '5405')
    aplica('JAHU', '102', false, '5102')
  },
  (app) => {
    // nao desfaz: os dados fiscais sao dado, nao esquema
  },
)
