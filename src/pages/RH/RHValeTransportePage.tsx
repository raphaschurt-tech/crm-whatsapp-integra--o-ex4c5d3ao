import { useEffect, useMemo, useState } from 'react'
import {
  Bus,
  RefreshCw,
  Save,
  Search,
  CalendarDays,
  AlertCircle,
  CheckCircle2,
  Users,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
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

// RH → Vale Transporte  (tela com seletor de mês)
//
// PEDIDO (30/11): "uma linha RH, dentro do RH estaria vale transporte, aí eu
// acharia o funcionário lá dentro e colocaria o valor diário dele."
//
// Tela própria, separada de Funcionários — a ficha da pessoa é uma coisa, o
// vale é outra, e ele reclamou com razão de ver o valor misturado na lista.
//
// O valor mora na PESSOA (campos vale_* em `customers`), não numa tabela solta:
// mudou o nome do funcionário, o vale acompanha.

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
  vale_exception_months?: string
}

// Limite de dias da competência, considerando a exceção daquele mês.
// Formato do campo: "2026-12:1,18;2027-01:4,0"  (AAAA-MM:inicio,fim; 0 = até o fim)
// Fora dos meses listados, o mês é contado inteiro — é o certo, porque férias
// são exceção de um mês, não regra do ano.
function limitesDoMes(f: Funcionario, ano: number, mes: number) {
  let inicio = f.vale_start_day || 1
  let fim = f.vale_end_day || 0
  const bruto = f.vale_exception_months || ''
  if (bruto) {
    const chave = `${ano}-${String(mes).padStart(2, '0')}`
    bruto.split(';').forEach((bloco) => {
      const pedaco = bloco.trim()
      if (!pedaco) return
      const par = pedaco.split(':')
      if (par.length !== 2) return
      if (par[0].trim() !== chave) return
      const limites = par[1].split(',')
      const ini = parseInt(limites[0], 10)
      const fmm = parseInt(limites[1], 10)
      if (!isNaN(ini) && ini > 0) inicio = ini
      if (!isNaN(fmm) && fmm > 0) fim = fmm
    })
  }
  return { inicio, fim }
}

interface Feriado {
  id: string
  date: string
  name?: string
  scope?: string
  state?: string
  city?: string
  is_working_day?: boolean
}

// Mesma conta que o servidor faz — mostrada aqui para ele conferir ANTES de o
// lançamento sair, em vez de descobrir o valor depois.
// Conta dia útil do jeito que o SERVIDOR conta: sábado/domingo fora, mais os
// feriados do calendário de São Paulo capital (nacional + municipal de SP/SP +
// estadual de SP), mais as exceções digitadas na pessoa.
//
// Por que assim: antes esta tela só olhava o campo digitado à mão, então ela e
// o lançamento do financeiro podiam mostrar números diferentes para o mesmo
// mês — e ele conferiria pelo número da tela.
function contarDiasUteis(
  ano: number,
  mes: number,
  inicio: number,
  fim: number,
  feriados: string[],
  calendario: Feriado[],
): number {
  const total = new Date(ano, mes, 0).getDate()
  const ultimo = fim > 0 ? Math.min(fim, total) : total
  const doCalendario: string[] = []
  calendario.forEach((f) => {
    if (f.is_working_day) return
    const escopo = f.scope || 'nacional'
    const cidade = (f.city || '').toLowerCase()
    const uf = (f.state || '').toLowerCase()
    let vale = false
    if (escopo === 'nacional') vale = true
    else if (escopo === 'municipal')
      vale = cidade.indexOf('são paulo') !== -1 || cidade.indexOf('sao paulo') !== -1
    else if (escopo === 'estadual') vale = uf === 'sp'
    if (vale && f.date) doCalendario.push(f.date)
  })

  let uteis = 0
  for (let dia = Math.max(1, inicio); dia <= ultimo; dia++) {
    const d = new Date(ano, mes - 1, dia)
    const dow = d.getDay()
    if (dow === 0 || dow === 6) continue
    const iso = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
    if (doCalendario.indexOf(iso) !== -1) continue
    if (feriados.indexOf(iso) !== -1) continue
    uteis++
  }
  return uteis
}

