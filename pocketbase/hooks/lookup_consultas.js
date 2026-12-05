// Rotas de consulta: CEP, CNPJ, CPF (validacao) e placa do veiculo
//
//   GET /backend/v1/lookup/cep?cep=01310200
//   GET /backend/v1/lookup/cnpj?cnpj=00496593000129
//   GET /backend/v1/lookup/cpf?cpf=12345678909
//   GET /backend/v1/lookup/placa?placa=ABC1D23
//
// REGRA DO JSVM: callback roda em pool de VM separado e NAO enxerga funcao nem
// variavel de topo. Tudo inline, repetido em cada rota de proposito.
//
// O que e gratis (testado em 05/12 com curl): CEP = ViaCEP; CNPJ = BrasilAPI.
// CPF nao tem consulta publica — so validacao de digito. Placa nao tem API
// gratuita: as que existem pedem token, e a rota ja esta pronta para ele.

routerAdd(
  'GET',
  '/backend/v1/lookup/cep',
  (e) => {
    let cep = ''
    try {
      cep = String(e.request.url.query().get('cep') || '').replace(/\D/g, '')
    } catch (_) {
      cep = ''
    }
    if (cep.length !== 8) {
      return e.json(400, { ok: false, error: 'Informe um CEP com 8 digitos.' })
    }

    const tentativas = [
      'https://viacep.com.br/ws/' + cep + '/json/',
      'https://brasilapi.com.br/api/cep/v1/' + cep,
    ]

    for (let i = 0; i < tentativas.length; i++) {
      try {
        const res = $http.send({
          url: tentativas[i],
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeout: 8,
        })
        if (res.statusCode !== 200) continue

        const d = res.json || {}
        if (d.erro === true || d.message) continue

        const logradouro = String(d.logradouro || d.street || '')
        const cidade = String(d.localidade || d.city || '')
        if (!logradouro && !cidade) continue

        console.log(
          '[LOOKUP-CEP]',
          JSON.stringify({ cep: cep, fonte: i === 0 ? 'viacep' : 'brasilapi' }),
        )
        return e.json(200, {
          ok: true,
          cep: cep,
          logradouro: logradouro,
          bairro: String(d.bairro || d.neighborhood || ''),
          cidade: cidade,
          uf: String(d.uf || d.state || ''),
          complemento: String(d.complemento || ''),
          ibge: String(d.ibge || d.cityIbge || ''),
        })
      } catch (err) {
        console.log('[LOOKUP-CEP-ERR]', i, String(err).slice(0, 120))
      }
    }

    return e.json(404, {
      ok: false,
      error: 'CEP ' + cep + ' nao encontrado. Confira o numero ou digite o endereco na mao.',
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/lookup/cnpj',
  (e) => {
    let cnpj = ''
    try {
      cnpj = String(e.request.url.query().get('cnpj') || '').replace(/\D/g, '')
    } catch (_) {
      cnpj = ''
    }
    if (cnpj.length !== 14) {
      return e.json(400, { ok: false, error: 'Informe um CNPJ com 14 digitos.' })
    }

    let soma = 0
    const p1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    for (let i = 0; i < 12; i++) soma += Number(cnpj[i]) * p1[i]
    let resto = soma % 11
    const dv1 = resto < 2 ? 0 : 11 - resto

    soma = 0
    const p2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    for (let i = 0; i < 13; i++) soma += Number(cnpj[i]) * p2[i]
    resto = soma % 11
    const dv2 = resto < 2 ? 0 : 11 - resto

    const repetido = /^(\d)\1{13}$/.test(cnpj)
    if (repetido || dv1 !== Number(cnpj[12]) || dv2 !== Number(cnpj[13])) {
      return e.json(400, { ok: false, error: 'Este CNPJ nao e valido (digito verificador).' })
    }

    try {
      const res = $http.send({
        url: 'https://brasilapi.com.br/api/cnpj/v1/' + cnpj,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeout: 12,
      })

      if (res.statusCode === 404) {
        return e.json(404, { ok: false, error: 'CNPJ nao encontrado na Receita.' })
      }
      if (res.statusCode !== 200) {
        return e.json(502, {
          ok: false,
          error: 'A consulta de CNPJ esta fora do ar agora (' + res.statusCode + ').',
        })
      }

      const d = res.json || {}
      console.log(
        '[LOOKUP-CNPJ]',
        JSON.stringify({ cnpj: cnpj, razao: String(d.razao_social || '').slice(0, 40) }),
      )

      return e.json(200, {
        ok: true,
        cnpj: cnpj,
        razao_social: String(d.razao_social || ''),
        nome_fantasia: String(d.nome_fantasia || ''),
        email: String(d.email || '').toLowerCase(),
        telefone: String(d.ddd_telefone_1 || '').replace(/\D/g, ''),
        telefone2: String(d.ddd_telefone_2 || '').replace(/\D/g, ''),
        situacao: String(d.descricao_situacao_cadastral || ''),
        logradouro: String(d.logradouro || ''),
        numero: String(d.numero || ''),
        complemento: String(d.complemento || ''),
        bairro: String(d.bairro || ''),
        cidade: String(d.municipio || ''),
        uf: String(d.uf || ''),
        cep: String(d.cep || '').replace(/\D/g, ''),
        mei: Boolean(d.opcao_pelo_mei),
        simples: Boolean(d.opcao_pelo_simples),
      })
    } catch (err) {
      console.log('[LOOKUP-CNPJ-ERR]', String(err).slice(0, 140))
      return e.json(502, { ok: false, error: 'Nao consegui falar com a consulta de CNPJ.' })
    }
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/lookup/cpf',
  (e) => {
    let cpf = ''
    try {
      cpf = String(e.request.url.query().get('cpf') || '').replace(/\D/g, '')
    } catch (_) {
      cpf = ''
    }
    if (cpf.length !== 11) {
      return e.json(400, { ok: false, error: 'Informe um CPF com 11 digitos.' })
    }

    let valido = true
    if (/^(\d)\1{10}$/.test(cpf)) {
      valido = false
    } else {
      let s = 0
      for (let i = 0; i < 9; i++) s += Number(cpf[i]) * (10 - i)
      let d1 = (s * 10) % 11
      if (d1 === 10) d1 = 0
      if (d1 !== Number(cpf[9])) {
        valido = false
      } else {
        s = 0
        for (let i = 0; i < 10; i++) s += Number(cpf[i]) * (11 - i)
        let d2 = (s * 10) % 11
        if (d2 === 10) d2 = 0
        if (d2 !== Number(cpf[10])) valido = false
      }
    }

    console.log('[LOOKUP-CPF]', JSON.stringify({ valido: valido }))
    return e.json(200, {
      ok: true,
      cpf: cpf,
      valido: valido,
      nome: '',
      observacao: valido
        ? 'CPF valido. Nao existe consulta publica de nome por CPF — vem do proprio cliente.'
        : 'Este CPF nao e valido (digito verificador).',
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/lookup/placa',
  (e) => {
    let placa = ''
    try {
      placa = String(e.request.url.query().get('placa') || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
    } catch (_) {
      placa = ''
    }
    if (placa.length !== 7) {
      return e.json(400, {
        ok: false,
        error: 'Informe a placa com 7 caracteres (ABC1D23 ou ABC1234).',
      })
    }

    let token = ''
    let provedor = ''
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) {
        token = String(lista[0].getString('vehicle_api_token') || '')
        provedor = String(lista[0].getString('vehicle_api_provider') || '')
      }
    } catch (_) {
      token = ''
    }

    if (!token) {
      console.log('[LOOKUP-PLACA-SEM-TOKEN]', placa)
      return e.json(200, {
        ok: false,
        sem_provedor: true,
        placa: placa,
        aviso:
          'Nao existe consulta de placa gratuita. Digite o veiculo na mao — ou cadastre um token em Configuracoes e o sistema puxa sozinho.',
      })
    }

    let url = ''
    if (provedor === 'apibrasil') {
      url = 'https://api.apibrasil.io/consulta/placas/' + placa
    } else {
      url = 'https://beta.falcon-server.com.br/data-hub/private/v1/vehicles/' + placa + '/search'
    }

    try {
      const res = $http.send({
        url: url,
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
        timeout: 15,
      })
      if (res.statusCode !== 200) {
        return e.json(502, {
          ok: false,
          error: 'A consulta de placa respondeu ' + res.statusCode + '. Confira o token.',
        })
      }
      const d = res.json || {}
      const v = d.data || d
      console.log('[LOOKUP-PLACA-OK]', JSON.stringify({ placa: placa, marca: v.marca }))
      return e.json(200, {
        ok: true,
        placa: placa,
        marca: String(v.marca || v.MARCA || ''),
        modelo: String(v.modelo || v.MODELO || ''),
        ano: String(v.ano || v.ano_fabricacao || ''),
        ano_modelo: String(v.ano_modelo || v.anoModelo || ''),
        cor: String(v.cor || v.COR || ''),
        combustivel: String(v.combustivel || v.COMBUSTIVEL || ''),
        chassi: String(v.chassi || ''),
        municipio: String(v.municipio || ''),
        uf: String(v.uf || ''),
        bruto: d,
      })
    } catch (err) {
      console.log('[LOOKUP-PLACA-ERR]', String(err).slice(0, 140))
      return e.json(502, { ok: false, error: 'Nao consegui falar com a consulta de placa.' })
    }
  },
  $apis.requireAuth(),
)
