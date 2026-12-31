import { useState, useEffect, useRef, useCallback } from 'react'
import { Package, ScanLine, Trash2, Printer, CheckCircle2, Plus, Save, Undo2 } from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'
import { PrintLabelsModal } from '@/components/PrintLabelsModal'
import { getProduct } from '@/services/products'
import { Product } from '@/types/crm'

type ItemEntrada = {
  id: string
  product_id: string
  sku: string
  supplier_code?: string
  nome: string
  code_read: string
  quantity: number
  location: string
  estoque_atual: number
  reservado: number
  labels: number
  // CUSTO (regra do dono 31/12/2026): custo atual do produto, para ajustar na
  // conferência — principalmente nos itens "fora da nota".
  unit_cost?: number
  // Quando o produto nao tem endereco, a rota de entrada ja pode sugerir uma
  // caixa da coluna certa (montadora) com menos de 4 produtos.
  sugestao?: string
}

type Ambiguo = {
  id: string
  sku: string
  nome: string
  marca?: string
  como: string
  estoque: number
}

// PERSISTÊNCIA DA CONFERÊNCIA (pedido 31/12): ele sai da página para fazer
// conciliação ou qualquer outra coisa e, ao voltar, NÃO pode perder o que
// estava bipando. Os itens ficam no servidor (sessão de entrada); aqui só
// guardamos o estado da tela — sessão aberta, nota selecionada e a última
// conferência — para restaurar exatamente como estava ao remontar a página.
type SessaoPersistida = {
  sessaoId: string
  codigoSessao: string
  origin: 'nota' | 'os'
  reference: string
  supplier: string
  notaId: string
  conferencia: any | null
}

const SESSAO_STORAGE_KEY = 'stock_entrada_sessao_v1'

const salvarSessaoPersistida = (s: SessaoPersistida | null) => {
  try {
    if (!s || !s.sessaoId) sessionStorage.removeItem(SESSAO_STORAGE_KEY)
    else sessionStorage.setItem(SESSAO_STORAGE_KEY, JSON.stringify(s))
  } catch (_) {
    // storage cheio/indisponível: a página funciona sem persistência
  }
}

const lerSessaoPersistida = (): SessaoPersistida | null => {
  try {
    const raw = sessionStorage.getItem(SESSAO_STORAGE_KEY)
    if (!raw) return null
    const s = JSON.parse(raw)
    return s && s.sessaoId ? (s as SessaoPersistida) : null
  } catch (_) {
    return null
  }
}

/**
 * ENTRADA DE ESTOQUE — pedido do Raphael em 22/12/2026 (voz).
 *
 * O fluxo que ele descreveu:
 *   1. escolhe a origem: nota recebida ou OS sem nota
 *   2. bipa ou digita o código do fornecedor + quantidade
 *      - o MESMO código soma na linha que já existe
 *      - outro código abre uma linha nova
 *   3. vai bipando e empilhando (o que já bipou fica na lista ao lado)
 *   4. no final clica salvar -> grava, dá entrada no estoque e gera o relatório
 *   5. no relatório: quantidade, LOCALIZAÇÃO, o que está reservado por OS,
 *      e abre a impressão de etiqueta com a quantidade por SKU
 */
