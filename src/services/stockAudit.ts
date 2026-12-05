import pb from '@/lib/pocketbase/client'

export type AuditAmbigua = {
  id: string
  sku: string
  nome: string
  local: string
  como: string
}

export type AuditScanResult = {
  ok: boolean
  scan_id?: string
  encontrado: boolean
  sku?: string
  nome?: string
  localizacao_cadastrada?: string
  // 'ambiguo' = o codigo serve para mais de um produto e a localizacao nao
  // desempatou. Nesse caso NAO se escolhe: a tela pergunta qual e.
  situacao: 'ok' | 'fora' | 'sem_local' | 'nao_encontrado' | 'ambiguo'
  como_achou?: string
  ambiguos?: AuditAmbigua[]
  mensagem: string
}

export type AuditItem = {
  produto_id: string
  sku: string
  nome: string
  local_bipada: string
  local_cadastro: string
  qtd_bipada: number
  estoque_cadastro?: number
  situacao: 'ok' | 'fora' | 'falta' | 'sobra' | 'sem_local'
  motivo: string
}

export type AuditReport = {
  ok: boolean
  sessao: { id: string; codigo: string }
  resumo: {
    localizacoes: number
    bipes: number
    produtos: number
    fora: number
    falta: number
    sobra: number
    sem_localizacao: number
    codigos_desconhecidos: number
    cadastro_nao_bipado: number
  }
  localizacoes: string[]
  fora: AuditItem[]
  falta: AuditItem[]
  sobra: AuditItem[]
  sem_localizacao: AuditItem[]
  conferem: AuditItem[]
  codigos_desconhecidos: { codigo: string; local: string; quando: string }[]
  cadastro_nao_bipado: { sku: string; nome: string; local: string; estoque: number }[]
}

export const iniciarAuditoria = (notes = '') =>
  pb.send<{ ok: boolean; id: string; code: string }>('/backend/v1/stock/auditoria/iniciar', {
    method: 'POST',
    body: { notes },
  })

export const biparCodigo = (session_id: string, location: string, code: string, quantity = 1) =>
  pb.send<AuditScanResult>('/backend/v1/stock/auditoria/bipar', {
    method: 'POST',
    body: { session_id, location, code, quantity },
  })

// Quando o codigo e ambiguo, ele escolhe qual produto e. A escolha vira uma
// leitura normal naquela localizacao.
export const biparProdutoEscolhido = (
  session_id: string,
  location: string,
  productId: string,
  code = '',
) =>
  pb.send<AuditScanResult>('/backend/v1/stock/auditoria/bipar', {
    method: 'POST',
    body: { session_id, location, code: code || productId, product_id: productId },
  })

export const fecharAuditoria = (session_id: string) =>
  pb.send<AuditReport>('/backend/v1/stock/auditoria/fechar', {
    method: 'POST',
    body: { session_id },
  })

export const andamentoAuditoria = (session_id: string) =>
  pb.send<{
    ok: boolean
    total_bipes: number
    por_localizacao: Record<
      string,
      { bipes: number; ok: number; fora: number; sem_local: number; nao_achado: number }
    >
    ultimos: {
      codigo: string
      local: string
      sku: string
      nome: string
      situacao: string
      achou: boolean
    }[]
  }>(`/backend/v1/stock/auditoria/andamento?session_id=${encodeURIComponent(session_id)}`, {
    method: 'GET',
  })
