import { useEffect, useMemo, useState } from 'react'
import {
  Users,
  Bus,
  RefreshCw,
  Save,
  Search,
  CalendarDays,
  AlertCircle,
  CheckCircle2,
  UserPlus,
} from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'

// RH — funcionários e vale transporte.
//
// PEDIDO (30/11): "o funcionário é um cadastro, que pode ser cliente, fornecedor
// ou funcionário. Ou os três. Se ele tiver como funcionário, aparece no RH."
//
// Por isso esta tela NÃO cria cadastro próprio: ela lista as pessoas que têm o
// papel 'funcionario' em `customers`. O mesmo Kennedy que é cliente aparece
// aqui também — um registro só, dois lugares de leitura.

interface Funcionario {
  id: string
  name: string
  contact_name?: string
  phone?: string
  roles?: string[]
  is_internal?: boolean
  internal_role?: string
  vale_active?: boolean
  vale_daily_rate?: number
  vale_fixed_amount?: number
  vale_start_day?: number
  vale_end_day?: number
  vale_holidays?: string
  hire_date?: string
  cpf?: string
}

interface Feriado {
  id: string
  date: string
  name?: string
  city?: string
}

// Conta dias úteis de um mês, respeitando janela de dias e feriados.
// É a MESMA conta que o servidor faz — mostrada aqui para ele conferir antes
// de gerar o lançamento, em vez de descobrir o valor depois.
function contarDiasUteis(
  ano: number,
  mes: number,
  inicio: number,
  fim: number,
  feriados: string[],
): number {
  const total = new Date(ano, mes, 0).getDate()
  const ultimo = fim > 0 ? Math.min(fim, total) : total
  let uteis = 0
  for (let dia = Math.max(1, inicio); dia <= ultimo; dia++) {
    const d = new Date(ano, mes - 1, dia)
    const dow = d.getDay()
    if (dow === 0 || dow === 6) continue
    const iso = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
    if (feriados.indexOf(iso) !== -1) continue
    uteis++
  }
  return uteis
}

