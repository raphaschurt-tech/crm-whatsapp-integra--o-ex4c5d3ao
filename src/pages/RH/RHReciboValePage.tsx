import { useEffect, useMemo, useState } from 'react'
import { FileText, Printer, RefreshCw, Users, AlertCircle, CheckCircle2, Bus } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'

// RH → Recibo do vale transporte
//
// PEDIDO (30/11): "tem como criar um recibo para os funcionários assinarem, mas
// tem que ser com nome certo, não como está salvo no WhatsApp que está abreviado
// e com referência que não pode ir para o nome do recibo."
//
// O "Rpa" no fim dos nomes é MARCA DE CONTROLE de quem é funcionário, não é
// sobrenome. Ele viu isso no "Kennedy Rpa" e está certo: "Kennedy Rpa" não é
// nome de gente em documento. O recibo usa o nome do DOCUMENTO (padrão de nome
// de NF/OS da RPA) e o CPF dele — por isso a tela avisa quando falta dado, em
// vez de imprimir um recibo que ele teria vergonha de dar.
//
// Este recibo NÃO é a lei: o que vale como comprovante legal de vale transporte
// é a assinatura na folha de pagamento. O recibo é o controle dele.

interface Funcionario {
  id: string
  name: string
  contact_name?: string
  phone?: string
  cpf?: string
  hire_date?: string
  roles?: string[]
  is_internal?: boolean
  internal_role?: string
  vale_active?: boolean
  vale_daily_rate?: number
  vale_fixed_amount?: number
  vale_exception_months?: string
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

const DIAS = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
]
const MESES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
]

