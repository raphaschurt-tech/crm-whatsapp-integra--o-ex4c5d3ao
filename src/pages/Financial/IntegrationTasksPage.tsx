import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Circle, Clock, ListChecks, RefreshCw } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'

// ============================================================================
// Fila de pendências de integração
//
// Nasceu do pedido do Rodrigo, do Sicredi: o banco pede o processo da API Pix
// antes de liberar a senha provisória. Pedido de terceiro não pode viver no
// WhatsApp — precisa de dono, estado e próximo passo.
//
// Rotas (admin):
//   POST /backend/v1/integration-tasks/list
//   POST /backend/v1/integration-tasks/save
//
// Senha nunca entra aqui: só o estado do processo e o que falta.
// ============================================================================

const AREA: Record<string, string> = {
  banco: 'Banco',
  fiscal: 'Fiscal',
  estoque: 'Estoque',
  financeiro: 'Financeiro',
  outro: 'Outro',
}

const ESTADO: Record<string, { texto: string; classe: string }> = {
  pendente: { texto: 'pendente', classe: 'text-amber-800 bg-amber-50 border-amber-200' },
  em_andamento: { texto: 'em andamento', classe: 'text-blue-800 bg-blue-50 border-blue-200' },
  aguardando_terceiro: {
    texto: 'aguardando terceiro',
    classe: 'text-slate-700 bg-slate-50 border-slate-200',
  },
  concluido: { texto: 'concluído', classe: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
  cancelado: { texto: 'cancelado', classe: 'text-slate-500 bg-slate-50 border-slate-200' },
}

function dataBR(s: string) {
  const d = String(s || '').slice(0, 10)
  if (!d) return '—'
  return d.split('-').reverse().join('/')
}

export default function IntegrationTasksPage() {
  const [dados, setDados] = useState<any>(null)
  const [carregando, setCarregando] = useState(true)
  const [soAbertas, setSoAbertas] = useState(true)
  const [salvando, setSalvando] = useState('')

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const r = await pb.send<any>('/backend/v1/integration-tasks/list', {
        method: 'POST',
        body: { somente_abertas: soAbertas },
      })
      setDados(r)
    } catch (err: any) {
      toast({
        title: 'Erro ao carregar a fila',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }, [soAbertas])

  useEffect(() => {
    carregar()
  }, [carregar])

  // marca/desmarca um passo do roteiro
  const alternarPasso = async (item: any, indice: number) => {
    const passos = (item.steps_done || []).map((p: any, i: number) =>
      i === indice ? { ...p, feito: !p.feito } : p,
    )
    setSalvando(item.id)
    try {
      await pb.send<any>('/backend/v1/integration-tasks/save', {
        method: 'POST',
        body: { id: item.id, steps_done: passos },
      })
      await carregar()
    } catch (err: any) {
      toast({
        title: 'Não salvou o passo',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setSalvando('')
    }
  }

  const mudarEstado = async (item: any, estado: string) => {
    setSalvando(item.id)
    try {
      await pb.send<any>('/backend/v1/integration-tasks/save', {
        method: 'POST',
        body: { id: item.id, state: estado },
      })
      toast({ title: 'Estado atualizado', description: ESTADO[estado]?.texto || estado })
      await carregar()
    } catch (err: any) {
      toast({
        title: 'Não atualizou',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setSalvando('')
    }
  }

  const resumo = dados?.resumo || {}
  const itens = dados?.itens || []

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl mx-auto pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ListChecks className="w-5 h-5 text-indigo-600" />
            Fila de pendências de integração
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            O que depende de banco, contador ou fornecedor — com dono, estado e próximo passo, em
            vez de ficar no WhatsApp.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={soAbertas}
              onChange={(e) => setSoAbertas(e.target.checked)}
            />
            Só em aberto
          </label>
          <Button variant="outline" size="sm" onClick={carregar} disabled={carregando}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${carregando ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card className="border-amber-200 bg-amber-50">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-amber-800 uppercase">Pendentes</p>
            <p className="text-2xl font-black text-amber-900">{resumo.pendente || 0}</p>
          </CardContent>
        </Card>
        <Card className="border-blue-200 bg-blue-50">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-blue-800 uppercase">Em andamento</p>
            <p className="text-2xl font-black text-blue-900">{resumo.em_andamento || 0}</p>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-slate-600 uppercase">Aguardando</p>
            <p className="text-2xl font-black text-slate-900">{resumo.aguardando_terceiro || 0}</p>
          </CardContent>
        </Card>
        <Card className="border-emerald-200 bg-emerald-50">
          <CardContent className="p-3">
            <p className="text-[11px] font-bold text-emerald-800 uppercase">Concluídos</p>
            <p className="text-2xl font-black text-emerald-900">{resumo.concluido || 0}</p>
          </CardContent>
        </Card>
      </div>

      {itens.map((item: any) => {
        const st = ESTADO[item.state] || ESTADO.pendente
        const passos = item.steps_done || []
        const feitos = passos.filter((p: any) => p.feito).length
        return (
          <Card key={item.id} className="border-slate-200">
            <CardHeader className="pb-2">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base font-bold flex items-center gap-2 flex-wrap">
                    {item.title}
                    <span
                      className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded border ${st.classe}`}
                    >
                      {st.texto}
                    </span>
                    <span className="text-[10px] font-bold text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                      {AREA[item.area] || item.area}
                    </span>
                  </CardTitle>
                  <p className="text-xs text-slate-500 mt-1">
                    {item.contact_name} · responsável: {item.owner_name || '—'}
                    {item.due_date ? ` · prazo ${dataBR(item.due_date)}` : ''}
                  </p>
                </div>
                <div className="flex gap-1.5 shrink-0">
                  {item.state !== 'em_andamento' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={salvando === item.id}
                      onClick={() => mudarEstado(item, 'em_andamento')}
                    >
                      Começar
                    </Button>
                  )}
                  {item.state !== 'concluido' && (
                    <Button
                      size="sm"
                      disabled={salvando === item.id}
                      onClick={() => mudarEstado(item, 'concluido')}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Concluir
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {item.source_note && (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2 italic">
                  {item.source_note}
                </div>
              )}

              {item.next_step && (
                <div className="text-xs bg-amber-50 border border-amber-200 rounded p-2 text-amber-900">
                  <b className="flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" /> Próximo passo
                  </b>
                  <p className="mt-1">{item.next_step}</p>
                </div>
              )}

              {passos.length > 0 && (
                <div>
                  <p className="text-xs font-bold text-slate-700 mb-1.5">
                    Roteiro — {feitos} de {passos.length} concluídos
                  </p>
                  <div className="space-y-1">
                    {passos.map((p: any, i: number) => (
                      <label
                        key={i}
                        className="flex items-start gap-2 text-xs cursor-pointer hover:bg-slate-50 rounded px-1.5 py-1"
                      >
                        <button
                          type="button"
                          disabled={salvando === item.id}
                          onClick={() => alternarPasso(item, i)}
                          className="mt-0.5 shrink-0"
                        >
                          {p.feito ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <Circle className="w-4 h-4 text-slate-300" />
                          )}
                        </button>
                        <span
                          className={p.feito ? 'line-through text-slate-400' : 'text-slate-700'}
                        >
                          {p.passo}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3 flex-wrap pt-1 border-t border-slate-100">
                {item.docs_url && (
                  <a
                    href={item.docs_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-blue-700 hover:underline"
                  >
                    Documentação oficial
                  </a>
                )}
                {item.blocked_by && (
                  <span className="text-xs text-slate-600 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" /> {item.blocked_by}
                  </span>
                )}
              </div>
            </CardContent>
          </Card>
        )
      })}

      {itens.length === 0 && !carregando && (
        <Card className="border-slate-200">
          <CardContent className="p-8 text-center text-sm text-slate-500">
            Nenhuma pendência em aberto.
          </CardContent>
        </Card>
      )}

      <Card className="border-slate-200 bg-slate-50">
        <CardContent className="p-3 text-[11px] text-slate-600">
          <b>Senha não entra aqui.</b> Senha provisória de banco, token e chave privada ficam em
          segredo de ambiente, nunca na tela, no banco ou no código. Esta fila guarda só o processo:
          o que falta, quem faz e em que pé está.
        </CardContent>
      </Card>
    </div>
  )
}
