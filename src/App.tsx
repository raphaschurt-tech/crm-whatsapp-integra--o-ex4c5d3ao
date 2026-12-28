import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './hooks/use-auth'
import { TabsProvider } from './contexts/TabsContext'
import { ProtectedRoute } from './components/ProtectedRoute'
import Layout from './components/Layout'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import CustomerList from './pages/Customers/CustomerList'
import CustomerForm from './pages/Customers/CustomerForm'
import CustomerDetail from './pages/Customers/CustomerDetail'
import PipelineBoard from './pages/Pipeline/PipelineBoard'
import QuoteList from './pages/Quotes/QuoteList'
import QuoteForm from './pages/Quotes/QuoteForm'
import QuoteDetail from './pages/Quotes/QuoteDetail'
import OrderList from './pages/Orders/OrderList'
import ProductList from './pages/Stock/ProductList'
import ProductForm from './pages/Stock/ProductForm'
import ProductDetail from './pages/Stock/ProductDetail'
import FamilyList from './pages/Stock/FamilyList'
import PipelineCompras from './pages/PipelineCompras/PipelineCompras'
import Atendimento from './pages/WhatsApp/Atendimento'
import AtendimentoMetricasPage from './pages/WhatsApp/AtendimentoMetricasPage'
import MensagensProgramadasPage from './pages/WhatsApp/MensagensProgramadasPage'
import RHFuncionariosPage from './pages/RH/RHFuncionariosPage'
import RHValeTransportePage from './pages/RH/RHValeTransportePage'
import RHReciboValePage from './pages/RH/RHReciboValePage'
import RHDocumentosPage from './pages/RH/RHDocumentosPage'
import RHRecibosPage from './pages/RH/RHRecibosPage'
import UserList from './pages/Users/UserList'
import SettingsPage from './pages/Settings/SettingsPage'
import { ConfigEmailPage } from './pages/Config/ConfigEmailPage'
import OrcamentoPublicoPage from './pages/Public/OrcamentoPublicoPage'
import ProductionOrderList from './pages/Stock/ProductionOrderList'
import StockAuditPage from './pages/Stock/StockAuditPage'
import StockEntryPage from './pages/Stock/StockEntryPage'
import ServicesPage from './pages/Services/ServicesPage'
import FinancialPage from './pages/Financial/FinancialPage'
import FinancialReportsPage from './pages/Financial/FinancialReportsPage'
import RHCustoPessoalPage from './pages/RH/RHCustoPessoalPage'
import ReportsPage from './pages/Reports/ReportsPage'
import NiboPage from './pages/Financial/NiboPage'
import ContasPagarPage from './pages/Financial/ContasPagarPage'
import ContasReceberPage from './pages/Financial/ContasReceberPage'
import { BankAccountsPage } from './pages/Financial/BankAccountsPage'
import { BankReconciliationPage } from './pages/Financial/BankReconciliationPage'
import NfeFilaRevisaoPage from './pages/Financial/NfeFilaRevisaoPage'
import NfeNotasPage from './pages/Financial/NfeNotasPage'
import FiscalManifestacaoPage from './pages/Financial/FiscalManifestacaoPage'
import FiscalOsNotaPage from './pages/Financial/FiscalOsNotaPage'
import IntegrationTasksPage from './pages/Financial/IntegrationTasksPage'
import FiscalEmissaoPage from './pages/Financial/FiscalEmissaoPage'
import NotFound from './pages/NotFound'
import ErrorBoundary from './components/ErrorBoundary'
import { Toaster } from './components/ui/toaster'
export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <TabsProvider>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/orcamento/:token" element={<OrcamentoPublicoPage />} />

              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<Navigate to="/dashboard" replace />} />
                <Route path="dashboard" element={<Dashboard />} />
                <Route path="clientes" element={<CustomerList />} />
                <Route path="clientes/novo" element={<CustomerForm />} />
                <Route path="clientes/:id" element={<CustomerDetail />} />
                <Route path="clientes/:id/editar" element={<CustomerForm />} />
                <Route path="funil" element={<PipelineBoard />} />
                <Route path="orcamentos" element={<QuoteList />} />
                <Route path="orcamentos/novo" element={<QuoteForm />} />
                <Route path="orcamentos/:id" element={<QuoteDetail />} />
                <Route path="orcamentos/:id/editar" element={<QuoteForm />} />
                <Route path="pedidos" element={<OrderList />} />
                <Route path="produtos" element={<ProductList />} />
                <Route path="produtos/novo" element={<ProductForm />} />
                <Route path="produtos/:id" element={<ProductDetail />} />
                <Route path="produtos/:id/editar" element={<ProductForm />} />
                <Route path="estoque/auditoria" element={<StockAuditPage />} />
                <Route path="estoque/entrada" element={<StockEntryPage />} />
                <Route path="familias" element={<FamilyList />} />
                <Route path="servicos" element={<ServicesPage />} />
                <Route path="ordens-producao" element={<ProductionOrderList />} />
                <Route path="pipeline-compras" element={<PipelineCompras />} />
                <Route
                  path="financeiro"
                  element={
                    <ProtectedRoute adminOnly>
                      <FinancialPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/pagar"
                  element={
                    <ProtectedRoute adminOnly>
                      <ContasPagarPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/receber"
                  element={
                    <ProtectedRoute adminOnly>
                      <ContasReceberPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/contas-bancarias"
                  element={
                    <ProtectedRoute adminOnly>
                      <BankAccountsPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="relatorios" element={<Navigate to="/relatorios/vendas" replace />} />
                <Route
                  path="relatorios/:tab"
                  element={
                    <ProtectedRoute adminOnly>
                      <ReportsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/nibo"
                  element={
                    <ProtectedRoute adminOnly>
                      <NiboPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/relatorios"
                  element={
                    <ProtectedRoute adminOnly>
                      <FinancialReportsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/manifestacao"
                  element={
                    <ProtectedRoute adminOnly>
                      <FiscalManifestacaoPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/os-nota"
                  element={
                    <ProtectedRoute adminOnly>
                      <FiscalOsNotaPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/fila-integracao"
                  element={
                    <ProtectedRoute adminOnly>
                      <IntegrationTasksPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/emissao"
                  element={
                    <ProtectedRoute adminOnly>
                      <FiscalEmissaoPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="financeiro/conciliacao"
                  element={
                    <ProtectedRoute adminOnly>
                      <BankReconciliationPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="nfe/fila-revisao"
                  element={
                    <ProtectedRoute adminOnly>
                      <NfeFilaRevisaoPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="nfe/notas"
                  element={
                    <ProtectedRoute adminOnly>
                      <NfeNotasPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="whatsapp" element={null} />
                <Route
                  path="mensagens-programadas"
                  element={
                    <ProtectedRoute adminOnly>
                      <MensagensProgramadasPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="atendimento/metricas"
                  element={
                    <ProtectedRoute adminOnly>
                      <AtendimentoMetricasPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="rh"
                  element={
                    <ProtectedRoute adminOnly>
                      <RHFuncionariosPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="rh/vale-transporte"
                  element={
                    <ProtectedRoute adminOnly>
                      <RHValeTransportePage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="rh/recibo-vale"
                  element={
                    <ProtectedRoute adminOnly>
                      <RHReciboValePage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="rh/documentos"
                  element={
                    <ProtectedRoute adminOnly>
                      <RHDocumentosPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="rh/custo-pessoal"
                  element={
                    <ProtectedRoute adminOnly>
                      <RHCustoPessoalPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="rh/recibos"
                  element={
                    <ProtectedRoute adminOnly>
                      <RHRecibosPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="usuarios" element={<UserList />} />
                <Route path="configuracoes" element={<SettingsPage />} />
                <Route
                  path="configuracoes/email"
                  element={
                    <ProtectedRoute adminOnly>
                      <ConfigEmailPage />
                    </ProtectedRoute>
                  }
                />
              </Route>

              <Route path="*" element={<NotFound />} />
            </Routes>
            <Toaster />
          </TabsProvider>
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  )
}

export default App
