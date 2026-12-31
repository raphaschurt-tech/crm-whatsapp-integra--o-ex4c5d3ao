import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Search, X, ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export interface NfeFilaFiltersState {
  fornecedor: string
  codigo: string
  descricao: string
  dateMode: 'todos' | 'dia' | 'mes'
  dateDay: string
  dateMonth: string
}

export const emptyNfeFilaFilters: NfeFilaFiltersState = {
  fornecedor: '',
  codigo: '',
  descricao: '',
  dateMode: 'todos',
  dateDay: '',
  dateMonth: '',
}

/** Normaliza texto para comparação: sem acento, minúsculo, espaços aparados. */
export function normalizeFilaText(s: string | undefined | null): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function filaDateParts(iso?: string): { y: number; m: number; d: number } | null {
  if (!iso) return null
  const date = new Date(iso)
  if (isNaN(date.getTime())) return null
  return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() }
}

/** Chave local (yyyy-mm-dd) da data de emissão da nota. */
export function filaDateKey(iso?: string): string {
  const p = filaDateParts(iso)
  return p ? `${p.y}-${pad2(p.m)}-${pad2(p.d)}` : ''
}

/** Chave local (yyyy-mm) da data de emissão da nota. */
export function filaMonthKey(iso?: string): string {
  const p = filaDateParts(iso)
  return p ? `${p.y}-${pad2(p.m)}` : ''
}

export function countActiveNfeFilaFilters(f: NfeFilaFiltersState): number {
  let n = 0
  if (f.fornecedor.trim()) n++
  if (f.codigo.trim()) n++
  if (f.descricao.trim()) n++
  if (f.dateMode === 'dia' && f.dateDay) n++
  if (f.dateMode === 'mes' && f.dateMonth) n++
  return n
}

export function nfeFilaFilterSummary(f: NfeFilaFiltersState): string[] {
  const parts: string[] = []
  if (f.fornecedor.trim()) parts.push(`Fornecedor: ${f.fornecedor.trim()}`)
  if (f.codigo.trim()) parts.push(`Código: ${f.codigo.trim()}`)
  if (f.descricao.trim()) parts.push(`Descrição: ${f.descricao.trim()}`)
  if (f.dateMode === 'dia' && f.dateDay) {
    const [, m, d] = f.dateDay.split('-')
    parts.push(`Dia: ${d}/${m}/${f.dateDay.split('-')[0]}`)
  }
  if (f.dateMode === 'mes' && f.dateMonth) {
    const [y, m] = f.dateMonth.split('-')
    parts.push(`Mês: ${m}/${y}`)
  }
  return parts
}

/** O fornecedor informado casa com o nome do fornecedor da nota (sem acento, contém). */
export function matchesNfeFilaSupplier(
  supplierName: string | undefined,
  f: NfeFilaFiltersState,
): boolean {
  const q = normalizeFilaText(f.fornecedor)
  if (!q) return true
  return normalizeFilaText(supplierName).includes(q)
}

/** O código (cProd) informado casa com o código do fornecedor do item (contém, case-insensitive). */
export function matchesNfeFilaCodigo(
  supplierCode: string | undefined,
  f: NfeFilaFiltersState,
): boolean {
  const q = f.codigo.trim().toLowerCase()
  if (!q) return true
  return String(supplierCode || '')
    .toLowerCase()
    .includes(q)
}

/** A descrição informada casa com a descrição do item (sem acento, contém). */
export function matchesNfeFilaDescricao(
  description: string | undefined,
  f: NfeFilaFiltersState,
): boolean {
  const q = normalizeFilaText(f.descricao)
  if (!q) return true
  return normalizeFilaText(description).includes(q)
}

/** Filtro de data por dia ou mês (data de emissão da nota). */
export function matchesNfeFilaDate(
  issueDateIso: string | undefined,
  f: NfeFilaFiltersState,
): boolean {
  if (f.dateMode === 'todos') return true
  if (f.dateMode === 'dia') {
    if (!f.dateDay) return true
    return filaDateKey(issueDateIso) === f.dateDay
  }
  if (!f.dateMonth) return true
  return filaMonthKey(issueDateIso) === f.dateMonth
}

const MONTHS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
]

/** Lista de meses disponíveis (mais recente primeiro) a partir das datas de emissão das notas. */
export function listAvailableMonths(issueDates: string[]): { value: string; label: string }[] {
  const set = new Set<string>()
  issueDates.forEach((iso) => {
    const key = filaMonthKey(iso)
    if (key) set.add(key)
  })
  return Array.from(set)
    .sort()
    .reverse()
    .map((ym) => {
      const [y, m] = ym.split('-')
      return { value: ym, label: `${MONTHS[Number(m) - 1]} de ${y}` }
    })
}

/** Lista de dias disponíveis (mais recente primeiro) entre as datas de emissão das notas. */
export function listAvailableDays(issueDates: string[]): { value: string; label: string }[] {
  const set = new Set<string>()
  issueDates.forEach((iso) => {
    const key = filaDateKey(iso)
    if (key) set.add(key)
  })
  return Array.from(set)
    .sort()
    .reverse()
    .map((d) => {
      const [y, m, day] = d.split('-')
      return { value: d, label: `${day}/${m}/${y}` }
    })
}

export interface NfeFilaFilterBarProps {
  filters: NfeFilaFiltersState
  onChange: (next: NfeFilaFiltersState) => void
  suppliers: { value: string; label: string }[]
  availableMonths: { value: string; label: string }[]
  availableDays: { value: string; label: string }[]
  /** Rótulos que descrevem o que a barra filtra, ex.: ["notas", "itens sem match"] */
  scopeLabels?: string[]
}

