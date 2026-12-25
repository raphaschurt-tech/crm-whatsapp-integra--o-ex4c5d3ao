// scripts/check_migration_numbers.mjs
// ---------------------------------------------------------------------------
// TRAVA DE MIGRATION — as duas verificacoes que faltavam.
//
// Criado em 22/12/2026 (depois de DUAS 0250 rodarem juntas). Reescrito em
// 25/12/2026 para fechar os dois furos que a versao anterior tinha:
//
//   FURO 1 — so comparava arquivo com arquivo. Nao olhava o banco. Entao um
//   arquivo RENOMEADO (nome novo = migration nova) passava limpo e rodava de
//   novo em producao. Foi assim que 12 arquivos ficaram com nome diferente do
//   registrado no banco (0066, 0079, 0103, 0135, 0142, 0143, 0147, 0152, 0156,
//   0157, 0187).
//
//   FURO 2 — nao exigia autor. Toda migration agora leva uma linha
//   `// AUTOR: <quem escreveu>` no cabecalho. Quando algo quebra, a primeira
//   pergunta e "quem fez" — e o versionamento sozinho nao responde.
//
// COMO O BANCO ENTRA AQUI: o script nao fala com o backend (o build nao tem
// credencial). Ele compara com `scripts/migrations_applied.json`, que e o
// manifesto dos nomes JA APLICADOS, gerado a partir de
// `skip_cloud_list_migrations`. Regenere o manifesto quando publicar migration
// nova — se esquecer, o script avisa.
//
// REGRAS QUE FAZEM O BUILD PARAR (exit 1):
//   1. dois arquivos com o mesmo ordinal NNNN_
//   2. arquivo cujo NOME nao existe no manifesto e cujo ordinal JA esta no
//      manifesto (sinal de renomeacao — o risco de rodar de novo)
//   3. migration sem a linha de AUTOR
//
// ALLOWLIST: pares que JA ESTAO APLICADOS no banco com nome divergente. Nao
// podem ser renomeados (migration aplicada e imutavel; renomear faria rodar de
// novo). So se acrescenta um ordinal aqui quando o caso ja tiver rodado — nunca
// para "passar" uma migration nova repetida.
// ---------------------------------------------------------------------------
import fs from 'fs'
import path from 'path'

const ALLOWLIST = new Set(['0142', '0187', '0250'])

// Ordenais que o banco registrou com nome DIFERENTE do arquivo. Ja rodaram.
// Conferido em 25/12/2026 (ver docs/migrations.md, secao 2).
const DIVERGENTES_JA_APLICADOS = new Set([
  '0066',
  '0079',
  '0103',
  '0135',
  '0142',
  '0143',
  '0147',
  '0152',
  '0156',
  '0157',
  '0187',
])

// Ordenais que existem SO no banco (arquivo apagado depois de aplicado).
// Nao bloqueiam nada; o script so nao pode reclamar que "esta faltando arquivo".
const SO_NO_BANCO = new Set([
  '0012',
  '0023',
  '0030',
  '0036',
  '0038',
  '0039',
  '0057',
  '0061',
  '0067',
  '0068',
  '0069',
  '0080',
  '0102',
  '0106',
  '0144',
  '0145',
  '0148',
  '0149',
  '0150',
  '0158',
  '0189',
  '0271',
])

const DIR = path.resolve('pocketbase/migrations')
const MANIFESTO = path.resolve('scripts/migrations_applied.json')

let falhas = 0
function falhar(msg) {
  console.error('  ✗ ' + msg)
  falhas++
}

if (!fs.existsSync(DIR)) {
  console.log('[MIGRATIONS-CHECK] pasta pocketbase/migrations nao existe; nada a conferir.')
  process.exit(0)
}

// ---------------------------------------------------------------- arquivos
const arquivos = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith('.js') && /^\d{4}_/.test(f))
  .sort()

const porOrdinal = new Map()
for (const f of arquivos) {
  const n = f.slice(0, 4)
  if (!porOrdinal.has(n)) porOrdinal.set(n, [])
  porOrdinal.get(n).push(f)
}

const maior = [...porOrdinal.keys()].sort().pop() || '0'
const proximo = (parseInt(maior, 10) + 1).toString().padStart(4, '0')

// ---------------------------------------------------------------- manifesto
let nomesBanco = null
if (fs.existsSync(MANIFESTO)) {
  try {
    const j = JSON.parse(fs.readFileSync(MANIFESTO, 'utf8'))
    nomesBanco = new Set(j.nomes || [])
  } catch (e) {
    console.error('[MIGRATIONS-CHECK] manifesto ilegivel: ' + String(e))
    falhas++
  }
} else {
  console.error('[MIGRATIONS-CHECK] manifesto ausente: ' + MANIFESTO)
  console.error('  Gere com skip_cloud_list_migrations e salve em scripts/migrations_applied.json')
  falhas++
}

console.log(
  `[MIGRATIONS-CHECK] ${arquivos.length} migrations no disco; ultimo ordinal: ${maior}; proximo livre: ${proximo}`,
)
if (nomesBanco) {
  console.log(`[MIGRATIONS-CHECK] manifesto do banco: ${nomesBanco.size} nomes aplicados`)
}

// --------------------------------------------------- REGRA 1: ordinal repetido
const repetidos = [...porOrdinal.entries()]
  .filter(([, lista]) => lista.length > 1)
  .filter(([n]) => !ALLOWLIST.has(n))
  .sort((a, b) => a[0].localeCompare(b[0]))

