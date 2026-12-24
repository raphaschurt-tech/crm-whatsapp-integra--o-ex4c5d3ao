import pb from '@/lib/pocketbase/client'
import { AccountsPayable, AccountsReceivable, FinancialCategory } from '@/types/crm'

// ============================================================================
// Relatórios do financeiro (fase 2) — cálculo em cima do que já existe
//
// FONTES (nenhum número inventado):
//   accounts_payable      -> despesas (category -> dre_group)
//   accounts_receivable   -> receitas
//   financial_categories  -> dre_group e a árvore (grupo > subcategoria)
//   bank_accounts         -> saldo (services/bankAccounts)
//
// REGRA DE LEITURA (a mesma do relatório onzset que o Raphael mandou):
//   - DRE e despesas por categoria: competência pela DATA DE VENCIMENTO
//     (due_date), com REALIZADO (status pago) e PREVISTO (status pendente)
//     em colunas separadas — nunca somados.
//   - Fluxo de caixa: regime de caixa, pela DATA DE PAGAMENTO (paid_at).
//   - Vencimentos e projeção: só pendentes, pela data de vencimento.
// ============================================================================

export interface Balance {
  realizado: number
  previsto: number
}

export function emptyBalance(): Balance {
  return { realizado: 0, previsto: 0 }
}

export function monthKeyOf(dateStr?: string | null): string {
  if (!dateStr) return ''
  return String(dateStr).slice(0, 7)
}

export function monthLabel(competence: string): string {
  const [y, m] = competence.split('-').map(Number)
  if (!y || !m) return competence
  const d = new Date(y, m - 1, 15)
  return d.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' })
}

export function shiftMonth(competence: string, delta: number): string {
  const [y, m] = competence.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  return (ty - fy) * 12 + (tm - fm) + 1
}

export function inMonths(dateStr: string | undefined, from: string, to: string): boolean {
  const k = monthKeyOf(dateStr)
  if (!k) return false
  return k >= from && k <= to
}

export function categoryMap(cats: FinancialCategory[]): Record<string, FinancialCategory> {
  const m: Record<string, FinancialCategory> = {}
  for (const c of cats) m[c.id] = c
  return m
}

export function dreGroupOf(
  catId: string | undefined,
  map: Record<string, FinancialCategory>,
): string {
  if (!catId) return ''
  const c: any = map[catId]
  return (c && c.dre_group) || ''
}

export function parentOf(
  catId: string | undefined,
  map: Record<string, FinancialCategory>,
): string {
  if (!catId) return ''
  const c: any = map[catId]
  return (c && c.parent) || ''
}

export function categoriaEhTransferencia(
  catId: string | undefined,
  map: Record<string, FinancialCategory>,
): boolean {
  if (!catId) return false
  const c: any = map[catId]
  return !!(c && c.is_transferencia)
}

// ============================================================================
// Carga
// ============================================================================

export interface FinanceData {
  payables: AccountsPayable[]
  receivables: AccountsReceivable[]
  categories: FinancialCategory[]
}

export async function loadFinanceData(): Promise<FinanceData> {
  const [payables, receivables, categories] = await Promise.all([
    pb.collection('accounts_payable').getFullList<AccountsPayable>({ sort: 'due_date' }),
    pb.collection('accounts_receivable').getFullList<AccountsReceivable>({ sort: 'due_date' }),
    pb.collection('financial_categories').getFullList<FinancialCategory>({ sort: 'name' }),
  ])
  return { payables, receivables, categories }
}

// ============================================================================
// DRE por grupo (dre_group) — o desenho do relatório onzset
// ============================================================================

export interface DreLine {
  key: string
  label: string
  realizado: number
  previsto: number
  level: number
  strong?: boolean
}

export interface DreResult {
  lines: DreLine[]
  semGrupo: { realizado: number; previsto: number; count: number }
}