export default function StockEntryPage() {
  const [sessaoId, setSessaoId] = useState('')
  const [codigoSessao, setCodigoSessao] = useState('')
  const [origin, setOrigin] = useState<'nota' | 'os'>('nota')
  const [reference, setReference] = useState('')
  const [supplier, setSupplier] = useState('')

  const [itens, setItens] = useState<ItemEntrada[]>([])
  const [codigo, setCodigo] = useState('')
  const [qtd, setQtd] = useState('1')
  const [buscando, setBuscando] = useState(false)
  const [carregando, setCarregando] = useState(false)
  const [salvando, setSalvando] = useState(false)

  const [ambiguos, setAmbiguos] = useState<Ambiguo[] | null>(null)
  const [codigoPendente, setCodigoPendente] = useState('')

  const [relatorio, setRelatorio] = useState<any[] | null>(null)
  const [resumo, setResumo] = useState<{ itens: number; qtd: number } | null>(null)
  const [labelsOpen, setLabelsOpen] = useState(false)
  const [labelProducts, setLabelProducts] = useState<Product[]>([])
  const [labelQuantities, setLabelQuantities] = useState<Record<string, number>>({})

  // CUSTO (regra do dono 31/12/2026): custo digitado na conferência por item
  // (id do item -> valor). Enviado ao finalizar; o backend decide o que gravar
  // (prioridade: digitado > XML da nota > custo atual do produto).
  const [custos, setCustos] = useState<Record<string, string>>({})

  // CONFERENCIA CONTRA A NOTA (pedido 22/12): comparar o que foi bipado com
  // o que a nota diz, na hora da entrada. Acusa o que faltou.
  // FOTO DA OS (22/12): a OS chega fisica junto com a peca. Ele fotografa e
  // anexa aqui; a foto fica guardada na sessao como prova do que chegou.
  const [foto, setFoto] = useState('')
  const [enviandoFoto, setEnviandoFoto] = useState(false)

  // FOTOS QUE CHEGARAM PELO WHATSAPP (22/12): ficam guardadas até a conferência
  // do fechamento. Aqui só lista e anexa à sessão.
  const [fotosWa, setFotosWa] = useState<any[]>([])
  const [fotoWaAberta, setFotoWaAberta] = useState(false)

  const carregarFotosWa = useCallback(async () => {
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/fotos-whatsapp', { method: 'GET' })
      setFotosWa(r.fotos || [])
    } catch (_) {
      // lista auxiliar: se falhar, ele anexa o arquivo na mão
    }
  }, [])

  const usarFotoWa = async (f: any) => {
    if (!sessaoId) return
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/foto-da-lista', {
        method: 'POST',
        body: { session_id: sessaoId, foto_id: f.id },
      })
      setFoto(r.arquivo || r.url || 'whatsapp')
      setFotoWaAberta(false)
      toast({ title: 'Foto da OS anexada', description: 'Veio do WhatsApp.' })
      carregarFotosWa()
    } catch (e: any) {
      toast({ title: 'Erro na foto', description: e?.message || '', variant: 'destructive' })
    }
  }

  const enviarFoto = async (file: File | null) => {
    if (!file || !sessaoId) return
    setEnviandoFoto(true)
    try {
      const fd = new FormData()
      fd.append('photo', file)
      fd.append('session_id', sessaoId)
      const res = await fetch(`${pb.baseUrl}/backend/v1/stock/entrada/foto`, {
        method: 'POST',
        headers: { Authorization: pb.authStore.token },
        body: fd,
      })
      const r = await res.json()
      if (!r.ok) throw new Error(r.error || 'Nao deu para anexar a foto.')
      setFoto(r.photo || '')
      toast({ title: 'Foto da OS anexada', description: r.nome })
    } catch (e: any) {
      toast({ title: 'Erro na foto', description: e?.message || '', variant: 'destructive' })
    } finally {
      setEnviandoFoto(false)
    }
  }

  const [notas, setNotas] = useState<any[]>([])
  const [notaId, setNotaId] = useState('')
  const [conferencia, setConferencia] = useState<any | null>(null)
  const [conferindo, setConferindo] = useState(false)

  // BAIXA MANUAL (22/12): perda, avaria, uso interno, correção de contagem.
  const [bCodigo, setBCodigo] = useState('')
  const [bQtd, setBQtd] = useState('1')
  const [bMotivo, setBMotivo] = useState('perda')
  const [bObs, setBObs] = useState('')
  const [baixando, setBaixando] = useState(false)

  // FICHA DO PRODUTO NA BAIXA MANUAL (23/12): ao digitar/bipar o código, mostra
  // a mesma coisa que a entrada mostra — descrição, localização, estoque e
  // reservado. Rota só de leitura: /backend/v1/stock/produto/consultar.
  const [bProduto, setBProduto] = useState<any | null>(null)
  const [bAmbiguos, setBAmbiguos] = useState<any[]>([])
  const [bBuscando, setBBuscando] = useState(false)

  const consultarBaixa = async (codigo: string) => {
    const c = (codigo || '').trim()
    if (!c) {
      setBProduto(null)
      setBAmbiguos([])
      return
    }
    setBBuscando(true)
    try {
      const r = await pb.send<any>('/backend/v1/stock/produto/consultar', {
        method: 'POST',
        body: { code: c },
      })
      if (r.situacao === 'ambiguo') {
        setBAmbiguos(r.ambiguos || [])
        setBProduto(null)
        return
      }
      setBAmbiguos([])
      setBProduto(r.encontrado ? r.produto : null)
    } catch (_) {
      setBProduto(null)
    } finally {
      setBBuscando(false)
    }
  }

  const escolherAmbiguoBaixa = (p: any) => {
    setBAmbiguos([])
    setBProduto(p)
  }

  const inputRef = useRef<HTMLInputElement>(null)

  const carregarItens = useCallback(async (sid: string) => {
    if (!sid) return
    setCarregando(true)
    try {
      const r = await pb.send<any>(
        `/backend/v1/stock/entrada/itens?session_id=${encodeURIComponent(sid)}`,
        { method: 'GET' },
      )
      setItens(r.itens || [])
    } catch (e: any) {
      toast({
        title: 'Erro ao carregar',
        description: e?.message || 'Tente de novo.',
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }, [])

  const iniciarSessao = async () => {
    try {
      // TRAVA DE DUPLICIDADE (22/12): a mesma OS/nota nao pode dar entrada
      // duas vezes. Pergunta antes de abrir outra sessao com a mesma ref.
      if (reference.trim()) {
        try {
          const d = await pb.send<any>('/backend/v1/stock/entrada/duplicidade', {
            method: 'POST',
            body: { origin, reference, supplier },
          })
          if (d.duplicado) {
            const ok = window.confirm(
              `${d.mensagem}\n\nAbrir outra entrada para a mesma referencia?`,
            )
            if (!ok) return
          }
        } catch (_) {
          // cheque auxiliar: se falhar, a trava do finalizar ainda segura
        }
      }
      const r = await pb.send<any>('/backend/v1/stock/entrada/iniciar', {
        method: 'POST',
        body: { origin, reference, supplier },
      })
      setSessaoId(r.id)
      setCodigoSessao(r.code)
      setItens([])
      setTimeout(() => inputRef.current?.focus(), 100)
    } catch (e: any) {
      toast({
        title: 'Erro ao abrir a entrada',
        description: e?.message || '',
        variant: 'destructive',
      })
    }
  }

  const carregarNotas = useCallback(async () => {
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/notas', { method: 'GET' })
      setNotas(r.notas || [])
    } catch (_) {
      // lista de notas é auxiliar: se falhar, ele confere sem a nota
    }
  }, [])

  // RESTAURAR AO VOLTAR (31/12): se havia uma conferência em curso nesta aba do
  // navegador, reabre a sessão, recarrega os itens bipados do servidor e devolve
  // a nota selecionada + a conferência exatamente como estavam.
  useEffect(() => {
    const salvo = lerSessaoPersistida()
    if (!salvo) return
    setSessaoId(salvo.sessaoId)
    setCodigoSessao(salvo.codigoSessao || '')
    setOrigin(salvo.origin === 'os' ? 'os' : 'nota')
    setReference(salvo.reference || '')
    setSupplier(salvo.supplier || '')
    setNotaId(salvo.notaId || '')
    setConferencia(salvo.conferencia || null)
    carregarItens(salvo.sessaoId)
  }, [carregarItens])

  // Guarda o estado da conferência a cada mudança (sessão, nota, conferência).
  useEffect(() => {
    if (!sessaoId) return
    salvarSessaoPersistida({
      sessaoId,
      codigoSessao,
      origin,
      reference,
      supplier,
      notaId,
      conferencia,
    })
  }, [sessaoId, codigoSessao, origin, reference, supplier, notaId, conferencia])

  const conferir = useCallback(async () => {
    if (!sessaoId) return
    const nid = notaId
    if (!nid) {
      toast({
        title: 'Escolha a nota',
        description: 'Selecione acima qual nota você está recebendo.',
      })
      return
    }
    setConferindo(true)
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/conferir', {
        method: 'POST',
        body: { session_id: sessaoId, nfe_id: nid },
      })
      setConferencia(r)
      if (r?.resumo?.faltando > 0 || r?.resumo?.sem_conciliar > 0) {
        toast({
          title: 'Faltou peça',
          description: `${r.resumo.faltando} peça(s) da nota não foram bipadas.`,
          variant: 'destructive',
        })
      } else {
        toast({ title: 'Conferência ok', description: 'O que foi bipado bate com a nota.' })
      }
    } catch (e: any) {
      toast({ title: 'Erro ao conferir', description: e?.message || '', variant: 'destructive' })
    } finally {
      setConferindo(false)
    }
  }, [sessaoId, notaId])

  const biparEmCursoRef = useRef(false)
  const bipar = async (code: string, productId = '', quantidade = 1) => {
    // Trava contra bipe duplo (23/12): o Enter e o bipe automático podem
    // disparar juntos; sem isso o mesmo código entraria 2 vezes.
    if (biparEmCursoRef.current) return
    biparEmCursoRef.current = true
    try {
      await biparInterno(code, productId, quantidade)
    } finally {
      biparEmCursoRef.current = false
    }
  }

  const biparInterno = async (code: string, productId = '', quantidade = 1) => {
    if (!sessaoId) {
      toast({
        title: 'Abra a entrada primeiro',
        description: 'Escolha nota ou OS e clique em Abrir.',
        variant: 'destructive',
      })
      return
    }
    const c = (code || '').trim()
    if (!c && !productId) return
    setBuscando(true)
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/bipar', {
        method: 'POST',
        body: { session_id: sessaoId, code: c, product_id: productId, quantity: quantidade },
      })
      if (r.situacao === 'ambiguo') {
        setAmbiguos(r.ambiguos || [])
        setCodigoPendente(c)
        return
      }
      if (!r.encontrado) {
        toast({
          title: 'Não achei',
          description: r.mensagem || `Código ${c}`,
          variant: 'destructive',
        })
        return
      }
      toast({ title: r.somou ? 'Somado' : 'Adicionado', description: r.mensagem })
      await carregarItens(sessaoId)
      setCodigo('')
      setQtd('1')
      inputRef.current?.focus()
    } catch (e: any) {
      toast({ title: 'Erro no bipe', description: e?.message || '', variant: 'destructive' })
    } finally {
      setBuscando(false)
    }
  }

  const escolherAmbiguo = async (a: Ambiguo) => {
    setAmbiguos(null)
    await bipar(codigoPendente, a.id, Number(qtd) || 1)
    setCodigoPendente('')
  }

  const ajustarQtd = async (item: ItemEntrada, valor: number) => {
    if (!(valor > 0)) return
    try {
      await pb.send('/backend/v1/stock/entrada/item', {
        method: 'POST',
        body: { item_id: item.id, quantity: valor },
      })
      await carregarItens(sessaoId)
    } catch (e: any) {
      toast({ title: 'Erro', description: e?.message || '', variant: 'destructive' })
    }
  }

  const remover = async (item: ItemEntrada) => {
    try {
      await pb.send('/backend/v1/stock/entrada/remover', {
        method: 'POST',
        body: { item_id: item.id },
      })
      await carregarItens(sessaoId)
    } catch (e: any) {
      toast({ title: 'Erro', description: e?.message || '', variant: 'destructive' })
    }
  }

  // TRAVA DO DONO (31/12/2026): "assim não dá entrada em nota sem o produto ou
  // produto errado — tem que estar casado com produto do CRM". Enquanto houver
  // item DA NOTA sem casar (conferência diz quantos), a finalização fica
  // bloqueada — é na Fila de Revisão que ele casa o item com o produto
  // ("Confirmar e Aprender" ou "Cadastrar a partir do XML"). Itens "fora da
  // nota" (bipado sem item na nota) NÃO bloqueiam.
  const semConciliar = conferencia?.resumo?.sem_conciliar ?? 0
  const bloqueadoPorSemConciliar = semConciliar > 0

  const finalizar = async () => {
    if (!sessaoId) return
    if (bloqueadoPorSemConciliar) {
      toast({
        title: `${semConciliar} item(ns) sem conciliar`,
        description:
          'Todo item da nota precisa estar casado com produto do CRM. Resolva na Fila de Revisão ("Confirmar e Aprender" ou "Cadastrar a partir do XML").',
        variant: 'destructive',
      })
      return
    }
    setSalvando(true)
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/finalizar', {
        method: 'POST',
        body: { session_id: sessaoId, nfe_id: notaId || '', custos: custos },
      })
      // Entrada gravada com sucesso: a conferência desta nota acabou — limpa o
      // estado persistido para não reabrir a sessão finalizada ao voltar.
      salvarSessaoPersistida(null)
      setRelatorio(r.relatorio || [])
      setResumo({ itens: r.total_itens, qtd: r.total_quantidade })
      toast({
        title: 'Entrada gravada',
        description: `${r.total_itens} itens, ${r.total_quantidade} peças no estoque.`,
      })
    } catch (e: any) {
      toast({ title: 'Erro ao finalizar', description: e?.message || '', variant: 'destructive' })
    } finally {
      setSalvando(false)
    }
  }

  // ESTORNO (22/12): desfaz uma entrada ja finalizada — devolve a quantidade ao
  // estoque e grava o movimento `estorno` no historico.
  const estornar = async () => {
    if (!sessaoId) return
    if (!window.confirm('Estornar esta entrada? O estoque volta ao que era antes.')) return
    setSalvando(true)
    try {
      const r = await pb.send<any>('/backend/v1/stock/entrada/estornar', {
        method: 'POST',
        body: { session_id: sessaoId },
      })
      toast({
        title: 'Entrada estornada',
        description: `${r.total_quantidade} peça(s) devolvidas ao estoque de antes.`,
      })
      novaEntrada()
    } catch (e: any) {
      toast({ title: 'Erro ao estornar', description: e?.message || '', variant: 'destructive' })
    } finally {
      setSalvando(false)
    }
  }

  // BAIXA MANUAL (22/12): tira estoque com motivo (perda, avaria, uso interno,
  // correção). Rota: /backend/v1/stock/baixa-manual.
  const baixarManual = async () => {
    const c = bCodigo.trim()
    if (!c) {
      toast({ title: 'Informe o código', variant: 'destructive' })
      return
    }
    setBaixando(true)
    try {
      const r = await pb.send<any>('/backend/v1/stock/baixa-manual', {
        method: 'POST',
        body: {
          code: c,
          product_id: bProduto?.id || '',
          quantity: Number(bQtd) || 1,
          reason: bMotivo,
          notes: bObs,
        },
      })
      if (r.situacao === 'ambiguo') {
        const nomes = (r.ambiguos || [])
          .map((a: any) => `${a.sku} ${a.marca || ''} ${a.nome}`)
          .join('\n')
        toast({ title: 'Código de mais de um produto', description: nomes, variant: 'destructive' })
        return
      }
      if (!r.encontrado) {
        toast({ title: 'Não achei', description: r.mensagem || c, variant: 'destructive' })
        return
      }
      toast({ title: 'Baixa feita', description: r.mensagem })
      setBCodigo('')
      setBQtd('1')
      setBObs('')
      setBProduto(null)
      setBAmbiguos([])
    } catch (e: any) {
      toast({ title: 'Erro na baixa', description: e?.message || '', variant: 'destructive' })
    } finally {
      setBaixando(false)
    }
  }

  const abrirEtiquetas = async () => {
    // carrega os produtos do relatório e abre o modal de etiqueta já com eles,
    // levando a quantidade de etiquetas que ele digitou (às vezes vem 4 peças
    // na mesma embalagem e ele quer UMA etiqueta só)
    const lista: Product[] = []
    const qtds: Record<string, number> = {}
    for (const r of relatorio || []) {
      try {
        const it = itens.find((x) => x.sku === r.sku)
        if (it?.product_id) {
          const p = await getProduct(it.product_id)
          if (p) {
            lista.push(p)
            if (it.labels && it.labels > 0) qtds[p.id] = it.labels
          }
        }
      } catch (_) {
        // produto do relatorio pode ter sido removido — segue sem etiqueta
      }
    }
    setLabelProducts(lista)
    setLabelQuantities(qtds)
    setLabelsOpen(true)
  }

  const novaEntrada = () => {
    salvarSessaoPersistida(null)
    setSessaoId('')
    setCodigoSessao('')
    setReference('')
    setSupplier('')
    setItens([])
    setRelatorio(null)
    setResumo(null)
    setNotaId('')
    setConferencia(null)
  }

  // Produto sem endereco: pede a sugestao de caixa (coluna da montadora, a
  // menos cheia). A rota devolve vazio quando nao reconhece a montadora.
  useEffect(() => {
    const semLoc = itens.filter((i) => !i.location && !i.sugestao)
    if (semLoc.length === 0) return
    let cancelado = false
    ;(async () => {
      for (const it of semLoc) {
        try {
          const r = await pb.send<any>('/backend/v1/stock/endereco/sugerir', {
            method: 'POST',
            body: { product_id: it.product_id },
          })
          if (cancelado) return
          if (r && r.encontrado && r.sugestao && r.sugestao.endereco) {
            setItens((prev) =>
              prev.map((x) => (x.id === it.id ? { ...x, sugestao: r.sugestao.endereco } : x)),
            )
          }
        } catch (_) {
          // sem sugestao: ele escolhe a caixa na mao
        }
      }
    })()
    return () => {
      cancelado = true
    }
  }, [itens])

  useEffect(() => {
    if (sessaoId) carregarNotas()
  }, [sessaoId, carregarNotas])

  // BIPE AUTOMÁTICO (23/12, pedido dele): "quando eu terminar de digitar o 55,
  // ele identificou, ele já dá entrada automático". Ao parar de digitar, consulta
  // o código; só entra sozinho quando acha UM produto (ambíguo abre a escolha).
  const bipandoRef = useRef(false)
  const ultimoTentadoRef = useRef('')
  useEffect(() => {
    const c = codigo.trim()
    if (c !== ultimoTentadoRef.current) ultimoTentadoRef.current = ''
    if (!sessaoId || !c || buscando || bipandoRef.current) return
    // já tentou este mesmo código (ex.: não achou) — não repete sozinho
    if (ultimoTentadoRef.current === c) return
    const timer = setTimeout(async () => {
      try {
        bipandoRef.current = true
        const r = await pb.send<any>('/backend/v1/stock/produto/consultar', {
          method: 'POST',
          body: { code: c },
        })
        if (r.situacao === 'ambiguo') {
          ultimoTentadoRef.current = c
          setAmbiguos(r.ambiguos || [])
          setCodigoPendente(c)
          return
        }
        if (r.encontrado) {
          await bipar(c, '', Number(qtd) || 1)
          setCodigo('')
        } else {
          // não achou no caminho automático: fica quieto (ele pode estar
          // digitando devagar); o aviso só aparece no Enter/Bipar
          ultimoTentadoRef.current = c
        }
      } catch (_) {
        // se falhar, ele ainda pode apertar Enter ou clicar Bipar
      } finally {
        bipandoRef.current = false
      }
    }, 550)
    return () => clearTimeout(timer)
  }, [codigo, sessaoId, buscando])

  const totalQtd = itens.reduce((s, i) => s + Number(i.quantity || 0), 0)

  // ---------------- tela de relatório (depois de finalizar)
  if (relatorio) {
    return (
      <div className="p-6 max-w-5xl mx-auto">
        <div className="flex items-center gap-3 mb-4">
          <CheckCircle2 className="h-7 w-7 text-green-600" />
          <div>
            <h1 className="text-2xl font-bold">Entrada gravada</h1>
            <p className="text-sm text-muted-foreground">
              {codigoSessao} · {resumo?.itens} itens · {resumo?.qtd} peças
            </p>
          </div>
        </div>

        <div className="border rounded-lg overflow-hidden mb-6">
          <table className="w-full text-sm">
            <thead className="bg-muted">
              <tr>
                <th className="text-left p-2">SKU</th>
                <th className="text-left p-2">Descrição</th>
                <th className="text-right p-2">Qtd</th>
                <th className="text-left p-2">Endereço</th>
                <th className="text-right p-2">Etiquetas</th>
                <th className="text-right p-2">Estoque</th>
              </tr>
            </thead>
            <tbody>
              {relatorio.map((r, i) => (
                <tr key={i} className="border-t">
                  <td className="p-2 font-mono">{r.sku}</td>
                  <td className="p-2">{r.nome}</td>
                  <td className="p-2 text-right font-semibold">
                    {r.ja_lancado ? <Badge variant="destructive">já lançado</Badge> : r.quantidade}
                  </td>
                  <td className="p-2">
                    {r.ja_lancado ? (
                      <span className="text-muted-foreground">{r.motivo}</span>
                    ) : r.location ? (
                      <Badge variant="secondary">{r.location}</Badge>
                    ) : (
                      <span className="text-muted-foreground">sem localização</span>
                    )}
                  </td>
                  <td className="p-2 text-right">{r.labels || '—'}</td>
                  <td className="p-2 text-right">
                    {r.estoque_antes} → {r.estoque_depois}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex gap-3">
          <Button onClick={abrirEtiquetas}>
            <Printer className="h-4 w-4 mr-2" /> Imprimir etiquetas
          </Button>
          <Button variant="outline" onClick={novaEntrada}>
            Nova entrada
          </Button>
          <Button variant="outline" onClick={estornar} disabled={salvando}>
            <Undo2 className="h-4 w-4 mr-2" /> Estornar esta entrada
          </Button>
        </div>

        <PrintLabelsModal
          open={labelsOpen}
          onOpenChange={setLabelsOpen}
          initialProducts={labelProducts}
          initialQuantities={labelQuantities}
        />
      </div>
    )
  }

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <Package className="h-7 w-7" />
        <div>
          <h1 className="text-2xl font-bold">Entrada de Estoque</h1>
          <p className="text-sm text-muted-foreground">
            Bipe ou digite o código do fornecedor. O mesmo código soma; outro abre linha nova.
          </p>
        </div>
      </div>

      {!sessaoId ? (
        <div className="border rounded-lg p-4 space-y-4 max-w-xl">
          <div>
            <Label>De onde vem</Label>
            <Select value={origin} onValueChange={(v) => setOrigin(v as 'nota' | 'os')}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="nota">Nota recebida</SelectItem>
                <SelectItem value="os">OS sem nota</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Referência (nº da nota, nº da OS, fornecedor)</Label>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Ex.: 23820 ou PED-0009"
            />
          </div>
          <div>
            <Label>Fornecedor (opcional)</Label>
            <Input
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              placeholder="Ex.: DPA"
            />
          </div>
          <Button onClick={iniciarSessao}>
            <Plus className="h-4 w-4 mr-2" /> Abrir entrada
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 mb-4 text-sm">
            <Badge>{codigoSessao}</Badge>
            <Badge variant="secondary">{origin === 'os' ? 'OS sem nota' : 'Nota recebida'}</Badge>
            {reference && <span className="text-muted-foreground">ref.: {reference}</span>}
            {supplier && <span className="text-muted-foreground">· {supplier}</span>}
          </div>

          {origin === 'os' && (
            <div className="border rounded-lg p-3 mb-4 bg-sky-50/40">
              <Label>Foto da OS (a OS vem fisica junto com a peca)</Label>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <Input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={enviandoFoto}
                  onChange={(e) => enviarFoto(e.target.files?.[0] || null)}
                />
                {foto && <Badge variant="secondary">foto anexada</Badge>}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setFotoWaAberta(true)
                    carregarFotosWa()
                  }}
                >
                  Usar foto do WhatsApp{fotosWa.length > 0 ? ` (${fotosWa.length})` : ''}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                A foto fica guardada nesta entrada. Os itens voce continua bipando ou digitando.
              </p>
            </div>
          )}

          {/* CONFERENCIA CONTRA A NOTA — na hora da entrada */}
          <div className="border rounded-lg p-3 mb-4 bg-amber-50/40">
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[260px]">
                <Label>Conferir com a nota recebida</Label>
                <Select value={notaId} onValueChange={setNotaId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Escolha a nota (nº, fornecedor)" />
                  </SelectTrigger>
                  <SelectContent>
                    {notas.map((n) => (
                      <SelectItem key={n.id} value={n.id}>
                        {n.nfe_number} · {n.supplier_name} · {n.items_count} itens
                        {n.issue_date
                          ? ` · ${String(n.issue_date).slice(8, 10)}/${String(n.issue_date).slice(5, 7)}/${String(n.issue_date).slice(0, 4)}`
                          : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" onClick={conferir} disabled={conferindo || !notaId}>
                {conferindo ? 'Conferindo...' : 'Conferir com a nota'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Compara o que foi bipado com os itens da nota e acusa o que faltou.
            </p>
          </div>

          <div className="flex gap-2 mb-4">
            <div className="flex-1">
              <Label>Código (bipe ou digite)</Label>
              <Input
                ref={inputRef}
                value={codigo}
                onChange={(e) => setCodigo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    bipar(codigo, '', Number(qtd) || 1)
                  }
                }}
                placeholder="SKU, código do fornecedor ou código de barras"
                autoFocus
              />
            </div>
            <div className="w-24">
              <Label>Qtd</Label>
              <Input value={qtd} onChange={(e) => setQtd(e.target.value)} inputMode="numeric" />
            </div>
            <div className="self-end">
              <Button onClick={() => bipar(codigo, '', Number(qtd) || 1)} disabled={buscando}>
                <ScanLine className="h-4 w-4 mr-2" /> {buscando ? '...' : 'Bipar'}
              </Button>
            </div>
          </div>

          <div className="border rounded-lg overflow-hidden mb-4">
            <table className="w-full text-sm">
              <thead className="bg-muted">
                <tr>
                  <th className="text-left p-2">SKU</th>
                  <th className="text-left p-2">SKU fornecedor</th>
                  <th className="text-left p-2">Produto</th>
                  <th className="text-right p-2">Qtd</th>
                  <th className="text-left p-2">Localização</th>
                  <th className="text-right p-2">Reservado</th>
                  <th className="text-right p-2">Etiquetas</th>
                  <th className="text-right p-2">Custo (R$)</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {itens.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-4 text-center text-muted-foreground">
                      {carregando ? 'Carregando...' : 'Nenhum item ainda. Bipe o primeiro código.'}
                    </td>
                  </tr>
                )}
                {itens.map((it) => (
                  <tr key={it.id} className="border-t">
                    <td className="p-2 font-mono">{it.sku || '—'}</td>
                    <td className="p-2 font-mono">{it.supplier_code ? it.supplier_code : '—'}</td>
                    <td className="p-2">{it.nome}</td>
                    <td className="p-2 text-right">
                      <Input
                        key={`${it.id}-${it.quantity}`}
                        className="w-20 ml-auto text-right h-8"
                        defaultValue={it.quantity}
                        onBlur={(e) => {
                          const v = Number(e.target.value)
                          if (v !== it.quantity) ajustarQtd(it, v)
                        }}
                      />
                    </td>
                    <td className="p-2">
                      {it.location ? (
                        <Badge variant="secondary">{it.location}</Badge>
                      ) : it.sugestao ? (
                        <Badge
                          variant="outline"
                          title="Caixa sugerida: coluna da montadora, a com menos produtos"
                        >
                          sug. {it.sugestao}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="p-2 text-right">
                      {it.reservado > 0 ? <Badge variant="destructive">{it.reservado}</Badge> : '—'}
                    </td>
                    <td className="p-2 text-right">
                      <Input
                        className="w-20 ml-auto text-right h-8"
                        type="number"
                        min={0}
                        placeholder="qtd"
                        defaultValue={it.labels || ''}
                        onBlur={async (e) => {
                          const v = Number(e.target.value) || 0
                          if (v === it.labels) return
                          try {
                            await pb.send('/backend/v1/stock/entrada/item', {
                              method: 'POST',
                              body: { item_id: it.id, labels: v },
                            })
                            setItens((prev) =>
                              prev.map((x) => (x.id === it.id ? { ...x, labels: v } : x)),
                            )
                          } catch (_) {
                            // gravacao da quantidade de etiquetas — nao bloqueia a bipagem
                          }
                        }}
                      />
                    </td>
                    <td className="p-2 text-right">
                      <Input
                        className="w-24 ml-auto text-right h-8"
                        type="number"
                        step="0.01"
                        min={0}
                        inputMode="decimal"
                        placeholder={it.unit_cost ? it.unit_cost.toFixed(2) : '0,00'}
                        defaultValue={custos[it.id] ?? ''}
                        aria-label={`Custo do produto ${it.nome}`}
                        onBlur={(e) => {
                          const v = (e.target.value || '').trim()
                          setCustos((prev) => {
                            const next = { ...prev }
                            if (v === '') delete next[it.id]
                            else next[it.id] = v
                            return next
                          })
                        }}
                      />
                    </td>
                    <td className="p-2">
                      <Button variant="ghost" size="sm" onClick={() => remover(it)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {conferencia && (
            <div className="border rounded-lg overflow-hidden mb-4">
              <div className="bg-muted px-3 py-2 text-sm font-semibold flex items-center gap-2">
                Conferência com a nota {conferencia.resumo?.nota}
                <span className="text-xs font-normal text-muted-foreground">
                  {conferencia.resumo?.fornecedor}
                </span>
              </div>
              <div className="p-3 text-sm flex flex-wrap gap-4">
                <span>
                  Itens na nota: <strong>{conferencia.resumo?.itens_nota}</strong>
                </span>
                <span>
                  OK: <strong>{conferencia.resumo?.ok}</strong>
                </span>
                <span
                  className={conferencia.resumo?.faltando > 0 ? 'text-red-700 font-semibold' : ''}
                >
                  Faltando: <strong>{conferencia.resumo?.faltando}</strong>
                </span>
                <span>
                  Veio a mais: <strong>{conferencia.resumo?.a_mais}</strong>
                </span>
                <span>
                  Sem conciliar: <strong>{conferencia.resumo?.sem_conciliar}</strong>
                </span>
                <span>
                  Fora da nota: <strong>{conferencia.resumo?.fora_da_nota}</strong>
                </span>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-muted/60">
                  <tr>
                    <th className="text-left p-2">SKU</th>
                    <th className="text-left p-2">Descrição</th>
                    <th className="text-right p-2">Nota</th>
                    <th className="text-right p-2">Bipado</th>
                    <th className="text-left p-2">Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {(conferencia.linhas || []).map((l: any, i: number) => (
                    <tr key={i} className="border-t">
                      <td className="p-2 font-mono">{l.sku || l.codigo}</td>
                      <td className="p-2">{l.nome || l.descricao}</td>
                      <td className="p-2 text-right">{l.qtd_nota}</td>
                      <td className="p-2 text-right">{l.qtd_bipada}</td>
                      <td className="p-2">
                        {l.situacao === 'ok' ? (
                          <Badge variant="secondary">ok</Badge>
                        ) : l.situacao === 'nao_veio' ? (
                          // RÓTULO (31/12): casou com o catálogo mas ainda não
                          // foi bipado — antes dizia "não veio" (vermelho) e
                          // confundia. O casamento funcionou: é "conciliado".
                          // O que falta bipar fica no resumo "Faltando: N".
                          <Badge
                            variant="outline"
                            className="bg-blue-50 text-blue-700 border-blue-200"
                          >
                            conciliado
                          </Badge>
                        ) : l.situacao === 'faltou' ? (
                          <Badge variant="destructive">faltou</Badge>
                        ) : l.situacao === 'veio_a_mais' ? (
                          <Badge variant="outline">veio a mais</Badge>
                        ) : (
                          <Badge variant="outline">{l.situacao}</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center justify-between">
            <div className="text-sm text-muted-foreground">
              {itens.length} itens · {totalQtd} peças
            </div>
            {bloqueadoPorSemConciliar && (
              <p className="text-sm text-red-700 font-semibold" role="alert">
                {semConciliar} item(ns) sem conciliar — resolva na{' '}
                <a
                  href="/nfe/fila-revisao"
                  className="underline hover:text-red-900"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Fila de Revisão
                </a>{' '}
                ("Confirmar e Aprender" ou "Cadastrar a partir do XML").
              </p>
            )}
            <Button
              onClick={finalizar}
              disabled={salvando || itens.length === 0 || bloqueadoPorSemConciliar}
              aria-label="Finalizar e dar entrada no estoque"
            >
              <Save className="h-4 w-4 mr-2" />{' '}
              {salvando ? 'Gravando...' : 'Finalizar e dar entrada'}
            </Button>
          </div>
        </>
      )}

      {/* BAIXA MANUAL (22/12): tira estoque com motivo — perda, avaria, uso
          interno, correção. Fica na mesma tela da entrada. */}
      <div className="border rounded-lg p-4 mt-6 space-y-3 max-w-3xl">
        <div>
          <h2 className="text-lg font-semibold">Baixa de estoque (manual)</h2>
          <p className="text-xs text-muted-foreground">
            Para perda, avaria, uso interno ou correção de contagem. O que sai fica no histórico.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex-1 min-w-[180px]">
            <Label>Código (SKU, do fornecedor ou de barras)</Label>
            <Input
              value={bCodigo}
              onChange={(e) => {
                setBCodigo(e.target.value)
                if (!e.target.value.trim()) {
                  setBProduto(null)
                  setBAmbiguos([])
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  consultarBaixa(bCodigo)
                }
              }}
              onBlur={() => consultarBaixa(bCodigo)}
              placeholder="Ex.: 3255"
            />
          </div>
          <div className="w-24">
            <Label>Qtd</Label>
            <Input value={bQtd} onChange={(e) => setBQtd(e.target.value)} inputMode="numeric" />
          </div>
          <div className="w-44">
            <Label>Motivo</Label>
            <Select value={bMotivo} onValueChange={setBMotivo}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="perda">Perda</SelectItem>
                <SelectItem value="avaria">Avaria</SelectItem>
                <SelectItem value="uso_interno">Uso interno</SelectItem>
                <SelectItem value="correcao">Correção de contagem</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1 min-w-[160px]">
            <Label>Observação (opcional)</Label>
            <Input
              value={bObs}
              onChange={(e) => setBObs(e.target.value)}
              placeholder="Ex.: caiu no chão"
            />
          </div>
          <Button onClick={baixarManual} disabled={baixando || !bCodigo.trim()}>
            <Undo2 className="h-4 w-4 mr-2" /> {baixando ? '...' : 'Baixar'}
          </Button>
        </div>

        {/* FICHA DO PRODUTO (23/12): igual à da entrada — descrição, localização,
            estoque e reservado — antes de clicar em Baixar. */}
        {bBuscando && <p className="text-xs text-muted-foreground">Buscando…</p>}
        {!bBuscando && bAmbiguos.length > 0 && (
          <div className="border rounded p-2 space-y-1">
            <p className="text-xs font-semibold">
              Este código serve para {bAmbiguos.length} produtos — escolha qual é:
            </p>
            {bAmbiguos.map((a) => (
              <Button
                key={a.id}
                variant="outline"
                size="sm"
                className="w-full justify-start"
                onClick={() => escolherAmbiguoBaixa(a)}
              >
                <span className="font-mono mr-2">{a.sku}</span>
                {a.marca && (
                  <span className="mr-2 text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                    {a.marca}
                  </span>
                )}
                <span className="truncate">{a.nome}</span>
              </Button>
            ))}
          </div>
        )}
        {!bBuscando && bProduto && (
          <div className="border rounded p-3 bg-slate-50/60 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-semibold">{bProduto.sku}</span>
              {bProduto.marca && (
                <span className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                  {bProduto.marca}
                </span>
              )}
              <span className="text-sm">{bProduto.nome}</span>
            </div>
            <div className="flex flex-wrap gap-3 text-xs">
              <span>
                Estoque: <strong>{bProduto.estoque}</strong>
              </span>
              {bProduto.reservado > 0 && (
                <span>
                  Reservado: <strong>{bProduto.reservado}</strong>
                </span>
              )}
              <span>
                Localização:{' '}
                {bProduto.localizacao ? (
                  <Badge variant="secondary">{bProduto.localizacao}</Badge>
                ) : (
                  <span className="text-muted-foreground">sem localização</span>
                )}
              </span>
            </div>
          </div>
        )}
      </div>

      <Dialog open={fotoWaAberta} onOpenChange={setFotoWaAberta}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fotos recebidas no WhatsApp</DialogTitle>
            <DialogDescription>
              As imagens que chegaram no número da empresa ficam guardadas 30 dias. Clique em "Usar
              nesta entrada" para anexar a foto da OS.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-96 overflow-auto">
            {fotosWa.length === 0 && (
              <p className="text-sm text-muted-foreground">Nenhuma foto disponível.</p>
            )}
            {fotosWa.map((f) => (
              <div key={f.id} className="flex items-center gap-3 border rounded p-2">
                <img
                  src={`${window.location.origin}${f.url}`}
                  alt="foto do WhatsApp"
                  className="h-16 w-16 object-cover rounded border"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">
                    {new Date(f.received_at).toLocaleString('pt-BR')}
                    {f.phone ? ` · ...${String(f.phone).slice(-4)}` : ''}
                  </p>
                  {f.caption && <p className="text-sm truncate">{f.caption}</p>}
                </div>
                <Button size="sm" onClick={() => usarFotoWa(f)}>
                  Usar nesta entrada
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!ambiguos} onOpenChange={(o) => !o && setAmbiguos(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Qual é o produto?</DialogTitle>
            <DialogDescription>
              Este código serve para mais de um produto. Escolha qual é.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-80 overflow-auto">
            {(ambiguos || []).map((a) => (
              <Button
                key={a.id}
                variant="outline"
                className="w-full justify-start"
                onClick={() => escolherAmbiguo(a)}
              >
                <span className="font-mono mr-2">{a.sku}</span>
                {a.marca && (
                  <span className="mr-2 text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                    {a.marca}
                  </span>
                )}
                <span className="truncate">{a.nome}</span>
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