function moeda(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

// "49809170890" -> "498.091.708-90"
function formataCpf(cpf?: string) {
  const d = (cpf || '').replace(/\D/g, '')
  if (d.length !== 11) return cpf || ''
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`
}

// Nome de gente, não apelido de WhatsApp nem marca de controle.
// Tira o "Rpa" que eu mesmo usei como etiqueta para marcar funcionário.
function nomeDoRecibo(nome: string) {
  let n = String(nome || '').trim()
  n = n.replace(/\s*[-–—]\s*rpa\s*$/i, '')
  n = n.replace(/\s+rpa\s*$/i, '')
  n = n.replace(/\s*\(rpa\)\s*$/i, '')
  n = n.replace(/\s+/g, ' ').trim()
  // nome todo em maiúsculas vira capitalizado — recibo não é grito
  if (n === n.toUpperCase() && n.length > 3) {
    n = n
      .toLowerCase()
      .split(' ')
      .map((p) => (p.length > 2 ? p.charAt(0).toUpperCase() + p.slice(1) : p))
      .join(' ')
  }
  return n
}

function contarDiasUteis(
  ano: number,
  mes: number,
  inicio: number,
  fim: number,
  feriados: Feriado[],
  extras: string[],
): number {
  const total = new Date(ano, mes, 0).getDate()
  const ultimo = fim > 0 ? Math.min(fim, total) : total
  const doCalendario: string[] = []
  feriados.forEach((f) => {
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
  let n = 0
  for (let dia = Math.max(1, inicio); dia <= ultimo; dia++) {
    const d = new Date(ano, mes - 1, dia)
    if (d.getDay() === 0 || d.getDay() === 6) continue
    const iso = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
    if (doCalendario.indexOf(iso) !== -1) continue
    if (extras.indexOf(iso) !== -1) continue
    n++
  }
  return n
}

function limitesDoMes(f: Funcionario, ano: number, mes: number) {
  let inicio = 1
  let fim = 0
  const bruto = f.vale_exception_months || ''
  if (bruto) {
    const chave = `${ano}-${String(mes).padStart(2, '0')}`
    bruto.split(';').forEach((b) => {
      const p = b.trim()
      if (!p) return
      const par = p.split(':')
      if (par.length !== 2) return
      if (par[0].trim() !== chave) return
      const l = par[1].split(',')
      const ini = parseInt(l[0], 10)
      const fmm = parseInt(l[1], 10)
      if (!isNaN(ini) && ini > 0) inicio = ini
      if (!isNaN(fmm) && fmm > 0) fim = fmm
    })
  }
  return { inicio, fim }
}

export default function RHReciboValePage() {
  const navigate = useNavigate()
  const [funcionarios, setFuncionarios] = useState<Funcionario[]>([])
  const [feriados, setFeriados] = useState<Feriado[]>([])
  const [loading, setLoading] = useState(true)
  const [competencia, setCompetencia] = useState('')
  const [reciboAberto, setReciboAberto] = useState<Funcionario | null>(null)
  const [nomeLocal, setNomeLocal] = useState('')
  const [cpfLocal, setCpfLocal] = useState('')
  const [salvando, setSalvando] = useState(false)

  const carregar = async () => {
    setLoading(true)
    try {
      const [pessoas, fer] = await Promise.all([
        pb.collection<Funcionario>('customers').getFullList({
          filter: 'roles ~ "funcionario" || is_internal = true',
          sort: 'name',
        }),
        pb
          .collection<Feriado>('holidays')
          .getFullList({ sort: 'date' })
          .catch(() => []),
      ])
      setFuncionarios(pessoas.filter((p) => p.vale_active))
      setFeriados(fer as Feriado[])
    } catch (err: any) {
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

  // a competência do dinheiro: mês seguinte ao fechamento
  const opcoes = useMemo(() => {
    const lista: { chave: string; rotulo: string }[] = []
    const hoje = new Date()
    let ano = hoje.getFullYear()
    let mes = hoje.getMonth() + 1
    for (let i = 0; i < 24; i++) {
      lista.push({
        chave: `${ano}-${String(mes).padStart(2, '0')}`,
        rotulo: `${MESES[mes - 1]}/${ano}`,
      })
      mes++
      if (mes > 12) {
        mes = 1
        ano++
      }
    }
    return lista
  }, [])

  useEffect(() => {
    if (!competencia && opcoes.length > 0) {
      // próximo mês é o padrão (é o que costuma ser pago)
      setCompetencia(opcoes[1]?.chave || opcoes[0].chave)
    }
  }, [opcoes, competencia])

  const dados = useMemo(() => {
    if (!competencia) return null
    const partes = competencia.split('-')
    const ano = Number(partes[0])
    const mes = Number(partes[1])

    return funcionarios.map((f) => {
      const lim = limitesDoMes(f, ano, mes)
      const extras = (f.vale_exception_months || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .filter((s) => s.indexOf(competencia) === 0)
        .map((s) => s.split(':')[0])
        .filter(Boolean)

      const fixo = f.vale_fixed_amount || 0
      let valor = 0
      let dias = 0
      if (fixo > 0) {
        valor = fixo
      } else {
        dias = contarDiasUteis(ano, mes, lim.inicio, lim.fim, feriados, extras)
        valor = dias * (f.vale_daily_rate || 0)
      }

      const nome = nomeDoRecibo(f.name)
      const faltando: string[] = []
      if (!f.cpf || f.cpf.replace(/\D/g, '').length !== 11) faltando.push('CPF')
      if (/\brpa\b/i.test(nome) || nome.split(' ').length < 2) faltando.push('nome completo')
      if (!f.hire_date) faltando.push('data de admissão')

      return { f, ano, mes, dias, valor, nome, faltando }
    })
  }, [funcionarios, feriados, competencia])

  const total = useMemo(() => (dados || []).reduce((s, d) => s + d.valor, 0), [dados])

  const abrirRecibo = (f: Funcionario) => {
    setReciboAberto(f)
    setNomeLocal(nomeDoRecibo(f.name))
    setCpfLocal(formataCpf(f.cpf))
  }

  const salvarDadosPessoa = async () => {
    if (!reciboAberto) return
    setSalvando(true)
    try {
      await pb.collection('customers').update(reciboAberto.id, {
        name: nomeLocal.trim(),
        cpf: cpfLocal.replace(/\D/g, ''),
      })
      toast({
        title: 'Dados salvos',
        description: `Nome e CPF de ${nomeLocal} gravados no cadastro.`,
      })
      setReciboAberto(null)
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

  // O recibo em HTML puro, em página A4. Usa window.print() — a impressão
  // automática sem o usuário clicar não é possível a partir do navegador; ver
  // aviso na tela.
  const imprimir = (f: Funcionario) => {
    const linha = (dados || []).find((d) => d.f.id === f.id)
    if (!linha) return
    const hoje = new Date()
    const diaHoje = hoje.getDate()
    const mesHoje = MESES[hoje.getMonth()]
    const anoHoje = hoje.getFullYear()

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<title>Recibo - ${linha.nome}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; font-size: 12pt; color: #111; }
  .topo { display: flex; justify-content: space-between; align-items: flex-start;
          border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 22px; }
  .empresa { font-size: 13pt; font-weight: bold; letter-spacing: .5px; }
  .empresa small { display: block; font-weight: normal; font-size: 9pt; letter-spacing: 0; color: #444; margin-top: 2px; }
  .doc { font-size: 9pt; text-align: right; color: #444; }
  h1 { font-size: 14pt; text-align: center; letter-spacing: 2px; margin: 0 0 22px; text-transform: uppercase; }
  .corpo { line-height: 1.9; text-align: justify; }
  .campo { border-bottom: 1px solid #111; padding: 0 4px; font-weight: bold; }
  table { width: 100%; border-collapse: collapse; margin: 20px 0; font-size: 10.5pt; }
  th, td { border: 1px solid #666; padding: 7px 9px; text-align: left; }
  th { background: #f0f0f0; font-size: 9.5pt; text-transform: uppercase; letter-spacing: .5px; }
  td.num, th.num { text-align: right; }
  .total td { font-weight: bold; background: #f7f7f7; }
  .assinatura { margin-top: 46px; text-align: center; page-break-inside: avoid; }
  .linha-ass { border-top: 1px solid #111; width: 78%; margin: 0 auto; padding-top: 6px; font-size: 10pt; }
  .obs { margin-top: 26px; font-size: 8.5pt; color: #555; line-height: 1.5; border-top: 1px dotted #999; padding-top: 8px; }
  .alerta { background:#fff4e5; border:1px solid #e0a030; padding:10px; font-size:9.5pt; margin-bottom:16px; }
  @media print { .alerta { display: none; } body { margin: 0; } }
</style></head><body>
${
  linha.faltando.length
    ? `<div class="alerta"><strong>ATENÇÃO — não imprimir para assinar:</strong> falta ${linha.faltando.join(
        ', ',
      )} no cadastro.</div>`
    : ''
}
<div class="topo">
  <div class="empresa">RPA AUTO PEÇAS<small>Recibo de vale transporte</small></div>
  <div class="doc">
    Emissão: ${String(diaHoje).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}/${anoHoje}<br>
    Competência: ${String(linha.mes).padStart(2, '0')}/${linha.ano}
  </div>
</div>

<h1>Recibo de Vale Transporte</h1>

<div class="corpo">
  Declaro que recebi da empresa <strong>RPA AUTO PEÇAS</strong> a importância de
  <span class="campo">${moeda(linha.valor)}</span>
  (${valorPorExtenso(linha.valor)}), referente ao <strong>vale transporte</strong> do mês de
  <span class="campo">${MESES[linha.mes - 1]} de ${linha.ano}</span>,
  correspondente a <span class="campo">${linha.dias || '—'} dia(s) útil(eis)</span>
  ${linha.dias ? `a <span class="campo">${moeda(linha.f.vale_daily_rate || 0)}</span> por dia` : ''}.
</div>

<table>
  <tr><th>Funcionário</th><td>${linha.nome}</td></tr>
  <tr><th style="width:130px">CPF</th><td>${formataCpf(linha.f.cpf) || '<em>não informado</em>'}</td></tr>
  <tr><th>Função</th><td>${linha.f.internal_role || '—'}</td></tr>
  <tr><th>Competência</th><td>${MESES[linha.mes - 1]} de ${linha.ano}</td></tr>
  ${
    linha.dias
      ? `<tr><th>Dias úteis</th><td>${linha.dias}</td></tr>
         <tr><th>Valor por dia</th><td>${moeda(linha.f.vale_daily_rate || 0)}</td></tr>`
      : `<tr><th>Modalidade</th><td>Valor fixo mensal</td></tr>`
  }
  <tr class="total"><th>TOTAL RECEBIDO</th><td class="num">${moeda(linha.valor)}</td></tr>
</table>

<div class="corpo" style="font-size:10.5pt">
  Declaro ainda que os valores acima se destinam exclusivamente ao custeio do transporte
  entre a minha residência e o local de trabalho, nos termos da Lei nº 7.418/1985.
</div>

<div class="assinatura">
  <div class="linha-ass">
    ${linha.nome}<br>
    CPF ${formataCpf(linha.f.cpf) || '—'} — Funcionário
  </div>
</div>

<div class="assinatura" style="margin-top:34px">
  <div class="linha-ass">
    RPA AUTO PEÇAS<br>
    Responsável
  </div>
</div>

<div class="obs">
  Este recibo é controle interno da empresa. Documento emitido pelo CRM da RPA Auto Peças
  em ${String(diaHoje).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}/${anoHoje}.
</div>
</body></html>`

    const janela = window.open('', '_blank')
    if (!janela) {
      toast({
        title: 'Bloqueador de janela',
        description: 'O navegador bloqueou a janela de impressão. Permita pop-ups para este site.',
        variant: 'destructive',
      })
      return
    }
    janela.document.write(html)
    janela.document.close()
    janela.focus()
    setTimeout(() => janela.print(), 350)
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FileText className="w-5 h-5 text-emerald-600" />
            RH — Recibo do Vale Transporte
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Recibo para o funcionário assinar. Usa o nome do documento e o CPF, não o apelido do
            WhatsApp.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center gap-2 flex-wrap">
        <Label className="text-xs font-semibold text-slate-700">Competência</Label>
        <select
          value={competencia}
          onChange={(e) => setCompetencia(e.target.value)}
          className="h-8 rounded-md border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-800"
        >
          {opcoes.map((o) => (
            <option key={o.chave} value={o.chave}>
              {o.rotulo}
            </option>
          ))}
        </select>
        {dados && dados.length > 0 && (
          <span className="text-[11px] text-slate-600 ml-auto">
            Total do mês: <strong className="text-slate-900">{moeda(total)}</strong>
          </span>
        )}
      </div>

      <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div className="text-[11px] text-amber-900 leading-relaxed">
          <strong>Impressão:</strong> ao clicar em Imprimir, o navegador abre a janela de impressão
          e você confirma. Um site não consegue mandar para a impressora sem esse clique — é
          proteção do navegador, não limite do CRM. Na janela, escolha a impressora comum (não a
          Argox de etiquetas) e desmarque cabeçalho/rodapé.
        </div>
      </div>

      {loading ? (
        <div className="p-10 text-center text-sm text-slate-500">Carregando...</div>
      ) : !dados || dados.length === 0 ? (
        <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-2">
          <Users className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">Nenhum funcionário com vale ativo</p>
          <p className="text-xs text-slate-400">
            Configure o vale em{' '}
            <button
              onClick={() => navigate('/rh/vale-transporte')}
              className="text-emerald-700 font-semibold hover:underline"
            >
              RH → Vale Transporte
            </button>
            .
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {dados.map((d) => (
            <div key={d.f.id} className="p-3.5 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-slate-900 text-sm">{d.nome}</span>
                  {d.faltando.length === 0 ? (
                    <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-800 border-emerald-200">
                      <CheckCircle2 className="w-3 h-3 mr-1 inline" />
                      completo
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 bg-amber-50 text-amber-800 border-amber-300"
                    >
                      falta {d.faltando.join(', ')}
                    </Badge>
                  )}
                </div>
                <p className="text-[11px] text-slate-600 mt-1">
                  {d.dias > 0
                    ? `${d.dias} dias úteis × ${moeda(d.f.vale_daily_rate || 0)}`
                    : 'valor fixo'}{' '}
                  = <strong className="text-slate-900">{moeda(d.valor)}</strong>
                  {d.f.cpf ? ` · CPF ${formataCpf(d.f.cpf)}` : ''}
                </p>
              </div>
              <div className="flex gap-2 shrink-0">
                {d.faltando.length > 0 && (
                  <Button variant="outline" size="sm" onClick={() => abrirRecibo(d.f)}>
                    Completar
                  </Button>
                )}
                <Button
                  size="sm"
                  onClick={() => imprimir(d.f)}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <Printer className="w-3.5 h-3.5 mr-1.5" />
                  Imprimir
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog open={Boolean(reciboAberto)} onOpenChange={(o) => !o && setReciboAberto(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="w-5 h-5 text-emerald-600" />
              Dados para o recibo
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs font-semibold">Nome completo (como no documento)</Label>
              <Input
                value={nomeLocal}
                onChange={(e) => setNomeLocal(e.target.value)}
                className="mt-1"
                placeholder="Nome e sobrenome, sem abreviação"
              />
              <p className="text-[10px] text-slate-400 mt-0.5">
                Sem "Rpa" e sem apelido de WhatsApp
              </p>
            </div>
            <div>
              <Label className="text-xs font-semibold">CPF</Label>
              <Input
                value={cpfLocal}
                onChange={(e) => setCpfLocal(e.target.value)}
                className="mt-1"
                placeholder="000.000.000-00"
              />
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 text-[11px] text-slate-600">
              Isso grava no cadastro da pessoa, então o recibo e a nota fiscal passam a usar o nome
              certo.
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReciboAberto(null)} disabled={salvando}>
              Cancelar
            </Button>
            <Button
              onClick={salvarDadosPessoa}
              disabled={salvando}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {salvando ? 'Salvando...' : 'Salvar no cadastro'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// Valor por extenso — recibo com número solto parece rascunho.
function valorPorExtenso(v: number): string {
  const unidades = [
    '',
    'um',
    'dois',
    'três',
    'quatro',
    'cinco',
    'seis',
    'sete',
    'oito',
    'nove',
    'dez',
    'onze',
    'doze',
    'treze',
    'quatorze',
    'quinze',
    'dezesseis',
    'dezessete',
    'dezoito',
    'dezenove',
  ]
  const dezenas = [
    '',
    '',
    'vinte',
    'trinta',
    'quarenta',
    'cinquenta',
    'sessenta',
    'setenta',
    'oitenta',
    'noventa',
  ]
  const centenas = [
    '',
    'cento',
    'duzentos',
    'trezentos',
    'quatrocentos',
    'quinhentos',
    'seiscentos',
    'setecentos',
    'oitocentos',
    'novecentos',
  ]

  const centavos = Math.round((v % 1) * 100)
  const inteiro = Math.floor(v)

  function centena(n: number): string {
    if (n === 0) return ''
    if (n === 100) return 'cem'
    const c = Math.floor(n / 100)
    const resto = n % 100
    let s = centenas[c]
    if (resto > 0) {
      if (resto < 20) {
        s += ' e ' + unidades[resto]
      } else {
        const d = Math.floor(resto / 10)
        const u = resto % 10
        // Bug pego no PDF de exemplo: somar ' e ' nas duas partes gerava
        // "trezentos e e noventa". Agora a parte das dezenas é montada inteira
        // e ligada uma vez só.
        const parte = dezenas[d] + (u > 0 ? ' e ' + unidades[u] : '')
        s = s ? s + ' e ' + parte : parte
      }
    }
    return s
  }

  function escreve(n: number): string {
    if (n === 0) return 'zero'
    if (n < 100) return centena(n)
    if (n < 1000) {
      const c = Math.floor(n / 100)
      const resto = n % 100
      return resto === 0 ? centena(n) : centena(c * 100) + ' e ' + centena(resto)
    }
    const mil = Math.floor(n / 1000)
    const resto = n % 1000
    let s = mil === 1 ? 'mil' : escreve(mil) + ' mil'
    if (resto > 0) s += (resto < 100 ? ' e ' : ' ') + escreve(resto)
    return s
  }

  let texto = escreve(inteiro)
  texto += inteiro === 1 ? ' real' : ' reais'
  if (centavos > 0) {
    texto += ' e ' + escreve(centavos) + (centavos === 1 ? ' centavo' : ' centavos')
  }
  return texto
}