export function buildDre(
  payables: AccountsPayable[],
  receivables: AccountsReceivable[],
  cats: FinancialCategory[],
  from: string,
  to: string,
): DreResult {
  const map = categoryMap(cats)
  const porGrupo: Record<string, Balance> = {}
  const detalhe: Record<string, Record<string, Balance>> = {}
  const semGrupo = { realizado: 0, previsto: 0, count: 0 }

  function push(lista: (AccountsPayable | AccountsReceivable)[]) {
    for (const r of lista) {
      if (!inMonths(r.due_date, from, to)) continue
      if (r.status !== 'pago' && r.status !== 'pendente') continue
      const tipo: 'realizado' | 'previsto' = r.status === 'pago' ? 'realizado' : 'previsto'
      const valor = Number(r.amount || 0)
      const catId = r.category || ''

      // Transferencia entre contas da propria empresa: registra o caixa, mas nao
      // e' receita nem despesa. Fica fora da DRE por definicao (24/12/2026).
      if (categoriaEhTransferencia(catId, map)) continue

      const g = dreGroupOf(catId, map)

      if (!g) {
        semGrupo[tipo] += valor
        semGrupo.count++
        continue
      }

      if (!porGrupo[g]) porGrupo[g] = emptyBalance()
      porGrupo[g][tipo] += valor

      const nome = map[catId]?.name || 'Sem categoria'
      if (!detalhe[g]) detalhe[g] = {}
      if (!detalhe[g][nome]) detalhe[g][nome] = emptyBalance()
      detalhe[g][nome][tipo] += valor
    }
  }
  push(receivables)
  push(payables)

  type F = 'realizado' | 'previsto'
  const val = (k: string, f: F) => (porGrupo[k] || emptyBalance())[f]

  const receitaBruta = (f: F) => val('receita_bruta', f)
  const deducoes = (f: F) => val('deducao', f)
  const receitaLiquida = (f: F) => receitaBruta(f) - deducoes(f)
  const custos = (f: F) => val('custo_variavel', f)
  const lucroBruto = (f: F) => receitaLiquida(f) - custos(f)
  const despOp = (f: F) => val('despesa_operacional', f)
  const ebitda = (f: F) => lucroBruto(f) - despOp(f)
  const despFin = (f: F) => val('despesa_financeira', f)
  const impostos = (f: F) => val('imposto', f)
  const lucroLiquido = (f: F) => ebitda(f) - despFin(f) - impostos(f)
  const invest = (f: F) => val('investimento', f)
  const financ = (f: F) => val('financiamento', f)

  const lines: DreLine[] = []
  const pushLine = (key: string, label: string, fn: (f: F) => number, strong?: boolean) => {
    lines.push({
      key,
      label,
      realizado: fn('realizado'),
      previsto: fn('previsto'),
      level: 0,
      strong: !!strong,
    })
  }
  const pushDetail = (grupo: string) => {
    const d = detalhe[grupo]
    if (!d) return
    const nomes = Object.keys(d).sort(
      (a, b) => d[b].realizado + d[b].previsto - (d[a].realizado + d[a].previsto),
    )
    for (const nome of nomes) {
      lines.push({
        key: `detalhe:${grupo}:${nome}`,
        label: nome,
        realizado: d[nome].realizado,
        previsto: d[nome].previsto,
        level: 1,
      })
    }
  }

  pushLine('receita_bruta', 'Receita bruta', receitaBruta)
  pushDetail('receita_bruta')
  pushLine('deducoes', '(-) Deduções', deducoes)
  pushDetail('deducao')
  pushLine('receita_liquida', '= Receita líquida', receitaLiquida, true)
  pushLine('custos', '(-) Custos operacionais', custos)
  pushDetail('custo_variavel')
  pushLine('lucro_bruto', '= Lucro bruto', lucroBruto, true)
  pushLine('despesas_operacionais', '(-) Despesas operacionais', despOp)
  pushDetail('despesa_operacional')
  pushLine('ebitda', '= EBITDA', ebitda, true)
  pushLine('despesas_financeiras', '(-) Despesas financeiras', despFin)
  pushDetail('despesa_financeira')
  pushLine('impostos', '(-) Impostos', impostos)
  pushDetail('imposto')
  pushLine('lucro_liquido', '= Lucro líquido', lucroLiquido, true)
  pushLine('investimentos', '(-) Investimentos', invest)
  pushDetail('investimento')
  pushLine('financiamento', 'Financiamento (líquido)', financ)
  pushDetail('financiamento')

  return { lines, semGrupo }
}

/** Linha de cabeçalho da DRE (para os cartões de resumo) */
export function dreHeadline(lines: DreLine[], key: string): DreLine | undefined {
  return lines.find((l) => l.key === key)
}

// ============================================================================
// Fluxo de caixa (regime de caixa: pela data de pagamento)
// ============================================================================

export interface CashMonth {
  key: string
  label: string
  entradas: number
  saidas: number
  liquido: number
  acumulado: number
}