function moeda(v: number): string {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export default function RHFuncionariosPage() {
  const [funcionarios, setFuncionarios] = useState<Funcionario[]>([])
  const [feriados, setFeriados] = useState<Feriado[]>([])
  const [loading, setLoading] = useState(true)
  const [busca, setBusca] = useState('')

  // edição
  const [editando, setEditando] = useState<Funcionario | null>(null)
  const [salvando, setSalvando] = useState(false)
  const [diaDiario, setDiaDiario] = useState('')
  const [fixoMensal, setFixoMensal] = useState('')
  const [inicio, setInicio] = useState('')
  const [fim, setFim] = useState('')
  const [feriadosTexto, setFeriadosTexto] = useState('')
  const [ativo, setAtivo] = useState(false)

  const carregar = async () => {
    setLoading(true)
    try {
      const [pessoas, listaFeriados] = await Promise.all([
        pb.collection<Funcionario>('customers').getFullList({
          filter: 'roles ~ "funcionario" || is_internal = true',
          sort: 'name',
        }),
        pb
          .collection<Feriado>('holidays')
          .getFullList({ sort: 'date' })
          .catch(() => []),
      ])
      setFuncionarios(pessoas)
      setFeriados(listaFeriados as Feriado[])
    } catch (err: any) {
      console.error('Erro ao carregar RH:', err)
      toast({
        title: 'Erro ao carregar',
        description: err?.message || 'Falha ao buscar os funcionários.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [])

  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase()
    if (!q) return funcionarios
    return funcionarios.filter(
      (f) =>
        (f.name || '').toLowerCase().includes(q) ||
        (f.contact_name || '').toLowerCase().includes(q) ||
        (f.phone || '').includes(q.replace(/\D/g, '')),
    )
  }, [funcionarios, busca])

  const abrirEdicao = (f: Funcionario) => {
    setEditando(f)
    setDiaDiario(f.vale_daily_rate ? String(f.vale_daily_rate) : '')
    setFixoMensal(f.vale_fixed_amount ? String(f.vale_fixed_amount) : '')
    setInicio(f.vale_start_day ? String(f.vale_start_day) : '1')
    setFim(f.vale_end_day ? String(f.vale_end_day) : '0')
    setFeriadosTexto(f.vale_holidays || '')
    setAtivo(Boolean(f.vale_active))
  }

  const salvar = async () => {
    if (!editando) return
    setSalvando(true)
    try {
      await pb.collection('customers').update(editando.id, {
        vale_active: ativo,
        vale_daily_rate: Number(diaDiario.replace(',', '.')) || 0,
        vale_fixed_amount: Number(fixoMensal.replace(',', '.')) || 0,
        vale_start_day: Number(inicio) || 1,
        vale_end_day: Number(fim) || 0,
        vale_holidays: feriadosTexto.trim(),
      })
      toast({ title: 'Vale atualizado', description: `Dados de ${editando.name} salvos.` })
      setEditando(null)
      carregar()
    } catch (err: any) {
      toast({
        title: 'Não foi possível salvar',
        description: err?.message || 'Falha ao gravar.',
        variant: 'destructive',
      })
    } finally {
      setSalvando(false)
    }
  }

  // prévia do próximo mês para quem é por dia útil
  const previa = useMemo(() => {
    if (!editando) return null
    const diario = Number(diaDiario.replace(',', '.')) || 0
    const fixo = Number(fixoMensal.replace(',', '.')) || 0
    if (fixo > 0) return { tipo: 'fixo', valor: fixo, dias: 0 }

    const hoje = new Date()
    let ano = hoje.getFullYear()
    let mes = hoje.getMonth() + 2 // mês seguinte (getMonth é 0-based)
    if (mes > 12) {
      mes = 1
      ano++
    }
    const listaFeriados = feriadosTexto
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    const dias = contarDiasUteis(ano, mes, Number(inicio) || 1, Number(fim) || 0, listaFeriados)
    return { tipo: 'diario', valor: dias * diario, dias, mes, ano }
  }, [editando, diaDiario, fixoMensal, inicio, fim, feriadosTexto])

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-600" />
            RH — Funcionários
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Quem tem o papel de funcionário no cadastro aparece aqui. O mesmo registro que é
            cliente.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
        <Input
          placeholder="Buscar funcionário por nome ou telefone..."
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="pl-9"
        />
      </div>

      {loading ? (
        <div className="p-10 text-center text-sm text-slate-500">Carregando...</div>
      ) : filtrados.length === 0 ? (
        <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-2">
          <UserPlus className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">Nenhum funcionário encontrado</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Para alguém aparecer aqui, o cadastro dele precisa ter o papel{' '}
            <strong>funcionário</strong> — no mesmo registro que já é cliente ou fornecedor.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {filtrados.map((f) => {
            const temVale = Boolean(f.vale_active)
            const porDia = (f.vale_daily_rate || 0) > 0
            const fixo = (f.vale_fixed_amount || 0) > 0
            return (
              <div
                key={f.id}
                className="p-3.5 flex items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-900 text-sm">
                      {f.contact_name || f.name}
                    </span>
                    {f.internal_role && (
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 bg-slate-50">
                        {f.internal_role}
                      </Badge>
                    )}
                    {temVale ? (
                      <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-800 border-emerald-200">
                        <Bus className="w-3 h-3 mr-1 inline" />
                        Vale ativo
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-slate-500">
                        Sem vale
                      </Badge>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">{f.phone || '—'}</p>
                  {temVale && (porDia || fixo) && (
                    <p className="text-[11px] text-slate-600 mt-1">
                      {porDia && (
                        <>
                          R$ {(f.vale_daily_rate || 0).toFixed(2).replace('.', ',')} por dia útil
                          {/* Cuidado: `x && <jsx>` devolve 0 quando x é 0, e o React
                              imprime "0" na tela — era isso que escrevia "dia 40".
                              Boolean() explícito resolve. */}
                          {Boolean((f.vale_start_day || 0) > 1) && (
                            <> · começa no dia {f.vale_start_day}</>
                          )}
                          {Boolean((f.vale_end_day || 0) > 0) && <> · até o dia {f.vale_end_day}</>}
                        </>
                      )}
                      {fixo && (
                        <>R$ {(f.vale_fixed_amount || 0).toFixed(2).replace('.', ',')} fixo/mês</>
                      )}
                    </p>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => abrirEdicao(f)}
                  className="shrink-0"
                >
                  <Bus className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
                  Vale transporte
                </Button>
              </div>
            )
          })}
        </div>
      )}

      {/* Modal de edição do vale */}
      <Dialog open={Boolean(editando)} onOpenChange={(o) => !o && setEditando(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bus className="w-5 h-5 text-emerald-600" />
              Vale transporte — {editando?.contact_name || editando?.name}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={ativo}
                onChange={(e) => setAtivo(e.target.checked)}
                className="w-4 h-4 accent-emerald-600"
              />
              <span className="font-semibold text-slate-800">Este funcionário recebe vale</span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold">Valor por dia útil (R$)</Label>
                <Input
                  value={diaDiario}
                  onChange={(e) => setDiaDiario(e.target.value)}
                  placeholder="28,20"
                  className="mt-1"
                />
                <p className="text-[10px] text-slate-400 mt-0.5">Deixe vazio se for valor fixo</p>
              </div>
              <div>
                <Label className="text-xs font-semibold">Valor fixo mensal (R$)</Label>
                <Input
                  value={fixoMensal}
                  onChange={(e) => setFixoMensal(e.target.value)}
                  placeholder="300,00"
                  className="mt-1"
                />
                <p className="text-[10px] text-slate-400 mt-0.5">Ignora a conta por dia</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold">Começa no dia</Label>
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={inicio}
                  onChange={(e) => setInicio(e.target.value)}
                  className="mt-1"
                />
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Ex.: 4 em janeiro (volta das férias)
                </p>
              </div>
              <div>
                <Label className="text-xs font-semibold">Termina no dia</Label>
                <Input
                  type="number"
                  min={0}
                  max={31}
                  value={fim}
                  onChange={(e) => setFim(e.target.value)}
                  className="mt-1"
                />
                <p className="text-[10px] text-slate-400 mt-0.5">0 = até o fim do mês</p>
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold">Feriados que NÃO se paga</Label>
              <Textarea
                value={feriadosTexto}
                onChange={(e) => setFeriadosTexto(e.target.value)}
                rows={2}
                className="mt-1 text-xs font-mono"
                placeholder="2027-01-25;2027-02-08"
              />
              <p className="text-[10px] text-slate-400 mt-0.5">
                Formato AAAA-MM-DD, separados por ponto e vírgula
              </p>
            </div>

            {feriados.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-2">
                <p className="text-[10px] font-semibold text-slate-600 flex items-center gap-1 mb-1">
                  <CalendarDays className="w-3 h-3" />
                  Feriados cadastrados no CRM
                </p>
                <div className="flex flex-wrap gap-1">
                  {feriados.slice(0, 8).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        const atual = feriadosTexto.trim()
                        if (atual.indexOf(f.date) !== -1) return
                        setFeriadosTexto(atual ? `${atual};${f.date}` : f.date)
                      }}
                      className="text-[10px] bg-white border border-slate-200 rounded px-1.5 py-0.5 hover:border-emerald-300 hover:bg-emerald-50"
                      title={`Adicionar ${f.name || ''}`}
                    >
                      {f.date} {f.name ? `· ${f.name}` : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {previa && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                <p className="text-[11px] text-emerald-800 font-semibold flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  Prévia do mês seguinte
                </p>
                {previa.tipo === 'fixo' ? (
                  <p className="text-sm font-extrabold text-emerald-900 mt-0.5">
                    {moeda(previa.valor)} (fixo)
                  </p>
                ) : (
                  <p className="text-sm font-extrabold text-emerald-900 mt-0.5">
                    {moeda(previa.valor)}{' '}
                    <span className="text-[11px] font-normal">
                      ({previa.dias} dias úteis, {previa.mes}/{previa.ano})
                    </span>
                  </p>
                )}
              </div>
            )}

            <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-[11px] text-amber-800 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                A prévia é para você conferir. O lançamento no financeiro continua sendo gerado pela
                rotina do dia 31, com esta mesma conta.
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditando(null)} disabled={salvando}>
              Cancelar
            </Button>
            <Button
              onClick={salvar}
              disabled={salvando}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Save className="w-4 h-4 mr-1.5" />
              {salvando ? 'Salvando...' : 'Salvar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
