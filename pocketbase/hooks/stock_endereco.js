// pocketbase/hooks/stock_endereco.js
//
// SUGESTÃO DE ENDEREÇO NA ENTRADA — pedido do Raphael (22/12/2026, voz):
//
//   "queria no máximo quatro produtos, não fica muito cheia a caixa. Só que eu
//    sei que tem lá, já tem mais que quatro produtos. Então a gente teria que
//    manter como tá, por hora... mas e direcionando os outros produtos pra
//    onde tem menos do que quatro produtos por caixa. Se acaso não tiver cheia,
//    mas não são todos... não é qualquer caixa, tem as caixas específicas pros
//    carros."
//
// COMO FUNCIONA:
//   1. descobre a montadora pelo NOME do produto (Civic => Honda)
//   2. acha a coluna no mapa das prateleiras (stock_shelf_columns) que é DESTA
//      montadora — nunca sugere fora da coluna certa
//   3. dentro dessa coluna, conta quantos produtos já existem em cada caixa
//      (prateleira + fileira + coluna) e escolhe a que tem MENOS, preferindo
//      as que estão abaixo de 4
//   4. se a montadora não foi reconhecida, NÃO chuta: devolve vazio e ele diz
//
// O saldo é contado pela localização já cadastrada em products (location_1,
// location_2, location_3) — é onde ele tem a caixa de verdade.
//
// JSVM: tudo inline.

