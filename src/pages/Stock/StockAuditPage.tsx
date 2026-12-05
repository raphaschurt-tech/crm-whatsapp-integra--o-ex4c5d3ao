import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowLeft,
  ScanLine,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Printer,
  Square,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { ScrollArea } from '@/components/ui/scroll-area'
import pb from '@/lib/pocketbase/client'
import {
  iniciarAuditoria,
  biparCodigo,
  biparProdutoEscolhido,
  fecharAuditoria,
  andamentoAuditoria,
  type AuditItem,
  type AuditReport,
  type AuditScanResult,
} from '@/services/stockAudit'

type Bipado = {
  codigo: string
  local: string
  resultado: AuditScanResult
  hora: string
}

// A localizacao no cadastro sao TRES campos (location_1/2/3), ex.: 2 | A | 7.
// Ele pode digitar "2A7", "2-A-7" ou "2 A 7" — tudo cai na mesma prateleira.
const normalizaLoc = (s: string) =>
  String(s || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')

export default function StockAuditPage() {
  const [sessaoId, setSessaoId] = useState<string | null>(null)
  const [sessaoCodigo, setSessaoCodigo] = useState('')
  const [local, setLocal] = useState('')
  const [codigo, setCodigo] = useState('')
  const [bipados, setBipados] = useState<Bipado[]>([])
  const [porLocal, setPorLocal] = useState<
    Record<string, { bipes: number; fora: number; nao_achado: number }>
  >({})
  const [relatorio, setRelatorio] = useState<AuditReport | null>(null)
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')
  const [ultimaMensagem, setUltimaMensagem] = useState<{ tipo: string; texto: string } | null>(null)
  // Dica ao digitar a localizacao: quantos produtos o cadastro espera ali.
  const [dicaLocal, setDicaLocal] = useState<{ total: number } | null>(null)
  // Codigo que serve para mais de um produto: a tela pergunta qual e.
  const [ambiguos, setAmbiguos] = useState<
    { id: string; sku: string; nome: string; local: string; como: string }[] | null
  >(null)
  const [codigoAmbiguo, setCodigoAmbiguo] = useState('')

  const localRef = useRef<HTMLInputElement>(null)
  const codigoRef = useRef<HTMLInputElement>(null)

  // O leitor de codigo de barras se comporta como teclado: digita e da Enter.
  // Por isso o foco fica SEMPRE no campo de codigo depois do Enter da
  // localizacao — senao a leitura cai na tela e some.
  useEffect(() => {
    if (sessaoId && !relatorio) {
      if (local) codigoRef.current?.focus()
      else localRef.current?.focus()
    }
  }, [sessaoId, local, relatorio, bipados.length])

  async function comecar() {
    setErro('')
    setCarregando(true)
    try {
      const r = await iniciarAuditoria('Auditoria de localizacao')
      setSessaoId(r.id)
      setSessaoCodigo(r.code)
      setBipados([])
      setPorLocal({})
      setLocal('')
      setDicaLocal(null)
    } catch (e) {
      setErro(String(e))
    } finally {
      setCarregando(false)
    }
  }

  async function confirmarLocal(e: React.FormEvent) {
    e.preventDefault()
    if (!local.trim()) return
    const l = local.trim().toUpperCase()
    setLocal(l)
    // Conta quantos produtos o cadastro diz que estao nessa localizacao, para
    // ele saber na hora se a grafia bate.
    try {
      const alvo = normalizaLoc(l)
      const lote = await pb.collection('products').getFullList({
        filter: 'is_active = true && location_1 != ""',
        fields: 'location_1,location_2,location_3,sku',
      })
      let total = 0
      for (const p of lote as unknown as Record<string, string>[]) {
        const mont = normalizaLoc(
          String(p.location_1 || '') + String(p.location_2 || '') + String(p.location_3 || ''),
        )
        if (mont === alvo) total++
      }
      setDicaLocal({ total })
    } catch (e) {
      setDicaLocal(null)
    }
    setTimeout(() => codigoRef.current?.focus(), 30)
  }

  async function bipar(e: React.FormEvent) {
    e.preventDefault()
    if (!sessaoId || !codigo.trim() || !local) return
    const c = codigo.trim()
    setCodigo('')
    setErro('')
    try {
      const r = await biparCodigo(sessaoId, local, c)
      if (r.situacao === 'ambiguo' && r.ambiguos && r.ambiguos.length > 0) {
        setAmbiguos(r.ambiguos)
        setCodigoAmbiguo(c)
        setUltimaMensagem({ tipo: 'ambiguo', texto: r.mensagem })
        return
      }
      setBipados((prev) =>
        [
          { codigo: c, local, resultado: r, hora: new Date().toLocaleTimeString('pt-BR') },
          ...prev,
        ].slice(0, 300),
      )
      setUltimaMensagem({ tipo: r.situacao, texto: r.mensagem })
      setPorLocal((prev) => {
        const atual = prev[local] || { bipes: 0, fora: 0, nao_achado: 0 }
        return {
          ...prev,
          [local]: {
            bipes: atual.bipes + 1,
            fora: atual.fora + (r.situacao === 'fora' ? 1 : 0),
            nao_achado: atual.nao_achado + (r.encontrado ? 0 : 1),
          },
        }
      })
    } catch (err) {
      setErro(String(err))
    } finally {
      codigoRef.current?.focus()
    }
  }

  async function escolherProduto(p: { id: string }) {
    if (!sessaoId) return
    setErro('')
    try {
      const r = await biparProdutoEscolhido(sessaoId, local, p.id, codigoAmbiguo)
      setBipados((prev) =>
        [
          {
            codigo: codigoAmbiguo,
            local,
            resultado: r,
            hora: new Date().toLocaleTimeString('pt-BR'),
          },
          ...prev,
        ].slice(0, 300),
      )
      setUltimaMensagem({ tipo: r.situacao, texto: r.mensagem })
      setPorLocal((prev) => {
        const atual = prev[local] || { bipes: 0, fora: 0, nao_achado: 0 }
        return {
          ...prev,
          [local]: {
            bipes: atual.bipes + 1,
            fora: atual.fora + (r.situacao === 'fora' ? 1 : 0),
            nao_achado: atual.nao_achado,
          },
        }
      })
      setAmbiguos(null)
      setCodigoAmbiguo('')
    } catch (e) {
      setErro(String(e))
    } finally {
      codigoRef.current?.focus()
    }
  }

  async function encerrar() {
    if (!sessaoId) return
    setCarregando(true)
    setErro('')
    try {
      const r = await fecharAuditoria(sessaoId)
      setRelatorio(r)
    } catch (e) {
      setErro(String(e))
    } finally {
      setCarregando(false)
    }
  }

  async function atualizar() {
    if (!sessaoId) return
    try {
      await andamentoAuditoria(sessaoId)
    } catch (e) {
      setErro(String(e))
    }
  }

  function imprimir() {
    window.print()
  }

  // ----------------------------------------------------------- relatorio
  if (relatorio) {
    const r = relatorio.resumo
    return (
      <div className="mx-auto max-w-5xl p-4 print:p-0">
        <div className="mb-4 flex items-center justify-between print:hidden">
          <Button variant="ghost" onClick={() => setRelatorio(null)}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Voltar
          </Button>
          <Button onClick={imprimir}>
            <Printer className="mr-2 h-4 w-4" /> Imprimir relatório
          </Button>
        </div>

        <div className="mb-6">
          <h1 className="text-2xl font-bold">
            Auditoria de localização — {relatorio.sessao.codigo}
          </h1>
          <p className="text-sm text-muted-foreground">
            {new Date().toLocaleString('pt-BR')} · {r.localizacoes} localização(ões) · {r.bipes}{' '}
            bipe(s) · {r.produtos} produto(s)
          </p>
        </div>

        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
          <ResumoBox rotulo="Fora da localização" valor={r.fora} cor="red" />
          <ResumoBox rotulo="Falta" valor={r.falta} cor="amber" />
          <ResumoBox rotulo="Sobra" valor={r.sobra} cor="blue" />
          <ResumoBox rotulo="Sem localização" valor={r.sem_localizacao} cor="purple" />
          <ResumoBox rotulo="Código desconhecido" valor={r.codigos_desconhecidos} cor="gray" />
        </div>

        <Secao
          titulo="Fora da localização"
          itens={relatorio.fora}
          vazio="Nenhum produto fora do lugar."
        />
        <Secao titulo="Falta" itens={relatorio.falta} vazio="Nenhuma falta." />
        <Secao titulo="Sobra" itens={relatorio.sobra} vazio="Nenhuma sobra." />
        <Secao
          titulo="Sem localização cadastrada"
          itens={relatorio.sem_localizacao}
          vazio="Todos os produtos bipados têm localização."
        />

        {relatorio.cadastro_nao_bipado.length > 0 && (
          <Card className="mb-4">
            <CardContent className="p-4">
              <h2 className="mb-2 font-semibold">
                O cadastro diz que está aqui, mas não foi bipado (
                {relatorio.cadastro_nao_bipado.length})
              </h2>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-1">SKU</th>
                    <th className="py-1">Produto</th>
                    <th className="py-1">Local</th>
                    <th className="py-1 text-right">Estoque</th>
                  </tr>
                </thead>
                <tbody>
                  {relatorio.cadastro_nao_bipado.map((x, i) => (
                    <tr key={i} className="border-b border-dashed">
                      <td className="py-1 font-mono">{x.sku}</td>
                      <td className="py-1">{x.nome}</td>
                      <td className="py-1">{x.local}</td>
                      <td className="py-1 text-right">{x.estoque}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}

        {relatorio.codigos_desconhecidos.length > 0 && (
          <Card className="mb-4">
            <CardContent className="p-4">
              <h2 className="mb-2 font-semibold">
                Códigos que não existem em nenhum cadastro ({relatorio.codigos_desconhecidos.length}
                )
              </h2>
              <div className="flex flex-wrap gap-2">
                {relatorio.codigos_desconhecidos.map((x, i) => (
                  <Badge key={i} variant="outline" className="font-mono">
                    {x.codigo} · {x.local}
                  </Badge>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    )
  }

  // ----------------------------------------------------------- sessao
  return (
    <div className="mx-auto max-w-3xl p-4">
      <div className="mb-4 flex items-center gap-3">
        <Link to="/produtos">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="mr-2 h-4 w-4" /> Produtos
          </Button>
        </Link>
        <h1 className="text-xl font-bold">Auditoria de localização</h1>
      </div>

      {erro && (
        <div className="mb-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          {erro}
        </div>
      )}

      {!sessaoId && (
        <Card>
          <CardContent className="space-y-3 p-6">
            <p className="text-sm text-muted-foreground">
              Você digita a localização, bipa tudo que está naquela prateleira, muda para a próxima
              e segue. No fim sai o relatório do que está fora, faltando, sobrando ou sem
              localização.
            </p>
            <Button onClick={comecar} disabled={carregando} size="lg" className="w-full">
              <ScanLine className="mr-2 h-5 w-5" />
              {carregando ? 'Abrindo...' : 'Começar auditoria'}
            </Button>
          </CardContent>
        </Card>
      )}

      {sessaoId && (
        <div className="space-y-4">
          <Card className="border-2 border-primary/40">
            <CardContent className="p-4">
              <label className="mb-1 block text-xs font-semibold uppercase text-muted-foreground">
                Localização (digite e aperte Enter)
              </label>
              <form onSubmit={confirmarLocal}>
                <Input
                  ref={localRef}
                  value={local}
                  onChange={(e) => setLocal(e.target.value.toUpperCase())}
                  placeholder="Ex.: 2-A-7"
                  className="h-14 text-2xl font-bold tracking-wider"
                  autoFocus
                />
              </form>
              {local && (
                <div className="mt-2 text-sm text-muted-foreground">
                  Bipando para <span className="font-semibold text-foreground">{local}</span>. Para
                  trocar, digite outra localização acima.
                  {dicaLocal && (
                    <span className="mt-1 block text-xs">
                      {dicaLocal.total > 0
                        ? `O cadastro diz que ${dicaLocal.total} produto(s) estão aqui.`
                        : 'Nenhum produto cadastrado nessa localização — confira se está escrito igual ao cadastro.'}
                    </span>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className={local ? '' : 'opacity-50'}>
            <CardContent className="p-4">
              <label className="mb-1 block text-xs font-semibold uppercase text-muted-foreground">
                Código de barras / SKU (bipa aqui)
              </label>
              <form onSubmit={bipar}>
                <div className="flex gap-2">
                  <Input
                    ref={codigoRef}
                    value={codigo}
                    onChange={(e) => setCodigo(e.target.value)}
                    placeholder={local ? 'Bipe o produto' : 'Digite a localização primeiro'}
                    disabled={!local}
                    className="h-16 flex-1 font-mono text-2xl"
                  />
                  <Button type="submit" disabled={!local || !codigo.trim()} className="h-16 px-6">
                    OK
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {ultimaMensagem && (
            <div
              className={`rounded-md border p-3 text-sm font-medium ${
                ultimaMensagem.tipo === 'ok'
                  ? 'border-green-300 bg-green-50 text-green-900'
                  : ultimaMensagem.tipo === 'nao_encontrado'
                    ? 'border-gray-300 bg-gray-50 text-gray-900'
                    : 'border-amber-300 bg-amber-50 text-amber-900'
              }`}
            >
              {ultimaMensagem.tipo === 'ok' ? (
                <CheckCircle2 className="mr-2 inline h-4 w-4" />
              ) : ultimaMensagem.tipo === 'nao_encontrado' ? (
                <XCircle className="mr-2 inline h-4 w-4" />
              ) : (
                <AlertTriangle className="mr-2 inline h-4 w-4" />
              )}
              {ultimaMensagem.texto}
            </div>
          )}

          {ambiguos && ambiguos.length > 0 && (
            <Card className="border-2 border-amber-400">
              <CardContent className="p-3">
                <p className="mb-2 text-sm font-semibold text-amber-900">
                  O código {codigoAmbiguo} serve para mais de um produto. Qual é o que você bipou?
                </p>
                <div className="space-y-1">
                  {ambiguos.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => escolherProduto(a)}
                      className="flex w-full items-center gap-3 rounded-md border p-2 text-left text-sm hover:bg-amber-50"
                    >
                      <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">
                        {a.sku}
                      </span>
                      <span className="flex-1 truncate">{a.nome}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {a.local || 'sem local'}
                      </span>
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => {
                    setAmbiguos(null)
                    setCodigoAmbiguo('')
                    codigoRef.current?.focus()
                  }}
                  className="mt-2 text-xs text-muted-foreground underline"
                >
                  Nenhum destes — ignorar este bipe
                </button>
              </CardContent>
            </Card>
          )}

          <div className="grid grid-cols-2 gap-3 text-sm">
            <Card>
              <CardContent className="p-3">
                <div className="text-xs uppercase text-muted-foreground">Localizações</div>
                <div className="text-2xl font-bold">{Object.keys(porLocal).length}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3">
                <div className="text-xs uppercase text-muted-foreground">Bipes</div>
                <div className="text-2xl font-bold">{bipados.length}</div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="p-0">
              <div className="flex items-center justify-between border-b p-3">
                <span className="text-sm font-semibold">Últimos bipes</span>
                <span className="font-mono text-xs text-muted-foreground">{sessaoCodigo}</span>
              </div>
              <ScrollArea className="h-64">
                <div className="divide-y">
                  {bipados.length === 0 && (
                    <p className="p-4 text-sm text-muted-foreground">Nada bipado ainda.</p>
                  )}
                  {bipados.map((b, i) => (
                    <div key={i} className="flex items-center gap-3 p-2 text-sm">
                      <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">
                        {b.local}
                      </span>
                      <span className="w-24 shrink-0 font-mono text-xs">{b.codigo}</span>
                      <span className="flex-1 truncate">
                        {b.resultado.encontrado ? b.resultado.nome : '—'}
                      </span>
                      <Badge
                        variant={
                          b.resultado.situacao === 'ok'
                            ? 'default'
                            : b.resultado.situacao === 'nao_encontrado'
                              ? 'secondary'
                              : 'destructive'
                        }
                        className="shrink-0"
                      >
                        {b.resultado.situacao === 'ok'
                          ? 'ok'
                          : b.resultado.situacao === 'fora'
                            ? 'fora'
                            : b.resultado.situacao === 'sem_local'
                              ? 'sem local'
                              : 'não achado'}
                      </Badge>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </CardContent>
          </Card>

          <div className="flex gap-2 pb-8">
            <Button variant="outline" onClick={atualizar} className="flex-1">
              Atualizar
            </Button>
            <Button
              onClick={encerrar}
              disabled={carregando || bipados.length === 0}
              className="flex-1"
            >
              <Square className="mr-2 h-4 w-4" />
              Encerrar e ver relatório
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function ResumoBox({ rotulo, valor, cor }: { rotulo: string; valor: number; cor: string }) {
  const cores: Record<string, string> = {
    red: 'border-red-300 bg-red-50 text-red-900',
    amber: 'border-amber-300 bg-amber-50 text-amber-900',
    blue: 'border-blue-300 bg-blue-50 text-blue-900',
    purple: 'border-purple-300 bg-purple-50 text-purple-900',
    gray: 'border-gray-300 bg-gray-50 text-gray-900',
  }
  return (
    <div className={`rounded-lg border p-3 ${cores[cor]}`}>
      <div className="text-xs font-medium uppercase opacity-80">{rotulo}</div>
      <div className="text-2xl font-bold">{valor}</div>
    </div>
  )
}

function Secao({ titulo, itens, vazio }: { titulo: string; itens: AuditItem[]; vazio: string }) {
  return (
    <Card className="mb-4">
      <CardContent className="p-4">
        <h2 className="mb-2 font-semibold">
          {titulo}{' '}
          {itens.length > 0 && <span className="text-muted-foreground">({itens.length})</span>}
        </h2>
        {itens.length === 0 ? (
          <p className="text-sm text-muted-foreground">{vazio}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-1">SKU</th>
                <th className="py-1">Produto</th>
                <th className="py-1">Bipado em</th>
                <th className="py-1">Cadastro diz</th>
                <th className="py-1 text-right">Qtd</th>
                <th className="py-1">Por quê</th>
              </tr>
            </thead>
            <tbody>
              {itens.map((x, i) => (
                <tr key={i} className="border-b border-dashed">
                  <td className="py-1 font-mono">{x.sku}</td>
                  <td className="max-w-[220px] truncate py-1">{x.nome}</td>
                  <td className="py-1 font-mono">{x.local_bipada}</td>
                  <td className="py-1 font-mono">{x.local_cadastro || '—'}</td>
                  <td className="py-1 text-right">{x.qtd_bipada}</td>
                  <td className="py-1 text-xs text-muted-foreground">{x.motivo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  )
}
