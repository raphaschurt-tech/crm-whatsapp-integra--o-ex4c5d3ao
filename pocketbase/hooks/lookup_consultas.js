// Rotas de consulta: CEP, CNPJ e placa do veículo
//
//   GET  /backend/v1/lookup/cep?cep=01310200
//   GET  /backend/v1/lookup/cnpj?cnpj=00496593000129
//   GET  /backend/v1/lookup/placa?placa=ABC1D23
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Campo de consulta de CEP, dentro, e consulta de CNPJ... consulta de CPF, acho
//    que não sei se tem ou se não tem."
//   "Um campo pra colocar o carro, a quilometragem e a placa — e na placa, vê uma
//    forma de pôr a placa e já puxar o carro, já puxar tudo."
//
// O que é grátis e o que não é (testado em 05/12, não é suposição):
//   • CEP  -> ViaCEP, grátis, sem chave. BrasilAPI estava falhando no CEP.
//   • CNPJ -> BrasilAPI, grátis, sem chave. Traz razão social, nome fantasia,
//             endereço, telefone e e-mail.
//   • CPF  -> NÃO existe consulta pública. Só a Receita, e só para o titular.
//             O que dá para fazer de graça é VALIDAR o dígito verificador.
//   • PLACA -> não existe API pública gratuita. As que existem (APIBrasil,
//             Falcon, WDAPI, placasws) exigem token pago com plano free
//             limitado. A rota já está pronta: no dia que ele criar a conta e
//             colocar o token em settings (vehicle_api_token), passa a puxar.
//             Enquanto não houver token, responde "sem provedor" — e a tela
//             deixa digitar o carro à mão.

function soDigitos(v) {
  return String(v || '').replace(/\D/g, '')
}

function validaCpf(cpf) {
  const n = soDigitos(cpf)
  if (n.length !== 11) return false
  if (/^(\d)\1{10}$/.test(n)) return false
  let s = 0
  for (let i = 0; i < 9; i++) s += Number(n[i]) * (10 - i)
  let d1 = (s * 10) % 11
  if (d1 === 10) d1 = 0
  if (d1 !== Number(n[9])) return false
  s = 0
  for (let i = 0; i < 10; i++) s += Number(n[i]) * (11 - i)
  let d2 = (s * 10) % 11
  if (d2 === 10) d2 = 0
  return d2 === Number(n[10])
}

