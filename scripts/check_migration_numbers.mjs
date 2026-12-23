// scripts/check_migration_numbers.mjs
// ---------------------------------------------------------------------------
// Trava de numeracao das migrations (pedido do Raphael, 22/12/2026, depois de
// DUAS 0250 rodarem juntas: a minha 0250_fecha_colecoes_abertas_para_admin e a
// 0250_cadastro_fiscal_e_csosn_por_marca, da Harmonia).
//
// Regra: dois arquivos em pocketbase/migrations/ nao podem dividir o mesmo
// ordinal NNNN_. Se dividirem, o build PARA aqui (exit 1) antes de aplicar
// qualquer coisa, e o log lista os ordinais repetidos com os arquivos de cada.
//
// ANTES DE CRIAR UMA MIGRATION NOVA: o ordinal livre e o maior do disco + 1.
// Vale olhar tambem skip_cloud_list_migrations (o que ja foi aplicado) e as
// mudancas pendentes do projeto — a outra sessao pode ter um arquivo em voo.
//
// ALLOWLIST: pares que JA ESTAO APLICADOS no banco e que nao podem ser
// renomeados (migration aplicada e imutavel; renomear faria rodar de novo).
// O nome do arquivo velho ficou diferente do nome gravado no banco:
//   0142 -> aplicada como 0143_repair_quote_link / 0144_nfe_email_inbox_retry
//   0187 -> aplicada como 0189_funcionarios_internos
//   0250 -> as duas rodaram em 23/12 00:30 UTC (fiscal + admin)
// So se acrescenta um ordinal nesta lista quando o par ja tiver rodado; nunca
// para "passar" uma migration nova repetida.
// ---------------------------------------------------------------------------
import fs from 'fs'
import path from 'path'

const ALLOWLIST = new Set(['0142', '0187', '0250'])

const DIR = path.resolve('pocketbase/migrations')

if (!fs.existsSync(DIR)) {
  console.log('[MIGRATIONS-CHECK] pasta pocketbase/migrations nao existe; nada a conferir.')
  process.exit(0)
}

// So conta arquivos .js com o prefixo de 4 digitos (NNNN_nome.js).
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

const repetidos = [...porOrdinal.entries()]
  .filter(([, lista]) => lista.length > 1)
  .filter(([n]) => !ALLOWLIST.has(n))
  .sort((a, b) => a[0].localeCompare(b[0]))

const permitidos = [...porOrdinal.entries()]
  .filter(([, lista]) => lista.length > 1)
  .filter(([n]) => ALLOWLIST.has(n))

const maior = [...porOrdinal.keys()].sort().pop() || '0'
const proximo = (parseInt(maior, 10) + 1).toString().padStart(4, '0')

console.log(
  `[MIGRATIONS-CHECK] ${arquivos.length} migrations no disco; ultimo ordinal: ${maior}; proximo livre: ${proximo}`,
)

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
  console.error('pegaram o mesmo ordinal. Renomeie UM dos arquivos para o proximo')
  console.error('numero livre (confira skip_cloud_list_migrations e as mudancas')
  console.error('pendentes do projeto antes).')
  for (const [n, lista] of repetidos) {
    console.error('  ' + n + ':')
    for (const f of lista) console.error('    pocketbase/migrations/' + f)
  }
  console.error('')
  process.exit(1)
}

console.log('[MIGRATIONS-CHECK] OK: nenhum ordinal repetido fora da allowlist.')
