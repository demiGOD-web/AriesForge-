import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Boxes, Building2, ClipboardList, Package, Truck } from 'lucide-react';
import {
  healthApi,
  inventoryApi,
  procurementApi,
  productsApi,
} from '../api/endpoints';
import { useAuth } from '../context/AuthContext';
import { StatusBadge } from '../components/StatusBadge';

interface SummaryCounts {
  warehouses: number | null;
  products: number | null;
  suppliers: number | null;
  purchaseOrders: number | null;
  stockRows: number | null;
}

export function DashboardPage() {
  const { user, branches } = useAuth();
  const [apiStatus, setApiStatus] = useState<'checking' | 'ok' | 'error'>('checking');
  const [counts, setCounts] = useState<SummaryCounts>({
    warehouses: null,
    products: null,
    suppliers: null,
    purchaseOrders: null,
    stockRows: null,
  });

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        await healthApi.live();
        if (active) setApiStatus('ok');
      } catch {
        if (active) setApiStatus('error');
      }

      const [warehouses, products, suppliers, pos, stock] = await Promise.allSettled([
        inventoryApi.listWarehouses(),
        productsApi.list(),
        procurementApi.listSuppliers(),
        procurementApi.listPurchaseOrders(),
        inventoryApi.listStock(),
      ]);

      if (!active) return;
      setCounts({
        warehouses: warehouses.status === 'fulfilled' ? warehouses.value.length : null,
        products: products.status === 'fulfilled' ? products.value.length : null,
        suppliers: suppliers.status === 'fulfilled' ? suppliers.value.length : null,
        purchaseOrders: pos.status === 'fulfilled' ? pos.value.length : null,
        stockRows: stock.status === 'fulfilled' ? stock.value.length : null,
      });
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  const show = (val: number | null) => (val === null ? '—' : String(val));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Dashboard</h1>
          <p className="page-subtitle">
            Welcome back, {user?.fullName || user?.name || user?.email}. Live data from the NestJS
            backend API.
          </p>
        </div>
        <StatusBadge
          status={apiStatus === 'ok' ? 'OK' : apiStatus === 'error' ? 'INACTIVE' : 'PENDING'}
        />
      </div>

      <div className="stat-grid">
        <Link to="/branches" className="stat-card">
          <div className="stat-label">
            <span>Branches</span>
            <Building2 size={16} />
          </div>
          <div className="stat-value">{branches.length}</div>
          <div className="stat-meta">{show(counts.warehouses)} stock locations</div>
        </Link>

        <Link to="/products" className="stat-card">
          <div className="stat-label">
            <span>Items</span>
            <Package size={16} />
          </div>
          <div className="stat-value">{show(counts.products)}</div>
          <div className="stat-meta">Products &amp; raw materials</div>
        </Link>

        <Link to="/inventory" className="stat-card">
          <div className="stat-label">
            <span>Stock rows</span>
            <Boxes size={16} />
          </div>
          <div className="stat-value">{show(counts.stockRows)}</div>
          <div className="stat-meta">Across active warehouses</div>
        </Link>

        <Link to="/suppliers" className="stat-card">
          <div className="stat-label">
            <span>Suppliers</span>
            <Truck size={16} />
          </div>
          <div className="stat-value">{show(counts.suppliers)}</div>
          <div className="stat-meta">Procurement directory</div>
        </Link>

        <Link to="/purchase-orders" className="stat-card">
          <div className="stat-label">
            <span>Purchase orders</span>
            <ClipboardList size={16} />
          </div>
          <div className="stat-value">{show(counts.purchaseOrders)}</div>
          <div className="stat-meta">Server-validated POs</div>
        </Link>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Architecture Status</h2>
        </div>
        <div className="card-body">
          <p className="mb-12">
            This new React + Vite + TypeScript client talks directly to the NestJS + Prisma +
            PostgreSQL backend (<span className="mono">/api/*</span>). There is no{' '}
            <span className="mono">AFState.db</span>, no <span className="mono">app-main.js</span>{' '}
            bundle, and no <span className="mono">localStorage</span> persistence.
          </p>
          <p className="muted">
            Vertical slice 1 (Auth, Branches &amp; Locations, Products &amp; Materials, Stock
            Levels, Suppliers, and Purchase Orders) is wired up. Next slices can add Sales/POS,
            Production &amp; Recipes, Accounting, People/Payroll, Fleet, Maintenance, and Quality.
          </p>
        </div>
      </div>
    </div>
  );
}
