import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BookOpen,
  Calculator,
  Boxes,
  Building2,
  ChefHat,
  ClipboardList,
  ClipboardCheck,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Settings,
  ShoppingCart,
  ShieldCheck,
  Sun,
  Truck,
  Users,
  X,
} from 'lucide-react';
import { DEPARTMENTS, screenPath } from '../departments';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', short: 'Home', section: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/branches', label: 'Branches & Locations', short: 'Branches', section: 'Master Data & Stock', icon: Building2 },
  { to: '/products', label: 'Products & Materials', short: 'Items', section: 'Master Data & Stock', icon: Package },
  { to: '/inventory', label: 'Stock Levels', short: 'Stock', section: 'Master Data & Stock', icon: Boxes },
  { to: '/stock-counts', label: 'Stock Count Review', short: 'Counts', section: 'Master Data & Stock', icon: ClipboardCheck },
  { to: '/recipes', label: 'Recipes', short: 'Recipes', section: 'Production', icon: BookOpen },
  { to: '/production', label: 'Production Runs', short: 'Produce', section: 'Production', icon: ChefHat },
  { to: '/planning', label: 'Manufacturing Planning', short: 'Plan', section: 'Production', icon: ClipboardList },
  { to: '/yield', label: 'Yield & Variance', short: 'Yield', section: 'Production', icon: Calculator },
  { to: '/consumption', label: 'Materials Consumption', short: 'Usage', section: 'Production', icon: Boxes },
  { to: '/quality', label: 'Quality Control', short: 'Quality', section: 'Production', icon: ShieldCheck },
  { to: '/rejections', label: 'Rejections', short: 'Waste', section: 'Production', icon: ShieldCheck },
  { to: '/suppliers', label: 'Suppliers', short: 'Suppliers', section: 'Purchasing', icon: Truck },
  { to: '/purchase-orders', label: 'Purchase Orders', short: 'Orders', section: 'Purchasing', icon: ClipboardList },
  { to: '/invoices', label: 'Invoices', short: 'Invoices', section: 'Sales', icon: ShoppingCart },
  { to: '/customers', label: 'Customers', short: 'Clients', section: 'Sales', icon: ShoppingCart },
  { to: '/sales', label: 'Sales & POS', short: 'POS', section: 'Sales', icon: ShoppingCart },
  { to: '/banking', label: 'Banking', short: 'Bank', section: 'Finance', icon: Calculator },
  { to: '/accounting', label: 'Accounting & Finance', short: 'Finance', section: 'Finance', icon: Calculator },
  { to: '/users', label: 'Users', short: 'Users', section: 'System', icon: Users },
  { to: '/settings', label: 'Settings', short: 'Settings', section: 'System', icon: Settings },
];

/** The legacy "Today's workflow" rail, limited to steps that have a screen here. */
const WORKFLOW = [
  { to: '/production', label: 'Produce' },
  { to: '/quality', label: 'Check quality' },
  { to: '/rejections', label: 'Record waste' },
  { to: '/inventory', label: 'Stock & batches' },
  { to: '/sales', label: 'Sell' },
];

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

const FINANCE = ['OWNER', 'ADMIN', 'ACCOUNTANT'];
const BACK_OFFICE = ['OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTANT'];
const ROLE_ONLY: Record<string, string[]> = { '/planning': BACK_OFFICE, '/yield': BACK_OFFICE, '/consumption': BACK_OFFICE, '/accounting': FINANCE, '/banking': FINANCE, '/customers': BACK_OFFICE, '/invoices': BACK_OFFICE, '/inventory': BACK_OFFICE, '/purchase-orders': BACK_OFFICE, '/users': ['OWNER', 'ADMIN', 'MANAGER'], '/supplier-invoices': FINANCE };

