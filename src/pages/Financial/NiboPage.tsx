import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Link2, Send, AlertTriangle, CheckCircle2, Database } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'
import { getSettings, saveSettings } from '@/services/settings'

// ============================================================================
// Nibo — integração (leitura e envio)
//
// O cálculo e o acesso à API moram no backend:
//   POST /backend/v1/nibo/estado  -> estado, de-para e listas do Nibo
//   POST /backend/v1/nibo/sync    -> traz do Nibo (contas a pagar/receber)
//   POST /backend/v1/nibo/push    -> envia um lançamento do CRM ao Nibo
// As rotas são admin-only. O token fica em settings.nibo_token (só admin lê).
// ============================================================================

function money(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(v || 0),
  )
}

function dataBR(iso?: string) {
  if (!iso) return '—'
  return String(iso).slice(0, 10).split('-').reverse().join('/')
}

function LinhaCategoria({
  c,
  link,
  catsNibo,
  onSalvar,
}: {
  c: any
  link: any
  catsNibo: any[]
  onSalvar: (crmId: string, niboId: string, nomeCrm: string, nomeNibo: string) => void
}) {
  const [sel, setSel] = useState('')
  return (
    <TableRow>
      <TableCell className="text-xs font-medium">
        {c.nome} <span className="text-slate-400">({c.grupo || 'sem grupo'})</span>
      </TableCell>
      <TableCell className="text-xs">
        {link ? (
          <span className="text-emerald-700">{link.nome_nibo || link.nibo_id}</span>
        ) : (
          <Select value={sel} onValueChange={setSel}>
            <SelectTrigger className="h-8 text-xs w-[260px]">
              <SelectValue placeholder="Escolher no Nibo" />
            </SelectTrigger>
            <SelectContent>
              {catsNibo.map((n: any) => (
                <SelectItem key={n.id} value={n.id} className="text-xs">
                  {n.nome}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </TableCell>
      <TableCell className="text-right">
        {!link && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() => {
              const n = catsNibo.find((x: any) => x.id === sel)
              onSalvar(c.id, sel, c.nome, n?.nome || '')
            }}
          >
            Salvar
          </Button>
        )}
      </TableCell>
    </TableRow>
  )
}

export default function NiboPage() {
  const [token, setToken] = useState('')
  const [ativo, setAtivo] = useState(false)
  const [estado, setEstado] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [sincronizando, setSincronizando] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [carregandoListas, setCarregandoListas] = useState(false)
  const [enviando, setEnviando] = useState<string>('')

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
      try {
        const s = await getSettings()
        setToken((s as any)?.nibo_token || '')
        setAtivo(!!(s as any)?.nibo_enabled)
      } catch (_) {
        // sem settings legível: a tela segue com o token vazio
      }
      await carregarEstado(false)
      setLoading(false)
    })()
  }, [carregarEstado])

  const salvarConfig = async () => {
    setSalvando(true)
    try {
      await saveSettings({ nibo_token: token.trim(), nibo_enabled: ativo } as any)
      toast({ title: 'Configuração do Nibo salva.' })
      await carregarEstado(false)
    } catch (err: any) {
      toast({
        title: 'Erro ao salvar',
        description: err?.message || 'Falha ao salvar.',
        variant: 'destructive',
      })
    } finally {
      setSalvando(false)
    }
  }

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
          title: 'Sync parcial',
          description: (r.resumo?.erros || []).slice(0, 3).join(' | '),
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

  const enviar = async (colecao: string, id: string) => {
    setEnviando(id)
    try {
      const previa = await pb.send<any>('/backend/v1/nibo/push', {
        method: 'POST',
        body: { collection: colecao, id },
      })
      if (!previa.ok && previa.pode_enviar === false) {
        toast({
          title: 'Falta o de-para',
          description: (previa.faltando || []).join('; '),
          variant: 'destructive',
        })
        return
      }
      const r = await pb.send<any>('/backend/v1/nibo/push', {
        method: 'POST',
        body: { collection: colecao, id, confirmar: true },
      })
      if (r.ok) {
        toast({ title: 'Enviado ao Nibo', description: r.mensagem || '' })
      } else {
        toast({ title: 'O Nibo recusou', description: r.error || '', variant: 'destructive' })
      }
      await carregarEstado(false)
    } catch (err: any) {
      toast({
        title: 'Erro ao enviar',
        description: err?.data?.error || err?.message || '',
        variant: 'destructive',
      })
    } finally {
      setEnviando('')
    }
  }

  const criarLink = async (
    tipo: string,
    crm_id: string,
    nibo_id: string,
    nomeCrm: string,
    nomeNibo: string,
  ) => {
    if (!crm_id || !nibo_id) return
    try {
      await pb.collection('nibo_links').create({
        tipo,
        crm_id,
        nibo_id,
        nome_crm: nomeCrm,
        nome_nibo: nomeNibo,
      })
      toast({ title: 'De-para salvo.' })
      await carregarEstado(false)
    } catch (err: any) {
      toast({
        title: 'Erro ao salvar de-para',
        description: err?.message || '',
        variant: 'destructive',
      })
    }
  }

  const catsCrm = estado?.crm_categorias || []
  const catsNibo = estado?.nibo?.categorias || []
  const contasCrm = estado?.crm_contas || []
  const contasNibo = estado?.nibo?.contas || []
  const linksCat = estado?.links?.categoria || []

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Database className="w-5 h-5 text-emerald-600" />
            Nibo — integração
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Traz as contas do Nibo para o CRM e envia lançamentos do CRM para o Nibo.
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
              {estado.token_configurado ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600" />
              )}
              {estado.token_configurado ? 'Token configurado' : 'Token não configurado'}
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
              com id do Nibo · a receber: {estado.contagem?.receber_nibo || 0} de{' '}
              {estado.contagem?.receber || 0}
            </p>
          </CardContent>
        </Card>
      )}

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">Token e ativação</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">Token da API do Nibo</Label>
            <Input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Cole aqui o token (Nibo > Configurações > API)"
            />
            <p className="text-[11px] text-slate-500">
              Fica só em Configurações do CRM, visível para o admin. Não aparece em nenhuma
              listagem.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Switch checked={ativo} onCheckedChange={setAtivo} />
            <span className="text-xs text-slate-700">Integração ativa</span>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" onClick={salvarConfig} disabled={salvando}>
              {salvando ? 'Salvando...' : 'Salvar token'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={sincronizar}
              disabled={sincronizando || !estado?.token_configurado}
            >
              <RefreshCw className={`w-4 h-4 mr-1.5 ${sincronizando ? 'animate-spin' : ''}`} />
              Sincronizar agora (2 meses)
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold flex items-center gap-2">
            <Link2 className="w-4 h-4" />
            De-para categoria do CRM → categoria do Nibo
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Categoria no CRM</TableHead>
                <TableHead className="text-xs">Categoria no Nibo</TableHead>
                <TableHead className="text-xs text-right">Ação</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {catsCrm.slice(0, 80).map((c: any) => {
                const l = linksCat.find((x: any) => x.crm_id === c.id)
                return (
                  <LinhaCategoria
                    key={c.id}
                    c={c}
                    link={l}
                    catsNibo={catsNibo}
                    onSalvar={(crmId, niboId, nomeCrm, nomeNibo) =>
                      criarLink('categoria', crmId, niboId, nomeCrm, nomeNibo)
                    }
                  />
                )
              })}
              {catsCrm.length === 0 && (
                <TableRow>
                  <TableCell colSpan={3} className="text-xs text-center text-slate-500 py-6">
                    Nenhuma categoria no CRM.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {catsNibo.length === 0 && (
            <div className="p-3 text-[11px] text-amber-800 bg-amber-50 border-t border-amber-200">
              As categorias do Nibo ainda não foram carregadas — clique em "Carregar listas do
              Nibo".
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">Conta do CRM → conta do Nibo</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {contasCrm.map((c: any) => (
            <div key={c.id} className="flex items-center gap-2 text-xs">
              <span className="w-48 font-medium">{c.nome}</span>
              {c.nibo_account_id ? (
                <span className="text-emerald-700">{c.nibo_account_id}</span>
              ) : (
                <Select
                  onValueChange={(v) => {
                    pb.collection('bank_accounts')
                      .update(c.id, { nibo_account_id: v })
                      .then(() => {
                        toast({ title: 'Conta ligada.' })
                        carregarEstado(false)
                      })
                  }}
                >
                  <SelectTrigger className="h-8 text-xs w-[260px]">
                    <SelectValue placeholder="Escolher no Nibo" />
                  </SelectTrigger>
                  <SelectContent>
                    {contasNibo.map((n: any) => (
                      <SelectItem key={n.id} value={n.id} className="text-xs">
                        {n.nome} · {money(n.saldo)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold flex items-center gap-2">
            <Send className="w-4 h-4" />
            Lançamentos do CRM ainda não enviados
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Descrição</TableHead>
                <TableHead className="text-xs">Tipo</TableHead>
                <TableHead className="text-xs">Venc.</TableHead>
                <TableHead className="text-xs text-right">Valor</TableHead>
                <TableHead className="text-xs">Status</TableHead>
                <TableHead className="text-xs text-right">Enviar</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(estado?.pendencias || []).slice(0, 40).map((p: any) => (
                <TableRow key={p.id}>
                  <TableCell className="text-xs font-medium">{p.descricao}</TableCell>
                  <TableCell className="text-xs">
                    {p.colecao === 'accounts_payable' ? 'a pagar' : 'a receber'}
                  </TableCell>
                  <TableCell className="text-xs">{dataBR(p.venc)}</TableCell>
                  <TableCell className="text-xs text-right tabular-nums">
                    {money(p.valor)}
                  </TableCell>
                  <TableCell className="text-xs">
                    {p.status}
                    {p.nibo_sync_error && (
                      <span className="block text-[10px] text-red-600">{p.nibo_sync_error}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={enviando === p.id}
                      onClick={() => enviar(p.colecao, p.id)}
                    >
                      {enviando === p.id ? '...' : 'Enviar'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {(estado?.pendencias || []).length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-xs text-center text-slate-500 py-6">
                    Nenhum lançamento pendente de envio.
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
