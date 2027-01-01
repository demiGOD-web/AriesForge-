import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { BranchesPage } from './pages/BranchesPage';
import { AccountingPage } from './pages/AccountingPage';
import { DashboardPage } from './pages/DashboardPage';
import { CountReviewPage } from './pages/CountReviewPage';
import { InventoryPage } from './pages/InventoryPage';
import { NotPortedPage } from './pages/NotPortedPage';
import { RegisterPage } from './pages/RegisterPage';
import { REGISTERS } from './registers';
import { FuelPage } from './pages/FuelPage';
import { LoginPage } from './pages/LoginPage';
import { ProductsPage } from './pages/ProductsPage';
import { ProductionPage } from './pages/ProductionPage';
import { PlanningPage } from './pages/PlanningPage';
import { YieldPage } from './pages/YieldPage';
import { ConsumptionPage } from './pages/ConsumptionPage';
import { PurchaseOrdersPage } from './pages/PurchaseOrdersPage';
import { QualityPage } from './pages/QualityPage';
import { RecipesPage } from './pages/RecipesPage';
import { SettingsPage } from './pages/SettingsPage';
import { InvoicesPage } from './pages/InvoicesPage';
import { BankingPage } from './pages/BankingPage';
import { RejectionsPage } from './pages/RejectionsPage';
import { CustomersPage } from './pages/CustomersPage';
import { SalesPage } from './pages/SalesPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { UsersPage } from './pages/UsersPage';

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="auth-page">
        <div className="muted">Checking session...</div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/branches" element={<BranchesPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/stock-counts" element={<CountReviewPage />} />
        <Route path="/recipes" element={<RecipesPage />} />
        <Route path="/production" element={<ProductionPage />} />
        <Route path="/planning" element={<PlanningPage />} />
        <Route path="/yield" element={<YieldPage />} />
        <Route path="/consumption" element={<ConsumptionPage />} />
        <Route path="/quality" element={<QualityPage />} />
        <Route path="/suppliers" element={<SuppliersPage />} />
        <Route path="/purchase-orders" element={<PurchaseOrdersPage />} />
        <Route path="/invoices" element={<InvoicesPage />} />
        <Route path="/banking" element={<BankingPage />} />
        <Route path="/rejections" element={<RejectionsPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="/accounting" element={<AccountingPage />} />
        {(Object.keys(REGISTERS) as Array<keyof typeof REGISTERS>).map((id) => <Route key={id} path={`/${id}`} element={<RegisterPage id={id} />} />)}
        <Route path="/fuel" element={<FuelPage />} />
        <Route path="/supplier-invoices" element={<PurchaseOrdersPage key="invoices" invoicesOnly />} />
        <Route path="/screen/:slug" element={<NotPortedPage />} />
        <Route path="/users" element={<UsersPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}
