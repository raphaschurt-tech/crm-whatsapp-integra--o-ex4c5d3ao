import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/hooks/use-toast'
import { formatCurrency } from '@/lib/whatsapp'
import { createProductFromItem } from '@/services/financial'
import type { NfePriceQueueItem } from '@/types/crm'

export interface NfeCadastrarProdutoFormProps {
  item: NfePriceQueueItem
  onBack: () => void
  onSaved: () => void
}

// Formulário "Cadastrar a partir do XML" dentro do modal de Reconciliação de Item.
// Cria o produto ativo, grava o aprendizado (CNPJ + cProd -> SKU) e reconcilia o item.
export function NfeCadastrarProdutoForm({ item, onBack, onSaved }: NfeCadastrarProdutoFormProps) {
  const { toast } = useToast()
  const [name, setName] = useState(item.description || '')
  const [ncm, setNcm] = useState((item.ncm || '').replace(/\D/g, ''))
  const [ean, setEan] = useState('')
  const [brand, setBrand] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!name.trim() || saving) return
    setSaving(true)
    try {
      const res = await createProductFromItem(item.id, {
        name: name.trim(),
        brand: brand.trim(),
        ean: ean.trim(),
        ncm: ncm.trim(),
        supplier_code: item.supplier_code || '',
      })
      if (res.success) {
        toast({
          title: 'Produto cadastrado!',
          description: `SKU ${res.sku} criado e item reconciliado. Aprendizado registrado para as próximas notas.`,
        })
        onSaved()
      } else {
        toast({
          title: 'Erro ao cadastrar',
          description: res.error || 'Falha ao cadastrar produto a partir do XML.',
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      toast({
        title: 'Erro',
        description: err?.message || 'Falha na requisição.',
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 py-2" noValidate>
      <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs text-slate-700">
        <div className="font-bold text-slate-800">Dados do item no XML</div>
        <div className="grid grid-cols-2 gap-2 mt-2 text-[11px]">
          <div>
            Código do fornecedor (cProd): <strong>{item.supplier_code || '-'}</strong>
          </div>
          <div>
            Custo real NF: <strong>{formatCurrency(item.unit_cost)}</strong>
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="cadx-name" className="text-xs font-bold text-slate-700">
          Descrição do produto
        </Label>
        <Input
          id="cadx-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          autoComplete="off"
          className="h-9 text-xs"
        />
        <p className="text-[10px] text-slate-400">
          Vem da descrição do XML; pode ser editada antes de salvar.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="space-y-1">
          <Label htmlFor="cadx-brand" className="text-xs font-bold text-slate-700">
            Marca
          </Label>
          <Input
            id="cadx-brand"
            type="text"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            autoComplete="off"
            className="h-9 text-xs"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cadx-ncm" className="text-xs font-bold text-slate-700">
            NCM
          </Label>
          <Input
            id="cadx-ncm"
            type="text"
            inputMode="numeric"
            maxLength={8}
            value={ncm}
            onChange={(e) => setNcm(e.target.value)}
            autoComplete="off"
            className="h-9 text-xs font-mono"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cadx-ean" className="text-xs font-bold text-slate-700">
            Código de barras (EAN) — opcional
          </Label>
          <Input
            id="cadx-ean"
            type="text"
            inputMode="numeric"
            value={ean}
            onChange={(e) => setEan(e.target.value)}
            autoComplete="off"
            className="h-9 text-xs font-mono"
          />
        </div>
      </div>

      <div className="flex justify-between gap-2 pt-2">
        <Button type="button" variant="outline" size="sm" onClick={onBack} disabled={saving}>
          Voltar à busca
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={saving || !name.trim()}
          className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
        >
          {saving ? 'Cadastrando...' : 'Cadastrar produto e reconciliar'}
        </Button>
      </div>
    </form>
  )
}
