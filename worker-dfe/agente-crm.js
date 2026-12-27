// agente-crm.js — executa os comandos que o CRM enfileira nesta VPS.
//
// POR QUE EXISTE (27/12/2026): o Sistemas nao tem SSH para esta VPS (porta 22
// bloqueada no ambiente dele) nem consegue usar o hPanel (Cloudflare barra
// navegador automatizado). O unico canal comum e o backend do CRM, por HTTPS.
// Este agente fecha essa ponte.
//
// SEGURANCA — leia antes de mexer:
//   1. LISTA FECHADA. Só executa as acoes abaixo. Qualquer outra coisa e
//      recusada e registrada. NAO existe shell livre, NAO existe eval, NAO
//      aceita comando vindo do CRM. O CRM manda um NOME de acao; o comando e
//      montado AQUI, com caminho fixo.
//   2. PARAMETRO VALIDADO por regex antes de entrar em qualquer comando.
//      `ver_log` aceita so nome de arquivo com [A-Za-z0-9._-]; nada de `;`,
//      `&&`, `|`, `$`, crase, espaco.
//   3. Sem argumento do CRM dentro de shell: usa execFile com array de
//      argumentos, nunca exec com string montada.
//   4. Toda execucao fica registrada no CRM (quem pediu, quando, saida) e no
//      arquivo /var/log/agente-crm.log aqui.
//
// COMO RODAR:
//   node agente-crm.js            -> um ciclo (pega 1 comando e para)
//   node agente-crm.js --loop     -> fica rodando (padrao: 60s)
//   node agente-crm.js --teste    -> so confere config e conexao, nao executa
//
// CONFIG: usa o config.json do worker (CRM_URL e CRM_DFE_TOKEN), para nao
// duplicar segredo em dois arquivos.

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')

const DIR = __dirname
const LOG = '/var/log/agente-crm.log'

function logar(msg) {
  const linha = new Date().toISOString() + ' ' + msg
  console.log(linha)
  try {
    fs.appendFileSync(LOG, linha + '\n')
  } catch (_) {}
}

function carregarConfig() {
  const p = path.resolve(DIR, 'config.json')
  if (!fs.existsSync(p)) {
    console.error('ERRO: config.json nao encontrado em ' + DIR)
    process.exit(1)
  }
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'))
  const crmUrl = String(cfg.CRM_URL || '').replace(/\/+$/, '')
  const token = String(cfg.CRM_DFE_TOKEN || '')
  if (!crmUrl || !token) {
    console.error('ERRO: CRM_URL e CRM_DFE_TOKEN sao obrigatorios no config.json')
    process.exit(1)
  }
  return { crmUrl: crmUrl, token: token }
}

// ------------------------------------------------------------ o canal
async function chamar(cfg, rota, corpo) {
  const res = await fetch(cfg.crmUrl + rota, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, corpo, { token: cfg.token })),
  })
  const texto = await res.text()
  try {
    return JSON.parse(texto)
  } catch (_) {
    return { ok: false, error: 'resposta nao-JSON: ' + texto.slice(0, 200) }
  }
}

// ------------------------------------------------------- execucao segura
// execFile com array: nada do CRM entra como texto de shell.
function rodar(bin, args, opts) {
  return new Promise((resolve) => {
    const inicio = Date.now()
    execFile(
      bin,
      args,
      Object.assign({ cwd: DIR, timeout: 120000, maxBuffer: 1024 * 1024 * 4 }, opts || {}),
      (err, stdout, stderr) => {
        const dur = Date.now() - inicio
        let saida = String(stdout || '')
        if (stderr) saida += '\n[stderr]\n' + String(stderr)
        if (err) {
          saida += '\n[erro] ' + (err.message || String(err))
          if (err.code) saida += '\n[codigo] ' + err.code
        }
        resolve({ saida: saida.slice(0, 60000), duracao: dur, falhou: !!err })
      },
    )
  })
}