export function Layout() {
  const [navFilter, setNavFilter] = useState('');
  const { user, branches, activeBranchId, setActiveBranchId, logout } = useAuth();
  const allowed = NAV_ITEMS.filter((it) => !ROLE_ONLY[it.to] || ROLE_ONLY[it.to].includes(user?.role || ''));
  const { layout, colorMode, toggleColorMode, showDock } = useTheme();
  const location = useLocation();
  const now = useClock();

  const [menuOpen, setMenuOpen] = useState(false);
  const [winHidden, setWinHidden] = useState(false);
  const [winMaximized, setWinMaximized] = useState(false);

  const activeItem = useMemo(() => {
    for (const d of DEPARTMENTS) {
      const s = d.screens.find((x) => screenPath(x) === location.pathname);
      if (s) return { label: s.label, section: d.name };
    }
    return { label: 'Home', section: 'General' };
  }, [location.pathname]);

  // Opening any page from the dock or menu bar brings the Desktop window back.
  useEffect(() => {
    setWinHidden(false);
  }, [location.pathname]);

  const closeMenu = () => setMenuOpen(false);
  const displayName = user?.fullName || user?.name || user?.email || 'User';

  if (layout === 'desktop') {
    const timeStr = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(now);
    const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(now);
    const dayNum = now.getDate();
    const monthStr = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(now);

    return (
      <div className="desk-root">
        <header className="desk-menubar">
          <div className="desk-mb-left">
            <div className="desk-mb-brand">
              <span className="desk-mb-mark">AF</span>
              <span>AriesForge</span>
            </div>
            <nav className="desk-mb-nav" aria-label="Desktop menu bar">
              <NavLink to="/" end className="desk-mb-btn" onClick={() => setWinHidden(false)}>
                Home
              </NavLink>
              <NavLink to="/inventory" className="desk-mb-btn" onClick={() => setWinHidden(false)}>
                Stock
              </NavLink>
              <NavLink to="/production" className="desk-mb-btn" onClick={() => setWinHidden(false)}>
                Production
              </NavLink>
              <NavLink to="/purchase-orders" className="desk-mb-btn" onClick={() => setWinHidden(false)}>
                Orders
              </NavLink>
              <NavLink to="/sales" className="desk-mb-btn" onClick={() => setWinHidden(false)}>
                Sales
              </NavLink>
              <NavLink to="/settings" className="desk-mb-btn" onClick={() => setWinHidden(false)}>
                Settings
              </NavLink>
              <button
                type="button"
                className="desk-mb-btn"
                onClick={() => setWinHidden((h) => !h)}
              >
                {winHidden ? 'Show Window' : 'Show Desktop'}
              </button>
            </nav>
          </div>

          <div className="desk-mb-right">
            {branches.length > 0 ? (
              <select
                className="desk-mb-select"
                aria-label="Active branch"
                value={activeBranchId}
                onChange={(e) => setActiveBranchId(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              className="desk-mb-btn"
              onClick={toggleColorMode}
              aria-label="Toggle colour scheme"
              title="Toggle light / dark"
            >
              {colorMode === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            <span className="desk-clock">{timeStr}</span>
            <button type="button" className="desk-mb-btn" onClick={() => void logout()} title={`Sign out (${displayName})`}>
              <LogOut size={14} />
            </button>
          </div>
        </header>

        <main className="desk-stage">
          <div className="desk-cal" aria-hidden="true">
            <div className="desk-cal-day">{dayName}</div>
            <div className="desk-cal-num">{dayNum}</div>
            <div className="desk-cal-month">{monthStr}</div>
          </div>

          {winHidden ? (
            <div className="desk-empty-desktop">
              <h2>AriesForge Desktop</h2>
              <p>Pick an app from the dock below or restore the active window.</p>
              <button type="button" className="btn btn-primary" onClick={() => setWinHidden(false)}>
                Restore {activeItem.label}
              </button>
            </div>
          ) : (
            <section className={`desk-window ${winMaximized ? 'maximized' : ''}`} aria-label={activeItem.label}>
              <div className="desk-titlebar">
                <div className="desk-lights">
                  <button
                    type="button"
                    className="desk-light desk-light-red"
                    aria-label="Hide window to show desktop"
                    title="Show Desktop"
                    onClick={() => setWinHidden(true)}
                  />
                  <button
                    type="button"
                    className="desk-light desk-light-amber"
                    aria-label="Restore window size"
                    title="Default size"
                    onClick={() => setWinMaximized(false)}
                  />
                  <button
                    type="button"
                    className="desk-light desk-light-green"
                    aria-label="Toggle maximized window"
                    title="Maximize"
                    onClick={() => setWinMaximized((m) => !m)}
                  />
                </div>
                <div className="desk-win-title">{activeItem.label}</div>
                <div className="desk-win-meta">{user?.role}</div>
              </div>
              <div className="desk-win-body">
                <Outlet />
              </div>
            </section>
          )}
        </main>

        {showDock ? (
          <div className="desk-dock-wrap">
            <nav className="desk-dock" aria-label="Application dock">
              {allowed.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className="desk-dock-item"
                    title={item.label}
                    onClick={() => setWinHidden(false)}
                  >
                    <span className="desk-dock-icon">
                      <Icon size={20} />
                    </span>
                    <span>{item.short}</span>
                    <span className="desk-dock-dot" />
                  </NavLink>
                );
              })}
            </nav>
          </div>
        ) : null}
      </div>
    );
  }

  const query = navFilter.trim().toLowerCase();
  const menu = DEPARTMENTS.map((d) => ({
    name: d.name,
    screens: d.screens.filter((s) => (!s.to || !ROLE_ONLY[s.to] || ROLE_ONLY[s.to].includes(user?.role || '')) && (d.name.toLowerCase().includes(query) || s.label.toLowerCase().includes(query))),
  })).filter((d) => d.screens.length > 0);

  // ---- Classic layout (sidebar + topbar + workspace) ----
  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${menuOpen ? 'open' : ''}`}
        onClick={closeMenu}
        aria-hidden="true"
      />
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <div className="brand">
          <img className="brand-logo" src="/af-mark.png" alt="" />
          <div>
            <div className="brand-title">AriesForge</div>
            <div className="brand-kicker">Business Suite</div>
            <div className="brand-sub">{user?.tenantName || user?.tenantSlug || 'ERP Workspace'}</div>
          </div>
        </div>

        <input className="nav-filter" type="search" placeholder="Filter menu" aria-label="Filter menu" value={navFilter} onChange={(e) => setNavFilter(e.target.value)} />
        {navFilter ? null : (
          <div className="workflow">
            <div className="nav-section">Today’s workflow</div>
            {WORKFLOW.filter((w) => allowed.some((it) => it.to === w.to)).map((w, n) => (
              <NavLink key={w.to} to={w.to} className="nav-link" onClick={closeMenu}><span className="step-no">{n + 1}</span><span>{w.label}</span></NavLink>
            ))}
          </div>
        )}

        {menu.map((d) => {
          const current = d.name === activeItem.section;
          return (
            // The key changes with the current department, so that one opens when you move to it.
            <details key={`${d.name}-${current}`} open={query ? true : current || undefined}>
              <summary className="nav-section" style={{ cursor: 'pointer' }}>{d.name}</summary>
              {d.screens.map((s) => {
                const Icon = NAV_ITEMS.find((it) => it.to === s.to)?.icon ?? ClipboardList;
                return (
                  <NavLink key={s.slug} to={screenPath(s)} end className="nav-link" onClick={closeMenu} style={s.to ? undefined : { opacity: 0.55 }}>
                    <Icon size={17} />
                    <span>{s.label}{s.to ? '' : ' (not yet)'}</span>
                  </NavLink>
                );
              })}
            </details>
          );
        })}

        <div className="sidebar-footer">
          <button type="button" className="btn btn-ghost" onClick={toggleColorMode}>
            {colorMode === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            <span>{colorMode === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void logout()}>
            <LogOut size={16} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.history.back()} aria-label="Back">←</button>
            <div className="crumbs">{activeItem.section} / <strong>{activeItem.label}</strong></div>
            <button
              type="button"
              className="btn btn-ghost btn-sm mobile-menu-btn"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label="Toggle navigation"
            >
              {menuOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
            {branches.length > 0 ? (
              <select
                className="select branch-select"
                aria-label="Active branch"
                value={activeBranchId}
                onChange={(e) => setActiveBranchId(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="topbar-right">
            <div className="user-pill">
              <span>{displayName}</span>
              <span className="user-role">{user?.role}</span>
            </div>
          </div>
        </header>

        <main className="page-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
