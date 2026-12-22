/// <reference path="../pb_data/types.d.ts" />
// 0244 — MAPA DAS PRATELEIRAS (qual coluna é de qual montadora)
//
// Pedido do Raphael (22/12/2026, voz), entregando a planilha
// PRODUTOS_PRATELEIRAS.xlsx:
//   "não é qualquer caixa, tem as caixas específicas pros carros... eu tenho
//    que te passar localização tal, tal, tal é Honda, tal, tal é Toyota, tal,
//    tal é Subaru."
//
// A planilha tem duas abas, PRATELEIRA 1 e PRATELEIRA 2:
//   PRATELEIRA 1 — 16 colunas, fileiras A..E
//     1-2 Hyundai/Kia · 3-4 VW/Audi · 5-6 Honda · 7-8 Peugeot/Citroën/Renault
//     9-10 BMW/Mini · 11-12 Mercedes-Benz · 13-14 Land Rover/Volvo · 15-16 Toyota/Lexus
//   PRATELEIRA 2 — 12 colunas, fileiras A..H
//     1-2 Mitsubishi · 3 Chevrolet · 4 Subaru · 5 Fiat · 6 Jeep · 7-8 Nissan
//     9 Ford · 10 Suzuki/Ssangyong · 11 Chery/JAC · 12 BYD
//
// A CAIXA é prateleira + fileira + coluna (ex.: P1 A 5). O cadastro hoje já usa
// essa convenção: location_1 = prateleira, location_2 = fileira, location_3 =
// coluna — e o que está cadastrado bate com a planilha (conferido célula a
// célula: P1 C5 tem 47 produtos, todos Honda/Civic/CRV).
migrate(
  (app) => {
    let existe = null
    try {
      existe = app.findCollectionByNameOrId('stock_shelf_columns')
    } catch (_) {
      existe = null
    }
    if (!existe) {
      const col = new Collection({
        name: 'stock_shelf_columns',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        updateRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        fields: [
          { name: 'shelf', type: 'text', required: true, max: 20 },
          { name: 'column_number', type: 'text', required: true, max: 10 },
          { name: 'brand_group', type: 'text', required: false, max: 120 },
          // fileiras existentes nesta prateleira, ex.: "A,B,C,D,E"
          { name: 'rows', type: 'text', required: false, max: 60 },
          { name: 'active', type: 'bool', required: false },
        ],
        indexes: ['CREATE INDEX idx_shelf_col ON stock_shelf_columns (shelf, column_number)'],
      })
      app.save(col)
      console.log('[0244] colecao stock_shelf_columns criada')
    }

    // ---- seed (idempotente: só cria o que não existe)
    const MAPA = {
      1: {
        rows: 'A,B,C,D,E',
        cols: {
          1: 'Hyundai / Kia',
          2: 'Hyundai / Kia',
          3: 'Volkswagen / Audi',
          4: 'Volkswagen / Audi',
          5: 'Honda',
          6: 'Honda',
          7: 'Peugeot/Citroën/Renault',
          8: 'Peugeot/Citroën/Renault',
          9: 'BMW / Mini cooper',
          10: 'BMW / Mini cooper',
          11: 'Mercedes-Benz',
          12: 'Mercedes-Benz',
          13: 'Land Rover / Volvo',
          14: 'Land Rover / Volvo',
          15: 'Toyota / Lexus',
          16: 'Toyota / Lexus',
        },
      },
      2: {
        rows: 'A,B,C,D,E,F,G,H',
        cols: {
          1: 'Mitsubishi',
          2: 'Mitsubishi',
          3: 'Chevrolet',
          4: 'Subaru',
          5: 'Fiat',
          6: 'Jeep',
          7: 'Nissan',
          8: 'Nissan',
          9: 'Ford',
          10: 'Suzuki/Ssangyong',
          11: 'Chery/JAC',
          12: 'BYD',
        },
      },
    }

    let criadas = 0
    try {
      const col = app.findCollectionByNameOrId('stock_shelf_columns')
      const shelves = Object.keys(MAPA)
      for (let s = 0; s < shelves.length; s++) {
        const shelf = shelves[s]
        const def = MAPA[shelf]
        const cols = Object.keys(def.cols)
        for (let c = 0; c < cols.length; c++) {
          const num = cols[c]
          let existeLinha = null
          try {
            const achou = app.findRecordsByFilter(
              'stock_shelf_columns',
              'shelf = {:s} && column_number = {:c}',
              '',
              1,
              0,
              { s: shelf, c: num },
            )
            existeLinha = achou && achou.length > 0 ? achou[0] : null
          } catch (_) {}
          if (!existeLinha) {
            const rec = new Record(col)
            rec.set('shelf', shelf)
            rec.set('column_number', num)
            rec.set('brand_group', def.cols[num])
            rec.set('rows', def.rows)
            rec.set('active', true)
            app.save(rec)
            criadas++
          }
        }
      }
      console.log('[0244] colunas de prateleira criadas:', criadas)
    } catch (e) {
      console.log('[0244-SEED-ERR]', String(e).slice(0, 200))
    }
  },
  (app) => {
    // não desfaz: é dado de referência
  },
)