// LISTA FECHADA. A chave e a acao que o CRM manda; o valor monta o comando.
// Nenhuma acao aceita comando arbitrario.
const ACOES = {
  status: async () => {
    const partes = []
    const r1 = await rodar('node', ['-e', 'console.log(process.version)'])
    partes.push('node: ' + r1.saida.trim())
    const r2 = await rodar('ls', ['-la', DIR])
    partes.push('arquivos do worker:\n' + r2.saida.trim())
    const r3 = await rodar('cat', [path.join(DIR, 'config.json')])
    // Nunca devolve segredo: filtra as chaves sensiveis.
    const limpo = r3.saida.replace(
      /("(?:CERT_PASSWORD|CRM_DFE_TOKEN)"\s*:\s*")[^"]*(")/g,
      '$1***$2',
    )
    partes.push('config.json (segredos mascarados):\n' + limpo.trim())
    return { saida: partes.join('\n\n'), duracao: 0 }
  },

  atualizar_worker: async (param) => {
    // `param` e o ARQUIVO ja enviado para a pasta (nome simples, sem caminho).
    if (!param || !/^[A-Za-z0-9._-]+\.js$/.test(param)) {
      return { recusa: 'parametro invalido: informe o nome do arquivo .js ja presente em ' + DIR }
    }
    const origem = path.join(DIR, param)
    if (!fs.existsSync(origem)) {
      return { recusa: 'arquivo nao encontrado: ' + origem }
    }
    const alvo = path.join(DIR, 'fiscalModule.js')
    // Backup com data antes de trocar.
    if (fs.existsSync(alvo)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      fs.copyFileSync(alvo, path.join(DIR, 'fiscalModule.backup-' + stamp + '.js'))
    }
    fs.copyFileSync(origem, alvo)
    const check = await rodar('node', ['--check', alvo])
    const versao = await rodar('node', [
      '-e',
      "const s=require('fs').readFileSync(process.argv[1],'utf8');const m=s.match(/VERSAO_WORKER\\s*=\\s*'([^']+)'/);console.log(m?m[1]:'sem marca de versao')",
      alvo,
    ])
    return {
      saida:
        'arquivo copiado: ' +
        param +
        ' -> fiscalModule.js\n' +
        'node --check: ' +
        (check.falhou ? 'FALHOU\n' + check.saida : 'OK') +
        '\n' +
        'versao no arquivo: ' +
        versao.saida.trim(),
      duracao: check.duracao,
    }
  },

  rodar_dry: async () => {
    const r = await rodar('node', ['fiscalModule.js', '--dry'])
    return { saida: r.saida, duracao: r.duracao }
  },

  rodar_ciclo: async () => {
    const r = await rodar('node', ['fiscalModule.js'])
    return { saida: r.saida, duracao: r.duracao }
  },

  ver_log: async (param) => {
    const nome = param || 'agente-crm.log'
    // So nome simples de arquivo: nada de caminho, nada de metacaractere.
    if (!/^[A-Za-z0-9._-]+\.(log|txt)$/.test(nome)) {
      return { recusa: 'parametro invalido: informe um nome de arquivo .log ou .txt' }
    }
    const alvo = path.join('/var/log', nome)
    if (!fs.existsSync(alvo)) {
      return { recusa: 'arquivo nao encontrado em /var/log: ' + nome }
    }
    const r = await rodar('tail', ['-n', '200', alvo])
    return { saida: r.saida, duracao: r.duracao }
  },

  listar_pm2: async () => {
    const r = await rodar('pm2', ['list', '--no-color'])
    return { saida: r.saida, duracao: r.duracao }
  },

  reiniciar_pm2: async (param) => {
    // So nomes de processo da lista fechada.
    const permitidos = ['rpa-captura', 'rpa-fiscal', 'agente-crm']
    if (!param || permitidos.indexOf(param) === -1) {
      return { recusa: 'parametro invalido: use um de ' + permitidos.join(', ') }
    }
    const r = await rodar('pm2', ['restart', param])
    return { saida: r.saida, duracao: r.duracao }
  },
}

async function executar(comando) {
  const fn = ACOES[comando.acao]
  if (!fn) {
    return { recusa: 'acao fora da lista: ' + String(comando.acao) }
  }
  try {
    return await fn(comando.parametro || '')
  } catch (e) {
    return {
      saida: 'excecao: ' + (e && e.message ? e.message : String(e)),
      duracao: 0,
      falhou: true,
    }
  }
}

// ------------------------------------------------------------------ ciclo
async function ciclo(cfg) {
  const r = await chamar(cfg, '/backend/v1/cmdp_proximo', {})
  if (!r || r.ok !== true) {
    logar('[CMD-PROXIMO-FALHOU] ' + JSON.stringify(r).slice(0, 300))
    return
  }
  if (r.vazio) return // silencio: nada a fazer

  const c = r.comando
  logar('[CMD-EXECUTANDO] ' + JSON.stringify(c))

  const res = await executar(c)

  let status = 'concluido'
  let saida = res.saida || ''
  if (res.recusa) {
    status = 'recusado'
    saida = 'RECUSADO: ' + res.recusa
  } else if (res.falhou) {
    status = 'erro'
  }

  const volta = await chamar(cfg, '/backend/v1/cmdp_resultado', {
    id: c.id,
    status: status,
    saida: saida,
    duracao_ms: res.duracao || 0,
  })
  logar('[CMD-RESULTADO] status=' + status + ' resposta=' + JSON.stringify(volta).slice(0, 200))
}

async function main() {
  const args = process.argv.slice(2)
  const cfg = carregarConfig()

  if (args.includes('--teste')) {
    console.log('config: CRM_URL=' + cfg.crmUrl)
    console.log(
      'token: ' + (cfg.token ? 'presente (' + cfg.token.length + ' caracteres)' : 'AUSENTE'),
    )
    const r = await chamar(cfg, '/backend/v1/cmdp_proximo', {})
    console.log('conexao com o CRM: ' + JSON.stringify(r).slice(0, 200))
    console.log('acoes permitidas: ' + Object.keys(ACOES).join(', '))
    return
  }

  if (args.includes('--loop')) {
    const intervalo = Number(process.env.CMD_INTERVAL_MS || 60000)
    logar('[AGENTE-INICIO] loop a cada ' + intervalo + 'ms')
    for (;;) {
      try {
        await ciclo(cfg)
      } catch (e) {
        logar('[AGENTE-ERRO] ' + (e && e.message ? e.message : String(e)))
      }
      await new Promise((r) => setTimeout(r, intervalo))
    }
  }

  await ciclo(cfg)
}

main().catch((e) => {
  console.error('falhou:', e && e.message ? e.message : e)
  process.exit(1)
})
