import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Clock, ShieldCheck, Send, XCircle } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'

// ============================================================================
// Manifestação da nota do fornecedor — PAINEL DE PRAZO
//
// Por que existe: toda NF-e emitida contra o CNPJ da empresa precisa de uma
// manifestação do destinatário. O prazo conta da AUTORIZAÇÃO da nota, não da
// chegada da mercadoria:
//   - Ciência da Emissão (210210): 10 dias
//   - Confirmação (210200), Desconhecimento (210220), Não Realizada (210240): 90 dias
// Passados os 90 dias a SEFAZ recusa (rejeição 596) e a operação passa a ser
// considerada ocorrida, com o mesmo efeito da confirmação — não há como
// contestar depois.
//
// Hoje o worker DF-e só transmite o 210200 (Confirmação). Os outros três
// aparecem na tela como bloqueados, com o motivo — é melhor dizer o que não
// funciona do que fingir que funciona.
//
// Rotas (admin):
//   POST /backend/v1/fiscal/manifestacao/painel     -> lista com dias e semáforo
//   POST /backend/v1/fiscal/manifestacao/enfileirar -> enfileira (com trava de prazo)
// ============================================================================

function money(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(v || 0),
  )
}

function dataBR(s: string) {
  const d = String(s || '').slice(0, 10)
  if (!d) return '—'
  return d.split('-').reverse().join('/')
}

function Cor({ dias, manifestada }: { dias: number; manifestada: boolean }) {
  if (manifestada)
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
        <CheckCircle2 className="w-3 h-3" /> manifestada
      </span>
    )
  if (dias < 0)
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">
        sem data
      </span>
    )
  if (dias > 90)
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded">
        <XCircle className="w-3 h-3" /> fora do prazo
      </span>
    )
  if (dias >= 61)
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
        <AlertTriangle className="w-3 h-3" /> vence em {90 - dias}d
      </span>
    )
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
      <Clock className="w-3 h-3" /> {90 - dias}d de folga
    </span>
  )
}

