import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Database, AlertTriangle, CheckCircle2, Lock } from 'lucide-react'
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
// Nibo — integração (SOMENTE LEITURA)
//
// Regra do acesso (23/12/2026, onzset): a chave do Nibo e somente consulta —
// não cria, altera nem apaga nada no Nibo sem combinar com a onzset.
//
// A chave NÃO passa por esta tela: ela mora no segredo de ambiente do CRM
// (NIBO_API_TOKEN) e os hooks a leem com $secrets.get. Nunca a mostramos.
//
// Rotas (admin):
//   POST /backend/v1/nibo/estado -> estado, de-para, listas do Nibo
//   POST /backend/v1/nibo/sync   -> traz do Nibo (contas a pagar/receber)
//   POST /backend/v1/nibo/push   -> bloqueado enquanto a onzset não liberar
// ============================================================================

function money(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(v || 0),
  )
}

export default function NiboPage() {
  const [estado, setEstado] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [sincronizando, setSincronizando] = useState(false)
  const [carregandoListas, setCarregandoListas] = useState(false)

  const carregarEstado = useCallback(async (listar = false) => {
    try {
      const r = await pb.send<any>('/backend/v1/nibo/estado', {
        method: 'POST',
        body: { listar },
      })
      setEstado(r)
    } catch (err: any) {
      toast({
        title: 'Erro ao ler o estado do Nibo',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    }
  }, [])

  useEffect(() => {
    ;(async () => {
      setLoading(true)
      await carregarEstado(false)
      setLoading(false)
    })()
  }, [carregarEstado])

  const sincronizar = async () => {
    setSincronizando(true)
    try {
      const r = await pb.send<any>('/backend/v1/nibo/sync', {
        method: 'POST',
        body: { meses: 2 },
      })
      if (r.pausado) {
        toast({ title: 'Sync do Nibo está pausado.' })
      } else if (r.ok) {
        const x = r.resumo
        toast({
          title: 'Sincronizado com o Nibo',
          description: `A pagar: ${x.pagar.criados} novo(s), ${x.pagar.atualizados} atualizado(s). A receber: ${x.receber.criados} novo(s), ${x.receber.atualizados} atualizado(s).`,
        })
      } else {
        toast({
          title: 'Sync não concluído',
          description: r?.error || (r.resumo?.erros || []).slice(0, 3).join(' | '),
          variant: 'destructive',
        })
      }
      await carregarEstado(false)
    } catch (err: any) {
      toast({
        title: 'Erro no sync',
        description: err?.data?.error || err?.message || 'Falha ao sincronizar.',
        variant: 'destructive',
      })
    } finally {
      setSincronizando(false)
    }
  }

  const carregarListas = async () => {
    setCarregandoListas(true)
    try {
      await carregarEstado(true)
      toast({ title: 'Listas do Nibo carregadas.' })
    } finally {
      setCarregandoListas(false)
    }
  }

  const catsCrm = estado?.crm_categorias || []
  const catsNibo = estado?.nibo?.categorias || []
  const contasCrm = estado?.crm_contas || []
  const contasNibo = estado?.nibo?.contas || []
  const links = estado?.links || { categoria: [], fornecedor: [], cliente: [], conta: [] }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Database className="w-5 h-5 text-emerald-600" />
            Nibo — integração
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Somente leitura: traz as contas do Nibo para o CRM. O envio fica bloqueado até a onzset
            liberar a escrita.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => carregarEstado(true)}
            disabled={loading || carregandoListas}
          >
            <RefreshCw className={`w-4 h-4 mr-1.5 ${carregandoListas ? 'animate-spin' : ''}`} />
            Carregar listas do Nibo
          </Button>
        </div>
      </div>

      {estado && (
        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              {estado.chave_configurada ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600" />
              )}
              {estado.chave_configurada
                ? 'Chave configurada no ambiente'
                : 'Chave do Nibo ausente no ambiente'}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-600 space-y-1">
            <p>
              Último sync:{' '}
              {estado.ultimo_sync
                ? String(estado.ultimo_sync).slice(0, 16).replace('T', ' ')
                : 'nunca'}{' '}
              · status: {estado.ultimo_status || '—'}
            </p>
            {estado.ultima_mensagem && <p className="text-slate-500">{estado.ultima_mensagem}</p>}
            <p>
              Contas a pagar: {estado.contagem?.pagar_nibo || 0} de {estado.contagem?.pagar || 0}{' '}
              vindas do Nibo · a receber: {estado.contagem?.receber_nibo || 0} de{' '}
              {estado.contagem?.receber || 0}
            </p>
          </CardContent>
        </Card>
      )}

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold flex items-center gap-2">
            <RefreshCw className="w-4 h-4" />
            Sincronização (Nibo → CRM)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-slate-600">
            Traz contas a pagar e a receber dos últimos 2 meses, com a data de pagamento, o
            fornecedor e a categoria. Roda também sozinho uma vez por dia, às 6h.
          </p>
          <Button
            size="sm"
            onClick={sincronizar}
            disabled={sincronizando || !estado?.chave_configurada}
          >
            <RefreshCw className={`w-4 h-4 mr-1.5 ${sincronizando ? 'animate-spin' : ''}`} />
            Sincronizar agora (2 meses)
          </Button>
          {!estado?.chave_configurada && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
              A chave da API do Nibo precisa estar no segredo de ambiente <b>NIBO_API_TOKEN</b> do
              CRM. Ela não é digitada aqui: assim não passa pela tela nem fica no banco.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="border-amber-200 bg-amber-50">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold flex items-center gap-2 text-amber-900">
            <Lock className="w-4 h-4" />
            Envio CRM → Nibo: desligado
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-amber-900 space-y-1">
          <p>
            O acesso ao Nibo é <b>somente consulta</b> por orientação da onzset: não criar, alterar
            nem apagar nada no Nibo sem combinar com eles. Enquanto esse contrato valer, o botão de
            envio não aparece.
          </p>
          <p className="text-amber-800">
            O código do envio (agendamento + baixa) já está pronto e continua no CRM. Quando a
            onzset liberar a escrita, basta ligar o segredo <b>NIBO_ESCRITA_LIBERADA</b> ={' '}
            <b>sim</b> no ambiente — sem mexer no código.
          </p>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">
            De-para (para o envio futuro) — categorias ligadas: {links.categoria?.length || 0} ·
            contatos: {(links.fornecedor?.length || 0) + (links.cliente?.length || 0)}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Categoria no CRM</TableHead>
                <TableHead className="text-xs">Categoria no Nibo</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {catsCrm.slice(0, 60).map((c: any) => {
                const l = (links.categoria || []).find((x: any) => x.crm_id === c.id)
                return (
                  <TableRow key={c.id}>
                    <TableCell className="text-xs font-medium">
                      {c.nome} <span className="text-slate-400">({c.grupo || 'sem grupo'})</span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {l ? (
                        <span className="text-emerald-700">{l.nome_nibo || l.nibo_id}</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
              {catsCrm.length === 0 && (
                <TableRow>
                  <TableCell colSpan={2} className="text-xs text-center text-slate-500 py-6">
                    Nenhuma categoria no CRM.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">Contas do CRM</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {contasCrm.map((c: any) => (
            <div key={c.id} className="flex items-center gap-2 text-xs">
              <span className="w-48 font-medium">{c.nome}</span>
              <span className={c.nibo_account_id ? 'text-emerald-700' : 'text-slate-400'}>
                {c.nibo_account_id
                  ? 'ligada à conta do Nibo'
                  : '(' + contasNibo.length + ' contas do Nibo carregadas)'}
              </span>
            </div>
          ))}
          {contasCrm.length === 0 && (
            <p className="text-xs text-slate-500">Nenhuma conta bancária cadastrada.</p>
          )}
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">
            Lançamentos trazidos do Nibo (últimos)
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Descrição</TableHead>
                <TableHead className="text-xs">Venc.</TableHead>
                <TableHead className="text-xs text-right">Valor</TableHead>
                <TableHead className="text-xs">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(estado?.pendencias || []).slice(0, 20).map((p: any) => (
                <TableRow key={p.id}>
                  <TableCell className="text-xs font-medium">{p.descricao}</TableCell>
                  <TableCell className="text-xs">
                    {String(p.venc || '')
                      .split('-')
                      .reverse()
                      .join('/')}
                  </TableCell>
                  <TableCell className="text-xs text-right tabular-nums">
                    {money(p.valor)}
                  </TableCell>
                  <TableCell className="text-xs">{p.status}</TableCell>
                </TableRow>
              ))}
              {(estado?.pendencias || []).length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-xs text-center text-slate-500 py-6">
                    Nada trazido do Nibo ainda — clique em "Sincronizar agora".
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