function moeda(v: number): string {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export default function RHValeTransportePage() {
  const navigate = useNavigate()
  const [funcionarios, setFuncionarios] = useState<Funcionario[]>([])
  const [feriados, setFeriados] = useState<Feriado[]>([])
  const [loading, setLoading] = useState(true)
  const [busca, setBusca] = useState('')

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
      console.error('Erro ao carregar vale transporte:', err)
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

  // Qual competência a rotina vai gerar na próxima vez.
  //
  // O problema que isso resolve: em 30/11 o "mês seguinte" é dezembro — mas
  // dezembro JÁ foi gerado hoje. Mostrar dezembro de novo confunde e, pior,
  // mostra um valor que não é o que vai sair. O certo é pular as competências
  // que já têm lançamento e mostrar a próxima de verdade.
  // Competência que a rotina vai gerar na próxima vez.
  //
  // A rotina roda no ÚLTIMO dia do mês e gera o mês seguinte. Então depois do
  // dia 25 o mês seguinte já foi (ou está sendo) gerado — a próxima competência
  // livre é a de depois. Isso resolve sem depender de nenhuma consulta: em
  // 30/11, o certo é mostrar janeiro/2027, não dezembro (que já saiu hoje).
  const competenciaInicial = () => {
    const hoje = new Date()
    const dia = hoje.getDate()
    let mes = hoje.getMonth() + 1 + (dia >= 25 ? 2 : 1)
    let ano = hoje.getFullYear()
    while (mes > 12) {
      mes -= 12
      ano++
    }
    return { ano, mes }
  }

  const [competenciaAlvo, setCompetenciaAlvo] = useState<{ ano: number; mes: number }>(
    competenciaInicial,
  )

  // Seletor de mês (pedido 30/11: "não tem um filtro por mês, só está aparecendo
  // referente mês 01/2027, pode criar um filtro por mês").
  // Vazio = automático (a próxima competência que a rotina vai gerar).
  // Escolhendo um mês, ele para de adivinhar e mostra o que foi pedido.
  const [mesEscolhido, setMesEscolhido] = useState<string>('')

  // competências de vale que já têm lançamento — para o seletor poder avisar
  const [lancados, setLancados] = useState<Set<string>>(new Set())

  // opções do seletor: 12 meses atrás até 24 à frente
  const opcoesMes = useMemo(() => {
    const lista: { chave: string; rotulo: string }[] = []
    const hoje = new Date()
    let ano = hoje.getFullYear()
    let mes = hoje.getMonth() + 1 - 12
    while (mes < 1) {
      mes += 12
      ano--
    }
    for (let i = 0; i < 37; i++) {
      lista.push({
        chave: `${ano}-${String(mes).padStart(2, '0')}`,
        rotulo: `${String(mes).padStart(2, '0')}/${ano}`,
      })
      mes++
      if (mes > 12) {
        mes = 1
        ano++
      }
    }
    return lista
  }, [])

  // o mês que a tela está mostrando: o escolhido, ou o automático
  const competenciaExibida = useMemo(() => {
    if (mesEscolhido) {
      const partes = mesEscolhido.split('-')
      return { ano: Number(partes[0]), mes: Number(partes[1]) }
    }
    return competenciaAlvo
  }, [mesEscolhido, competenciaAlvo])

  useEffect(() => {
    // procura as competências de vale já lançadas e avança até a primeira livre
    const calcular = async () => {
      try {
        // Filtrar só pelo que é seguro no servidor: a comparação `~` em texto
        // com acento não é confiável (foi o que fez a prévia continuar em
        // dezembro). O "vale transporte" é conferido aqui no navegador.
        const lancados = await pb.collection('accounts_payable').getFullList({
          filter: 'origin = "recorrente"',
          fields: 'recurring_competence,description',
        })
        const paraDetectar = new Set<string>()
        const jaLancados = new Set<string>()
        lancados.forEach((l: any) => {
          const desc = String(l.description || '').toLowerCase()
          const ehVale =
            desc.indexOf('vale transporte') !== -1 || desc.indexOf('vale_transporte') !== -1
          if (!ehVale) return
          const c = String(l.recurring_competence || '')
          if (!c) return
          paraDetectar.add(c)
          jaLancados.add(c)
        })
        setLancados(jaLancados)

        // parte da competência inicial e avança até achar uma que ainda não saiu
        let { ano, mes } = competenciaInicial()
        // no máximo 24 meses à frente, para não entrar em laço infinito
        for (let i = 0; i < 24; i++) {
          const chave = `${ano}-${String(mes).padStart(2, '0')}`
          if (!paraDetectar.has(chave)) {
            setCompetenciaAlvo({ ano, mes })
            return
          }
          mes++
          if (mes > 12) {
            mes = 1
            ano++
          }
        }
      } catch (err) {
        console.warn('Não foi possível descobrir a próxima competência:', err)
      }
    }
    calcular()
  }, [])

  const totalMes = useMemo(() => {
    const { ano, mes } = competenciaExibida
    let total = 0
    let pessoas = 0
    funcionarios.forEach((f) => {
      if (!f.vale_active) return
      pessoas++
      const fixo = f.vale_fixed_amount || 0
      if (fixo > 0) {
        total += fixo
        return
      }
      const feriadosDoModelo = (f.vale_holidays || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
      const lim = limitesDoMes(f, ano, mes)
      const dias = contarDiasUteis(ano, mes, lim.inicio, lim.fim, feriadosDoModelo, feriados)
      total += dias * (f.vale_daily_rate || 0)
    })
    return { total, pessoas, mes, ano }
  }, [funcionarios, competenciaExibida, feriados])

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

  const previa = useMemo(() => {
    if (!editando) return null
    const diario = Number(diaDiario.replace(',', '.')) || 0
    const fixo = Number(fixoMensal.replace(',', '.')) || 0
    if (fixo > 0) return { tipo: 'fixo' as const, valor: fixo, dias: 0 }

    const hoje = new Date()
    let mes = hoje.getMonth() + 2
    let ano = hoje.getFullYear()
    if (mes > 12) {
      mes -= 12
      ano++
    }
    const lista = feriadosTexto
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    const dias = contarDiasUteis(ano, mes, Number(inicio) || 1, Number(fim) || 0, lista, feriados)
    return { tipo: 'diario' as const, valor: dias * diario, dias, mes, ano }
  }, [editando, diaDiario, fixoMensal, inicio, fim, feriadosTexto, feriados])

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Bus className="w-5 h-5 text-emerald-600" />
            RH — Vale Transporte
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            O valor de cada funcionário. É daqui que a rotina do dia 31 calcula o pagamento.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      {/* SELETOR DE MÊS (pedido 30/11): antes só aparecia a competência que a
          rotina ia gerar, sem jeito de olhar outro mês. Agora ele escolhe. */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <Label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
            <CalendarDays className="w-3.5 h-3.5 text-emerald-600" />
            Ver o mês
          </Label>
          <select
            value={mesEscolhido}
            onChange={(e) => setMesEscolhido(e.target.value)}
            className="h-8 rounded-md border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="">
              Automático ({String(competenciaAlvo.mes).padStart(2, '0')}/{competenciaAlvo.ano})
            </option>
            {opcoesMes.map((o) => (
              <option key={o.chave} value={o.chave}>
                {o.rotulo}
                {lancados.has(o.chave) ? ' · já lançado' : ''}
              </option>
            ))}
          </select>
          {mesEscolhido && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setMesEscolhido('')}
              className="h-7 text-[11px] text-slate-500"
            >
              Voltar ao automático
            </Button>
          )}
        </div>
        <p className="text-[10px] text-slate-500">
          O automático mostra a próxima competência que a rotina do dia 31 vai gerar (a do mês
          seguinte ao pagamento).
        </p>
      </div>

      {totalMes.pessoas > 0 && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1.5">
              Prévia de {String(totalMes.mes).padStart(2, '0')}/{totalMes.ano}
              {lancados.has(`${totalMes.ano}-${String(totalMes.mes).padStart(2, '0')}`) && (
                <Badge className="text-[9px] px-1.5 py-0 bg-amber-100 text-amber-800 border-amber-200">
                  já lançado
                </Badge>
              )}
            </p>
            <p className="text-xl font-extrabold text-emerald-900">{moeda(totalMes.total)}</p>
          </div>
          <p className="text-[11px] text-emerald-800">
            {totalMes.pessoas} funcionário(s) com vale. O lançamento é gerado pela rotina do dia 31.
          </p>
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
        <Input
          placeholder="Achar o funcionário por nome ou telefone..."
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="pl-9"
        />
      </div>

      {loading ? (
        <div className="p-10 text-center text-sm text-slate-500">Carregando...</div>
      ) : filtrados.length === 0 ? (
        <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-2">
          <Users className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">Nenhum funcionário</p>
          <p className="text-xs text-slate-400">
            Cadastre o papel de funcionário na pessoa e ela aparece aqui.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {filtrados.map((f) => {
            const porDia = (f.vale_daily_rate || 0) > 0
            const fixo = (f.vale_fixed_amount || 0) > 0
            const feriadosDoModelo = (f.vale_holidays || '')
              .split(';')
              .map((s) => s.trim())
              .filter(Boolean)
            const m = competenciaExibida.mes
            const a = competenciaExibida.ano
            const limLinha = limitesDoMes(f, a, m)
            const dias = porDia
              ? contarDiasUteis(a, m, limLinha.inicio, limLinha.fim, feriadosDoModelo, feriados)
              : 0
            const valorMes = fixo ? f.vale_fixed_amount || 0 : dias * (f.vale_daily_rate || 0)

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
                    {f.vale_active ? (
                      <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-800 border-emerald-200">
                        <Bus className="w-3 h-3 mr-1 inline" />
                        Ativo
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-slate-500">
                        Sem vale
                      </Badge>
                    )}
                  </div>

                  {f.vale_active && (porDia || fixo) ? (
                    <div className="mt-1 text-[11px] text-slate-600">
                      {porDia && (
                        <span>
                          {moeda(f.vale_daily_rate || 0)} por dia útil · {dias} dias em{' '}
                          {String(m).padStart(2, '0')}/{a} ={' '}
                          <strong className="text-slate-800">{moeda(valorMes)}</strong>
                        </span>
                      )}
                      {fixo && <span>{moeda(f.vale_fixed_amount || 0)} fixo por mês</span>}
                      {Boolean((f.vale_start_day || 0) > 1) && (
                        <span> · começa no dia {f.vale_start_day}</span>
                      )}
                      {Boolean((f.vale_end_day || 0) > 0) && (
                        <span> · até o dia {f.vale_end_day}</span>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-400 mt-1">Nenhum valor configurado</p>
                  )}
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => abrirEdicao(f)}
                  className="shrink-0"
                >
                  <Bus className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
                  Editar
                </Button>
              </div>
            )
          })}
        </div>
      )}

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
                placeholder="2027-01-25"
              />
              <p className="text-[10px] text-slate-400 mt-0.5">
                Formato AAAA-MM-DD, separados por ponto e vírgula
              </p>
            </div>

            {feriados.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-2">
                <p className="text-[10px] font-semibold text-slate-600 flex items-center gap-1 mb-1">
                  <CalendarDays className="w-3 h-3" />
                  Clique para incluir um feriado cadastrado
                </p>
                <div className="flex flex-wrap gap-1">
                  {feriados.slice(0, 10).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        const atual = feriadosTexto.trim()
                        if (atual.indexOf(f.date) !== -1) return
                        setFeriadosTexto(atual ? `${atual};${f.date}` : f.date)
                      }}
                      className="text-[10px] bg-white border border-slate-200 rounded px-1.5 py-0.5 hover:border-emerald-300 hover:bg-emerald-50"
                      title={f.name || ''}
                    >
                      {f.date}
                      {f.name ? ` · ${f.name}` : ''}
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
                      ({previa.dias} dias úteis, {String(previa.mes).padStart(2, '0')}/{previa.ano})
                    </span>
                  </p>
                )}
              </div>
            )}

            <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-[11px] text-amber-800 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                A prévia é para conferir. O lançamento no financeiro continua saindo pela rotina do
                dia 31, com esta mesma conta.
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