export default function FiscalManifestacaoPage() {
  const [dados, setDados] = useState<any>(null)
  const [carregando, setCarregando] = useState(true)
  const [enviando, setEnviando] = useState<string>('')
  const [soPendentes, setSoPendentes] = useState(true)
  const [fornecedor, setFornecedor] = useState('')

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const r = await pb.send<any>('/backend/v1/fiscal/manifestacao/painel', {
        method: 'POST',
        body: { somente_pendentes: soPendentes, fornecedor },
      })
      setDados(r)
    } catch (err: any) {
      toast({
        title: 'Erro ao carregar o painel',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }, [soPendentes, fornecedor])

  useEffect(() => {
    carregar()
  }, [carregar])

  const manifestar = async (nota: any) => {
    if (
      !window.confirm(
        `Confirmar a operação da NF-e ${nota.nfe_number} (${nota.supplier_name})?\n\n` +
          `Valor: ${money(nota.valor)}\nDias desde a autorização: ${nota.dias}\n\n` +
          'Ao confirmar, o fornecedor fica impedido de cancelar esta nota.',
      )
    )
      return

    setEnviando(nota.id)
    try {
      const r = await pb.send<any>('/backend/v1/fiscal/manifestacao/enfileirar', {
        method: 'POST',
        body: { nfe_id: nota.id, evento: '210200' },
      })
      if (r.ok) {
        toast({
          title: 'Manifestação enfileirada',
          description: r.mensagem,
        })
      } else {
        toast({
          title: 'Não enfileirou',
          description: r.error || 'Motivo não informado.',
          variant: 'destructive',
        })
      }
      await carregar()
    } catch (err: any) {
      toast({
        title: 'Não enfileirou',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setEnviando('')
    }
  }

  const resumo = dados?.resumo || {}
  const notas = dados?.notas || []
  const eventos = dados?.eventos || {}

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-blue-700" />
            Manifestação das notas de fornecedor
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            O prazo conta da autorização da nota: ciência em 10 dias, as manifestações conclusivas
            em 90 dias. Depois disso a SEFAZ recusa e a operação é considerada ocorrida.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={soPendentes}
              onChange={(e) => setSoPendentes(e.target.checked)}
            />
            Só não manifestadas
          </label>
          <input
            className="border border-slate-300 rounded px-2 py-1 text-xs w-40"
            placeholder="Fornecedor"
            value={fornecedor}
            onChange={(e) => setFornecedor(e.target.value)}
          />
          <Button variant="outline" size="sm" onClick={carregar} disabled={carregando}>
            Atualizar
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-red-800 uppercase">Fora do prazo</p>
            <p className="text-2xl font-black text-red-900">{resumo.fora_do_prazo || 0}</p>
            <p className="text-[11px] text-red-700">{money(resumo.valor_fora_do_prazo || 0)}</p>
          </CardContent>
        </Card>
        <Card className="border-amber-200 bg-amber-50">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-amber-800 uppercase">Vencem em até 30d</p>
            <p className="text-2xl font-black text-amber-900">{resumo.vencendo_90 || 0}</p>
            <p className="text-[11px] text-amber-700">contados da autorização</p>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-slate-600 uppercase">Sem manifestação</p>
            <p className="text-2xl font-black text-slate-900">{resumo.sem_manifestacao || 0}</p>
            <p className="text-[11px] text-slate-500">de {resumo.total || 0} notas</p>
          </CardContent>
        </Card>
        <Card className="border-emerald-200 bg-emerald-50">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-emerald-800 uppercase">Manifestadas</p>
            <p className="text-2xl font-black text-emerald-900">{resumo.manifestadas || 0}</p>
            <p className="text-[11px] text-emerald-700">com protocolo da SEFAZ</p>
          </CardContent>
        </Card>
      </div>

      <Card className="border-amber-200 bg-amber-50">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" />
            Só a Confirmação da Operação está disponível hoje
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-amber-900 space-y-1">
          <p>
            O programa que fala com a SEFAZ (worker DF-e) hoje transmite apenas o evento{' '}
            <b>210200 — Confirmação da Operação</b>. Ciência da Emissão (210210), Desconhecimento
            (210220) e Operação não Realizada (210240) ainda não estão implementados, então não
            aparecem como opção: pedir um deles registraria na tela algo que não foi enviado.
          </p>
          <p className="text-amber-800">
            Use a confirmação quando a mercadoria chegou e a nota está correta. Se a mercadoria não
            chegou ou veio errada, não confirme — avise para tratarmos como devolução.
          </p>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">Notas de entrada ({notas.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">NF-e</TableHead>
                <TableHead className="text-xs">Fornecedor</TableHead>
                <TableHead className="text-xs">Autorização</TableHead>
                <TableHead className="text-xs text-right">Dias</TableHead>
                <TableHead className="text-xs">Prazo</TableHead>
                <TableHead className="text-xs text-right">Valor</TableHead>
                <TableHead className="text-xs">Situação</TableHead>
                <TableHead className="text-xs"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {notas.slice(0, 200).map((n: any) => {
                const manifestada = n.manifestacao_status === 'enviada'
                return (
                  <TableRow key={n.id}>
                    <TableCell className="text-xs font-medium">{n.nfe_number}</TableCell>
                    <TableCell className="text-xs">{n.supplier_name}</TableCell>
                    <TableCell className="text-xs">{dataBR(n.data_base)}</TableCell>
                    <TableCell className="text-xs text-right tabular-nums">{n.dias}</TableCell>
                    <TableCell className="text-xs">
                      <Cor dias={n.dias} manifestada={manifestada} />
                    </TableCell>
                    <TableCell className="text-xs text-right tabular-nums">
                      {money(n.valor)}
                    </TableCell>
                    <TableCell className="text-xs">
                      {manifestada ? (
                        <span className="text-emerald-700">
                          {n.manifestacao_evento || '210200'} · {dataBR(n.manifestacao_em)}
                          {n.manifestacao_protocolo ? ` · ${n.manifestacao_protocolo}` : ''}
                        </span>
                      ) : n.manifestacao_status === 'pendente' ? (
                        <span className="text-amber-700">
                          na fila do worker ({n.tentativas} tentativa{n.tentativas === 1 ? '' : 's'}
                          )
                        </span>
                      ) : n.manifestacao_status === 'erro' ? (
                        <span className="text-red-700" title={n.manifestacao_detalhe}>
                          erro: {String(n.manifestacao_detalhe || '').slice(0, 60)}
                        </span>
                      ) : n.motivo_bloqueio ? (
                        <span className="text-slate-500">{n.motivo_bloqueio}</span>
                      ) : (
                        <span className="text-slate-400">não manifestada</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {n.pode_manifestar && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={enviando === n.id}
                          onClick={() => manifestar(n)}
                        >
                          <Send className="w-3.5 h-3.5 mr-1" />
                          {enviando === n.id ? 'Enviando…' : 'Confirmar'}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
              {notas.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="text-xs text-center text-slate-500 py-8">
                    {carregando ? 'Carregando…' : 'Nenhuma nota nesta condição.'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold">Prazos oficiais</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Evento</TableHead>
                <TableHead className="text-xs">Código</TableHead>
                <TableHead className="text-xs text-right">Prazo</TableHead>
                <TableHead className="text-xs">Situação</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {Object.keys(eventos).map((k) => (
                <TableRow key={k}>
                  <TableCell className="text-xs font-medium">{eventos[k].nome}</TableCell>
                  <TableCell className="text-xs">{k}</TableCell>
                  <TableCell className="text-xs text-right">{eventos[k].prazo_dias} dias</TableCell>
                  <TableCell className="text-xs">
                    {eventos[k].implementado ? (
                      <span className="text-emerald-700">disponível</span>
                    ) : (
                      <span className="text-amber-700">aguardando implementação</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