export function NfeFilaFilterBar({
  filters,
  onChange,
  suppliers,
  availableMonths,
  availableDays,
  scopeLabels,
}: NfeFilaFilterBarProps) {
  const set = (patch: Partial<NfeFilaFiltersState>) => onChange({ ...filters, ...patch })
  const activeCount = countActiveNfeFilaFilters(filters)
  const hasAny = activeCount > 0

  const clearDate = () => {
    set({ dateMode: 'todos', dateDay: '', dateMonth: '' })
  }

  const handleDateModeChange = (mode: string) => {
    if (mode === 'dia') {
      set({
        dateMode: 'dia',
        dateDay: filters.dateDay || availableDays[0]?.value || '',
        dateMonth: '',
      })
    } else if (mode === 'mes') {
      set({
        dateMode: 'mes',
        dateMonth: filters.dateMonth || availableMonths[0]?.value || '',
        dateDay: '',
      })
    } else {
      set({ dateMode: 'todos', dateDay: '', dateMonth: '' })
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5">
      <div className="flex flex-wrap items-end gap-2.5">
        <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wide flex items-center gap-1.5 pb-1.5">
          <Search className="h-3.5 w-3.5" />
          Filtros
        </span>

        {/* Fornecedor (com sugestões) */}
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="nfe-fila-filtro-fornecedor" className="text-[10px] text-slate-500">
            Fornecedor
          </Label>
          <input
            id="nfe-fila-filtro-fornecedor"
            type="text"
            list="nfe-fila-fornecedores"
            value={filters.fornecedor}
            onChange={(e) => set({ fornecedor: e.target.value })}
            placeholder="Fornecedor..."
            autoComplete="off"
            className="h-8 w-48 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <datalist id="nfe-fila-fornecedores">
            {suppliers.map((s) => (
              <option key={s.value} value={s.label} />
            ))}
          </datalist>
        </div>

        {/* Código do fornecedor (cProd) */}
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="nfe-fila-filtro-codigo" className="text-[10px] text-slate-500">
            Código
          </Label>
          <Input
            id="nfe-fila-filtro-codigo"
            type="text"
            value={filters.codigo}
            onChange={(e) => set({ codigo: e.target.value })}
            placeholder="Código do item..."
            autoComplete="off"
            className="h-8 w-36 text-xs"
          />
        </div>

        {/* Descrição do item */}
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="nfe-fila-filtro-descricao" className="text-[10px] text-slate-500">
            Descrição
          </Label>
          <Input
            id="nfe-fila-filtro-descricao"
            type="text"
            value={filters.descricao}
            onChange={(e) => set({ descricao: e.target.value })}
            placeholder="Texto da descrição..."
            autoComplete="off"
            className="h-8 w-48 text-xs"
          />
        </div>

        {/* Data: dia ou mês */}
        <div className="flex flex-col gap-0.5">
          <Label className="text-[10px] text-slate-500">Data (emissão)</Label>
          <div className="flex items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2.5 text-xs gap-1 font-medium"
                  aria-label={
                    filters.dateMode === 'dia'
                      ? 'Filtrar por dia'
                      : filters.dateMode === 'mes'
                        ? 'Filtrar por mês'
                        : 'Filtrar por data'
                  }
                >
                  <span>
                    {filters.dateMode === 'dia'
                      ? 'Dia'
                      : filters.dateMode === 'mes'
                        ? 'Mês'
                        : 'Data'}
                  </span>
                  <ChevronDown className="h-3 w-3 opacity-60" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={filters.dateMode}
                  onValueChange={handleDateModeChange}
                >
                  <DropdownMenuRadioItem value="todos">Todos</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dia">Dia</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="mes">Mês</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            {filters.dateMode === 'dia' && (
              <select
                aria-label="Selecionar dia de emissão"
                value={filters.dateDay}
                onChange={(e) => set({ dateDay: e.target.value })}
                className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {availableDays.length === 0 && <option value="">—</option>}
                {availableDays.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            )}

            {filters.dateMode === 'mes' && (
              <select
                aria-label="Selecionar mês de emissão"
                value={filters.dateMonth}
                onChange={(e) => set({ dateMonth: e.target.value })}
                className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {availableMonths.length === 0 && <option value="">—</option>}
                {availableMonths.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}

            {filters.dateMode !== 'todos' && (
              <Button
                variant="ghost"
                size="icon"
                onClick={clearDate}
                className="h-8 w-8 text-slate-400 hover:text-red-600"
                aria-label="Limpar filtro de data"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>

        {hasAny && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onChange({ ...emptyNfeFilaFilters })}
            className="h-8 text-xs text-slate-700 border-slate-300 hover:bg-slate-100 shrink-0"
          >
            <X className="h-3.5 w-3.5" />
            Limpar filtros ({activeCount})
          </Button>
        )}

        {scopeLabels && scopeLabels.length > 0 && !hasAny && (
          <span className="text-[10px] text-slate-500 pb-1.5">
            Aplica-se a: {scopeLabels.join(' e ')}
          </span>
        )}
      </div>

      {hasAny && (
        <div className="flex flex-wrap items-center gap-1.5">
          {nfeFilaFilterSummary(filters).map((part) => (
            <span
              key={part}
              className="text-[10px] font-semibold text-blue-900 bg-blue-100 border border-blue-200 px-2 py-0.5 rounded-full"
            >
              {part}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