// --------------------------------------------------------- lista do mapa
routerAdd(
  'GET',
  '/backend/v1/stock/endereco/mapa',
  (e) => {
    try {
      const linhas = $app.findRecordsByFilter(
        'stock_shelf_columns',
        'active = true',
        'shelf',
        200,
        0,
      )
      const por = {}
      for (let i = 0; i < linhas.length; i++) {
        const r = linhas[i]
        const s = r.getString('shelf')
        if (!por[s]) por[s] = { shelf: s, rows: r.getString('rows'), columns: {} }
        por[s].columns[r.getString('column_number')] = r.getString('brand_group')
      }
      return e.json(200, { ok: true, mapa: por })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ---------------------------------------------------- sugerir onde guardar
routerAdd(
  'POST',
  '/backend/v1/stock/endereco/sugerir',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    const productId = String(req.product_id || '').trim()
    if (!productId) return e.json(400, { ok: false, error: 'product_id obrigatorio' })

    let prod = null
    try {
      prod = $app.findRecordById('products', productId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Produto nao encontrado' })
    }

    const nome = String(prod.getString('name') || '').toUpperCase()

    // ---- 1. montadora pelo nome da peca
    const MONT = [
      [
        'Hyundai / Kia',
        [
          'HYUNDAI',
          'KIA',
          'HB20',
          'TUCSON',
          'I30',
          'CRETA',
          'SONATA',
          'ELANTRA',
          'IX35',
          'SANTA FE',
          'SOUL',
          'VERNA',
          'VELOSTER',
          'SPORTAGE',
          'CERATO',
          'SORENTO',
          'PICANTO',
          'STONIC',
        ],
      ],
      [
        'Volkswagen / Audi',
        [
          'VOLKSWAGEN',
          'AUDI',
          'GOL',
          'VOYAGE',
          'POLO',
          'FOX',
          'JETTA',
          'PASSAT',
          'GOLF',
          'SAVEIRO',
          'TIGUAN',
          'VIRTUS',
          'SANTANA',
          'CROSSFOX',
          'SPACEFOX',
          'AMAROK',
          'KOMBI',
          'A3',
          'A4',
          'A5',
          'Q3',
          'Q5',
        ],
      ],
      [
        'Honda',
        ['HONDA', 'CIVIC', 'CRV', 'CR-V', 'FIT', 'CITY', 'HRV', 'HR-V', 'ACCORD', 'WRV', 'WR-V'],
      ],
      [
        'Peugeot/Citroën/Renault',
        [
          'PEUGEOT',
          'CITROEN',
          'CITROEN',
          'RENAULT',
          '206',
          '207',
          '208',
          '307',
          '308',
          '408',
          '2008',
          '3008',
          'C3',
          'C4',
          'BERLINGO',
          'PARTNER',
          'DUSTER',
          'SANDERO',
          'LOGAN',
          'CLIO',
          'CAPTUR',
          'KWID',
          'OROCH',
          'MEGANE',
          'SCENIC',
          'JUMPER',
        ],
      ],
      ['BMW / Mini cooper', ['BMW', 'MINI', 'COOPER']],
      ['Mercedes-Benz', ['MERCEDES', 'BENZ', 'SPRINTER', 'C180', 'C200']],
      [
        'Land Rover / Volvo',
        ['LAND ROVER', 'LANDROVER', 'VOLVO', 'DEFENDER', 'DISCOVERY', 'FREELANDER', 'XC60', 'XC90'],
      ],
      [
        'Toyota / Lexus',
        [
          'TOYOTA',
          'LEXUS',
          'COROLLA',
          'HILUX',
          'ETIOS',
          'YARIS',
          'RAV4',
          'CAMRY',
          'PRIUS',
          'SW4',
          'FORTUNER',
        ],
      ],
      ['Mitsubishi', ['MITSUBISHI', 'L200', 'PAJERO', 'OUTLANDER', 'ASX', 'LANCER', 'TRITON']],
      [
        'Chevrolet',
        [
          'CHEVROLET',
          'ONIX',
          'PRISMA',
          'CRUZE',
          'COBALT',
          'CELTA',
          'CLASSIC',
          'CORSA',
          'MONTANA',
          'S10',
          'TRACKER',
          'SPIN',
          'AGILE',
          'MERIVA',
          'ZAFIRA',
          'BLAZER',
          'CAMARO',
          'TRAILBLAZER',
          'EQUINOX',
        ],
      ],
      ['Subaru', ['SUBARU', 'IMPREZA', 'FORESTER', 'OUTBACK', 'LEGACY']],
      [
        'Fiat',
        [
          'FIAT',
          'UNO',
          'PALIO',
          'SIENA',
          'STRADA',
          'TORO',
          'ARGO',
          'CRONOS',
          'MOBI',
          'DUCATO',
          'PUNTO',
          'LINEA',
          'DOBLO',
          'STILO',
          'BRAVO',
          'IDEA',
          'FASTBACK',
          'PULSE',
        ],
      ],
      ['Jeep', ['JEEP', 'RENEGADE', 'COMPASS', 'CHEROKEE', 'WRANGLER']],
      [
        'Nissan',
        [
          'NISSAN',
          'MARCH',
          'VERSA',
          'KICKS',
          'FRONTIER',
          'TIIDA',
          'LIVINA',
          'SENTRA',
          'PATHFINDER',
        ],
      ],
      [
        'Ford',
        [
          'FORD',
          'FIESTA',
          'ECOSPORT',
          'FOCUS',
          'FUSION',
          'RANGER',
          'TRANSIT',
          'COURIER',
          'MUSTANG',
          'EDGE',
          'EXPLORER',
        ],
      ],
      [
        'Suzuki/Ssangyong',
        ['SUZUKI', 'SSANGYONG', 'VITARA', 'JIMNY', 'SWIFT', 'KYRON', 'ACTYON', 'REXTON', 'STAVIC'],
      ],
      ['Chery/JAC', ['CHERY', 'CELER', 'TIGGO', 'QQ', 'J3', 'J5', 'T6', 'T4', 'T5']],
      ['BYD', ['BYD', 'DOLPHIN', 'SONG', 'YUAN']],
    ]

    let grupo = ''
    for (let i = 0; i < MONT.length && !grupo; i++) {
      for (let j = 0; j < MONT[i][1].length; j++) {
        const p = MONT[i][1][j]
        const re = new RegExp('(^|[^A-Z])' + p + '([^A-Z]|$)')
        if (re.test(nome)) {
          grupo = MONT[i][0]
          break
        }
      }
    }
    if (!grupo) {
      return e.json(200, {
        ok: true,
        encontrado: false,
        motivo: 'nao_reconheci_a_montadora',
        mensagem: 'Nao reconheci a montadora pelo nome do produto. Escolha a caixa na mao.',
      })
    }

    // ---- 2. colunas do mapa que são DESTA montadora
    let cols = []
    try {
      const mapaLinhas = $app.findRecordsByFilter(
        'stock_shelf_columns',
        'active = true && brand_group = {:g}',
        'shelf',
        50,
        0,
        { g: grupo },
      )
      for (let i = 0; i < mapaLinhas.length; i++) {
        cols.push({
          shelf: mapaLinhas[i].getString('shelf'),
          col: mapaLinhas[i].getString('column_number'),
          rows: mapaLinhas[i].getString('rows'),
        })
      }
    } catch (_) {}
    if (cols.length === 0) {
      return e.json(200, {
        ok: true,
        encontrado: false,
        motivo: 'montadora_sem_coluna',
        mensagem: 'A montadora ' + grupo + ' nao tem coluna no mapa.',
      })
    }

    // ---- 3. ocupacao de cada caixa dessas colunas
    // REGRA DO DONO (22/12): cada caixa comporta 4 SKU (nao 4 itens), e cada
    // SKU pode ter no maximo 10 unidades. A caixa cheia de verdade e a que
    // ja tem 4 SKU. Conta SKU e unidades para escolher a mais vazia.
    const ocupacao = {}
    const unidades = {}
    let produtos = []
    try {
      produtos = $app.findRecordsByFilter(
        'products',
        "location_1 != '' && is_active = true",
        '',
        5000,
        0,
      )
    } catch (_) {
      produtos = []
    }
    for (let i = 0; i < produtos.length; i++) {
      const p = produtos[i]
      const s = String(p.getString('location_1') || '').trim()
      const f = String(p.getString('location_2') || '')
        .trim()
        .toUpperCase()
      const c = String(p.getString('location_3') || '')
        .trim()
        .replace(/^0+/, '')
      if (!s || !f || !c) continue
      const k = s + '|' + f + '|' + c
      if (!ocupacao[k]) ocupacao[k] = 0
      ocupacao[k]++
      if (!unidades[k]) unidades[k] = 0
      unidades[k] += Number(p.get('stock_quantity') || 0)
    }

    // ---- 4. escolhe a caixa mais vazia dentro das colunas certas
    // Prefere caixa com menos de 4 SKU. Empate: menos unidades.
    // CURVA ABC (22/12): produto classe A vai primeiro para a faixa do olho
    // (fileiras C, D, E) — o dono pediu "fileira 3, 4, 5, nivel do olho".
    // O resto vai para qualquer fileira. Em empate: menos SKU, menos unidades.
    const abcClasse = String(prod.getString('abc_class') || '').toUpperCase()
    const ehClasseA = abcClasse === 'A'

    function faixaOlho(fileira) {
      return fileira === 'C' || fileira === 'D' || fileira === 'E' ? 0 : 1
    }

    let melhor = null
    for (let i = 0; i < cols.length; i++) {
      const rowsArr = String(cols[i].rows || '').split(',')
      for (let r = 0; r < rowsArr.length; r++) {
        const fileira = String(rowsArr[r] || '')
          .trim()
          .toUpperCase()
        if (!fileira) continue
        const k = cols[i].shelf + '|' + fileira + '|' + cols[i].col
        const qtd = ocupacao[k] || 0
        const un = unidades[k] || 0
        const cheia = qtd >= 4 ? 1 : 0
        const olho = ehClasseA ? faixaOlho(fileira) : 0
        if (
          !melhor ||
          olho < melhor.olho ||
          (olho === melhor.olho && cheia < melhor.cheia) ||
          (olho === melhor.olho && cheia === melhor.cheia && qtd < melhor.ocupacao) ||
          (olho === melhor.olho &&
            cheia === melhor.cheia &&
            qtd === melhor.ocupacao &&
            un < melhor.unidades)
        ) {
          melhor = {
            shelf: cols[i].shelf,
            row: fileira,
            col: cols[i].col,
            ocupacao: qtd,
            unidades: un,
            cheia: cheia,
            olho: olho,
          }
        }
      }
    }

    if (!melhor) {
      return e.json(200, {
        ok: true,
        encontrado: false,
        motivo: 'sem_caixa',
        mensagem: 'Nao achei caixa livre.',
      })
    }

    return e.json(200, {
      ok: true,
      encontrado: true,
      montadora: grupo,
      sugestao: {
        location_1: melhor.shelf,
        location_2: melhor.row,
        location_3: melhor.col,
        endereco: melhor.shelf + '-' + melhor.row + '-' + melhor.col,
        ocupacao: melhor.ocupacao,
        unidades: melhor.unidades,
      },
      mensagem:
        'Sugestao: ' +
        melhor.shelf +
        ' ' +
        melhor.row +
        ' ' +
        melhor.col +
        ' (' +
        grupo +
        ', ' +
        melhor.ocupacao +
        ' SKU, ' +
        melhor.unidades +
        ' unidades la).',
    })
  },
  $apis.requireAuth(),
)