const permitidos = [...porOrdinal.entries()]
  .filter(([, lista]) => lista.length > 1)
  .filter(([n]) => ALLOWLIST.has(n))

if (permitidos.length > 0) {
  console.log(
    '[MIGRATIONS-CHECK] pares antigos na allowlist (ja aplicados, nao mexer): ' +
      permitidos.map(([n, l]) => n + ' (' + l.join(', ') + ')').join(' | '),
  )
}

if (repetidos.length > 0) {
  console.error('')
  console.error('[MIGRATIONS-CHECK] FALHOU: ordinal de migration repetido.')
  console.error('Dois arquivos com o mesmo numero significam que duas sessoes')
  console.error('pegaram o mesmo ordinal. Renomeie UM para o proximo numero livre')
  console.error('(confira o banco E o disco antes).')
  for (const [n, lista] of repetidos) {
    console.error('  ' + n + ':')
    for (const f of lista) console.error('    pocketbase/migrations/' + f)
  }
  falhas++
}

// ------------------------- REGRA 2: nome fora do manifesto em ordinal ja usado
// O ponto: se o ordinal ja foi aplicado no banco mas o NOME do arquivo nao esta
// no manifesto, o PocketBase vai considerar aquilo uma migration NOVA e rodar de
// novo. E exatamente o acidente que nao pode passar.
if (nomesBanco) {
  const renomeados = []
  for (const f of arquivos) {
    const base = f.replace(/\.js$/, '')
    const ordinal = f.slice(0, 4)
    if (DIVERGENTES_JA_APLICADOS.has(ordinal)) continue
    if (SO_NO_BANCO.has(ordinal)) continue
    const ordinalAplicado = [...nomesBanco].some((n) => n.slice(0, 4) === ordinal)
    if (ordinalAplicado && !nomesBanco.has(base)) {
      renomeados.push({ arquivo: base, ordinal })
    }
  }

  if (renomeados.length > 0) {
    console.error('')
    console.error('[MIGRATIONS-CHECK] FALHOU: migration RENOMEADA que rodaria de novo.')
    console.error('O ordinal ja esta aplicado no banco, mas o nome do arquivo nao')
    console.error('consta no manifesto. O PocketBase identifica migration pelo NOME:')
    console.error('nome novo = migration nova = ela executa outra vez em producao.')
    for (const r of renomeados) {
      console.error('  ' + r.arquivo + '  (ordinal ' + r.ordinal + ' ja aplicado)')
    }
    console.error('')
    console.error('CORRIJA ASSIM: se a mudanca e nova e o ordinal ja foi usado,')
    console.error('renomeie o arquivo para o proximo livre (' + proximo + '). Se o')
    console.error('arquivo ja rodou com outro nome, NAO renomeie: acrescente o')
    console.error('ordinal em DIVERGENTES_JA_APLICADOS e registre em docs/migrations.md.')
    falhas++
  }
}

// ------------------------------------------------------ REGRA 3: autor no topo
//
// Vale para migration NOVA (ordinal acima do ultimo ja aplicado no manifesto).
// As 226 anteriores a 25/12/2026 sao historia: exigir autor nelas faria todo
// mundo reescrever arquivo aplicado, que e exatamente o risco que este script
// existe para evitar. A regra pega o que esta sendo escrito AGORA.
// O MANIFESTO TEM UMA ENTRADA SEM NUMERO: `updated_users` (aplicada em 17/09).
// Por isso so contam os nomes que comecam com 4 digitos — senao o "ultimo"
// ordinal vira a string "upda", que em comparacao de texto e maior que "0279",
// e a regra do autor nunca dispara.
const ULTIMO_APLICADO = nomesBanco
  ? [...nomesBanco]
      .filter((n) => /^\d{4}/.test(n))
      .map((n) => n.slice(0, 4))
      .sort()
      .pop() || '0000'
  : '9999'

const semAutor = []
for (const f of arquivos) {
  const ordinal = f.slice(0, 4)
  if (ordinal <= ULTIMO_APLICADO) continue // ja aplicada: nao mexer
  let texto = ''
  try {
    texto = fs.readFileSync(path.join(DIR, f), 'utf8')
  } catch (_) {
    continue
  }
  const cabecalho = texto.split('\n').slice(0, 40).join('\n')
  if (!/AUTOR\s*:/i.test(cabecalho)) semAutor.push(f)
}

if (semAutor.length > 0) {
  console.error('')
  console.error(
    `[MIGRATIONS-CHECK] FALHOU: ${semAutor.length} migration(oes) NOVA(s) sem a linha de autor.`,
  )
  console.error('Toda migration nova leva, no cabecalho:')
  console.error('  // AUTOR: Sistemas (25/12/2026)')
  console.error('Quando algo quebra, a primeira pergunta e "quem fez".')
  for (const f of semAutor) console.error('  ' + f)
  falhas++
}

// ------------------------------------------------------------------ resultado
if (falhas > 0) {
  console.error('')
  console.error('[MIGRATIONS-CHECK] ' + falhas + ' problema(s). Build interrompido.')
  process.exit(1)
}

console.log('[MIGRATIONS-CHECK] OK: ordinal unico, nenhuma renomeacao perigosa, autor presente.')