function validaCnpj(cnpj) {
  const n = soDigitos(cnpj)
  if (n.length !== 14) return false
  if (/^(\d)\1{13}$/.test(n)) return false
  const calc = (base, pesos) => {
    let s = 0
    for (let i = 0; i < pesos.length; i++) s += Number(base[i]) * pesos[i]
    const r = s % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = calc(n, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  if (d1 !== Number(n[12])) return false
  const d2 = calc(n, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return d2 === Number(n[13])
}

// GET /backend/v1/lookup/cep?cep=01310200
routerAdd(
  'GET',
  '/backend/v1/lookup/cep',
  (e) => {
    let cep = ''
    try {
      cep = soDigitos(e.request.url.query().get('cep') || '')
    } catch (_) {
      cep = ''
    }
    if (cep.length !== 8) {
      return e.json(400, { ok: false, error: 'Informe um CEP com 8 dígitos.' })
    }

    // ViaCEP é o gratuito que funcionou de verdade no teste.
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

        // ViaCEP e BrasilAPI usam nomes diferentes para os mesmos campos.
        const logradouro = String(d.logradouro || d.street || '')
        const bairro = String(d.bairro || d.neighborhood || '')
        const cidade = String(d.localidade || d.city || '')
        const uf = String(d.uf || d.state || '')
        const complemento = String(d.complemento || '')
        const ibge = String(d.ibge || d.cityIbge || '')
        if (!logradouro && !cidade) continue

        console.log(
          '[LOOKUP-CEP]',
          JSON.stringify({ cep: cep, fonte: i === 0 ? 'viacep' : 'brasilapi' }),
        )
        return e.json(200, {
          ok: true,
          cep: cep,
          logradouro: logradouro,
          bairro: bairro,
          cidade: cidade,
          uf: uf,
          complemento: complemento,
          ibge: ibge,
        })
      } catch (err) {
        console.log('[LOOKUP-CEP-ERR]', i, String(err).slice(0, 120))
      }
    }

    return e.json(404, {
      ok: false,
      error: 'CEP ' + cep + ' não encontrado. Confira o número ou preencha o endereço na mão.',
    })
  },
  $apis.requireAuth(),
)

// GET /backend/v1/lookup/cnpj?cnpj=00496593000129
routerAdd(
  'GET',
  '/backend/v1/lookup/cnpj',
  (e) => {
    let cnpj = ''
    try {
      cnpj = soDigitos(e.request.url.query().get('cnpj') || '')
    } catch (_) {
      cnpj = ''
    }
    if (cnpj.length !== 14) {
      return e.json(400, { ok: false, error: 'Informe um CNPJ com 14 dígitos.' })
    }
    if (!validaCnpj(cnpj)) {
      return e.json(400, { ok: false, error: 'Este CNPJ não é válido (dígito verificador).' })
    }

    try {
      const res = $http.send({
        url: 'https://brasilapi.com.br/api/cnpj/v1/' + cnpj,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeout: 12,
      })

      if (res.statusCode === 404) {
        return e.json(404, { ok: false, error: 'CNPJ não encontrado na Receita.' })
      }
      if (res.statusCode !== 200) {
        return e.json(502, {
          ok: false,
          error: 'A consulta de CNPJ está fora do ar agora (' + res.statusCode + ').',
        })
      }

      const d = res.json || {}
      const cep = soDigitos(d.cep || '')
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
        // Endereço — preenche o cadastro do cliente de uma vez
        logradouro: String(d.logradouro || ''),
        numero: String(d.numero || ''),
        complemento: String(d.complemento || ''),
        bairro: String(d.bairro || ''),
        cidade: String(d.municipio || ''),
        uf: String(d.uf || ''),
        cep: cep,
        // MEI / Simples
        mei: Boolean(d.opcao_pelo_mei),
        simples: Boolean(d.opcao_pelo_simples),
      })
    } catch (err) {
      console.log('[LOOKUP-CNPJ-ERR]', String(err).slice(0, 140))
      return e.json(502, { ok: false, error: 'Não consegui falar com a consulta de CNPJ.' })
    }
  },
  $apis.requireAuth(),
)

// GET /backend/v1/lookup/cpf?cpf=12345678909
routerAdd(
  'GET',
  '/backend/v1/lookup/cpf',
  (e) => {
    let cpf = ''
    try {
      cpf = soDigitos(e.request.url.query().get('cpf') || '')
    } catch (_) {
      cpf = ''
    }
    if (cpf.length !== 11) {
      return e.json(400, { ok: false, error: 'Informe um CPF com 11 dígitos.' })
    }

    // Não existe consulta pública de CPF (é dado protegido por lei). O que dá
    // para fazer de graça é conferir se o número é válido, que é o que evita
    // erro de digitação no cadastro.
    const valido = validaCpf(cpf)
    console.log('[LOOKUP-CPF]', JSON.stringify({ valido: valido }))
    return e.json(200, {
      ok: true,
      cpf: cpf,
      valido: valido,
      nome: '',
      observacao: valido
        ? 'CPF válido. Não existe consulta pública de nome por CPF — o nome vem do próprio cliente.'
        : 'Este CPF não é válido (dígito verificador).',
    })
  },
  $apis.requireAuth(),
)

// GET /backend/v1/lookup/placa?placa=ABC1D23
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
          'Não existe consulta de placa gratuita. Preencha o veículo na mão ou cadastre um token em Configurações para puxar automaticamente.',
      })
    }

    // Falcon Data Hub (tem plano grátis sem cartão) — o formato aceito é
    // {provedor}. Se o token for de outro serviço, o campo provedor em
    // settings decide a URL.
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
      return e.json(502, { ok: false, error: 'Não consegui falar com a consulta de placa.' })
    }
  },
  $apis.requireAuth(),
)