export function buildCashFlow(
  payables: AccountsPayable[],
  receivables: AccountsReceivable[],
  from: string,
  to: string,
): CashMonth[] {
  const meses: string[] = []
  let cur = from
  let guard = 0
  while (cur <= to && guard < 120) {
    meses.push(cur)
    cur = shiftMonth(cur, 1)
    guard++
  }

  const porMes: Record<string, { e: number; s: number }> = {}
  for (const m of meses) porMes[m] = { e: 0, s: 0 }

  for (const r of receivables) {
    if (r.status !== 'pago') continue
    const k = monthKeyOf(r.paid_at)
    if (porMes[k]) porMes[k].e += Number(r.amount || 0)
  }
  for (const p of payables) {
    if (p.status !== 'pago') continue
    const k = monthKeyOf(p.paid_at)
    if (porMes[k]) porMes[k].s += Number(p.amount || 0)
  }

  let acum = 0
  return meses.map((m) => {
    const liq = porMes[m].e - porMes[m].s
    acum += liq
    return {
      key: m,
      label: monthLabel(m),
      entradas: porMes[m].e,
      saidas: porMes[m].s,
      liquido: liq,
      acumulado: acum,
    }
  })
}

// ============================================================================
// Vencimentos (aging) — só os pendentes
// ============================================================================

export interface AgingBucket {
  key: string
  label: string
  receivable: number
  receivableCount: number
  payable: number
  payableCount: number
}

const AGING_DEF = [
  { key: 'vencido', label: 'Vencido', min: -999999, max: -1 },
  { key: 'a_30', label: '0 a 30 dias', min: 0, max: 30 },
  { key: 'a_60', label: '31 a 60 dias', min: 31, max: 60 },
  { key: 'a_90', label: '61 a 90 dias', min: 61, max: 90 },
  { key: 'mais_90', label: 'Mais de 90 dias', min: 91, max: 999999 },
]

export function diasAte(dateStr: string | undefined, today: string): number | null {
  if (!dateStr) return null
  const a = Date.parse(`${String(dateStr).slice(0, 10)}T00:00:00`)
  const b = Date.parse(`${today}T00:00:00`)
  if (isNaN(a) || isNaN(b)) return null
  return Math.round((a - b) / 86400000)
}

export function buildAging(
  payables: AccountsPayable[],
  receivables: AccountsReceivable[],
  today: string,
): AgingBucket[] {
  const buckets: AgingBucket[] = AGING_DEF.map((d) => ({
    key: d.key,
    label: d.label,
    receivable: 0,
    receivableCount: 0,
    payable: 0,
    payableCount: 0,
  }))

  function bucket(d: number | null): AgingBucket | null {
    if (d === null) return null
    for (let i = 0; i < AGING_DEF.length; i++) {
      if (d >= AGING_DEF[i].min && d <= AGING_DEF[i].max) return buckets[i]
    }
    return null
  }

  for (const r of receivables) {
    if (r.status !== 'pendente') continue
    const b = bucket(diasAte(r.due_date, today))
    if (!b) continue
    b.receivable += Number(r.amount || 0)
    b.receivableCount++
  }
  for (const p of payables) {
    if (p.status !== 'pendente') continue
    const b = bucket(diasAte(p.due_date, today))
    if (!b) continue
    b.payable += Number(p.amount || 0)
    b.payableCount++
  }

  return buckets
}

// ============================================================================
// Projeção de caixa 30/60/90
// ============================================================================

export interface ProjectionBucket {
  key: string
  label: string
  receivable: number
  payable: number
  liquido: number
  saldoProjetado: number
}

export function buildProjection(
  payables: AccountsPayable[],
  receivables: AccountsReceivable[],
  today: string,
  saldoAtual: number,
): ProjectionBucket[] {
  const faixas = [
    { key: 'd30', label: 'Próximos 30 dias', min: 0, max: 30 },
    { key: 'd60', label: '31 a 60 dias', min: 31, max: 60 },
    { key: 'd90', label: '61 a 90 dias', min: 61, max: 90 },
  ]

  let saldo = saldoAtual
  return faixas.map((f) => {
    let rec = 0
    let pay = 0
    for (const r of receivables) {
      if (r.status !== 'pendente') continue
      const d = diasAte(r.due_date, today)
      if (d !== null && d >= f.min && d <= f.max) rec += Number(r.amount || 0)
    }
    for (const p of payables) {
      if (p.status !== 'pendente') continue
      const d = diasAte(p.due_date, today)
      if (d !== null && d >= f.min && d <= f.max) pay += Number(p.amount || 0)
    }
    const liq = rec - pay
    saldo += liq
    return {
      key: f.key,
      label: f.label,
      receivable: rec,
      payable: pay,
      liquido: liq,
      saldoProjetado: saldo,
    }
  })
}

// ============================================================================
// Despesas por categoria (folha) dentro do período
// ============================================================================

export interface CategoryTotal {
  id: string
  name: string
  group: string
  realizado: number
  previsto: number
  total: number
}

export function buildCategoryTotals(
  payables: AccountsPayable[],
  cats: FinancialCategory[],
  from: string,
  to: string,
): CategoryTotal[] {
  const map = categoryMap(cats)
  const acc: Record<string, CategoryTotal> = {}

  for (const p of payables) {
    if (!inMonths(p.due_date, from, to)) continue
    if (p.status !== 'pago' && p.status !== 'pendente') continue
    const id = p.category || 'sem_categoria'
    if (categoriaEhTransferencia(id, map)) continue
    if (!acc[id]) {
      const c: any = map[id]
      const grupo = c && c.parent && map[c.parent] ? map[c.parent].name : ''
      acc[id] = {
        id,
        name: (c && c.name) || 'Sem categoria',
        group: grupo,
        realizado: 0,
        previsto: 0,
        total: 0,
      }
    }
    const v = Number(p.amount || 0)
    if (p.status === 'pago') acc[id].realizado += v
    else acc[id].previsto += v
    acc[id].total += v
  }

  return Object.values(acc).sort((a, b) => b.total - a.total)
}

// ============================================================================
// Custo de pessoal (grupo do RH: "Custos com Funcionários")
// ============================================================================

export interface PersonnelResult {
  groupId: string
  groupName: string
  total: { realizado: number; previsto: number }
  byCategory: CategoryTotal[]
  byMonth: { key: string; label: string; realizado: number; previsto: number; total: number }[]
}

export function buildPersonnelCost(
  payables: AccountsPayable[],
  cats: FinancialCategory[],
  from: string,
  to: string,
  groupName = 'Custos com Funcionários',
): PersonnelResult {
  const map = categoryMap(cats)
  const grupo = cats.find((c: any) => c.name === groupName && c.type === 'despesa')
  const groupId = grupo ? grupo.id : ''

  const ids = new Set<string>()
  if (groupId) {
    for (const c of cats) {
      const pai: any = (c as any).parent
      if (pai && pai === groupId) ids.add(c.id)
    }
    ids.add(groupId)
  }

  const acc: Record<string, CategoryTotal> = {}
  const porMes: Record<string, { r: number; p: number }> = {}
  const total = { realizado: 0, previsto: 0 }

  for (const p of payables) {
    if (!inMonths(p.due_date, from, to)) continue
    if (p.status !== 'pago' && p.status !== 'pendente') continue
    const catId = p.category || ''
    if (!catId || !ids.has(catId)) continue
    if (categoriaEhTransferencia(catId, map)) continue
    const v = Number(p.amount || 0)
    const k = monthKeyOf(p.due_date)

    if (!acc[catId]) {
      const c: any = map[catId]
      acc[catId] = {
        id: catId,
        name: (c && c.name) || 'Sem categoria',
        group: groupName,
        realizado: 0,
        previsto: 0,
        total: 0,
      }
    }
    if (p.status === 'pago') {
      acc[catId].realizado += v
      total.realizado += v
    } else {
      acc[catId].previsto += v
      total.previsto += v
    }
    acc[catId].total += v

    if (!porMes[k]) porMes[k] = { r: 0, p: 0 }
    if (p.status === 'pago') porMes[k].r += v
    else porMes[k].p += v
  }

  const byCategory = Object.keys(acc).map((k) => acc[k])
  byCategory.sort((a, b) => b.total - a.total)

  const byMonth = Object.keys(porMes)
    .sort()
    .map((k) => ({
      key: k,
      label: monthLabel(k),
      realizado: porMes[k].r,
      previsto: porMes[k].p,
      total: porMes[k].r + porMes[k].p,
    }))

  return { groupId, groupName, total, byCategory, byMonth }
}

// ============================================================================
// CSV e formatação
// ============================================================================

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows
    .map((r) =>
      r
        .map((v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`)
        .join(';'),
    )
    .join('\n')
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function money(v: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0)
}

export function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`
}
