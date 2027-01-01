/**
 * The department menu, screen for screen as in the legacy app.
 * A screen with `to` has a page in this app; one without has not been ported yet.
 * This only arranges the menu. Access is enforced by the server.
 */
export interface Screen { label: string; to?: string; slug: string }
export interface Department { name: string; screens: Screen[] }

/** "Label" is not ported yet; "Label>/path" links to an existing page. */
function dept(name: string, list: string): Department {
  return {
    name,
    screens: list.split(';').map((entry) => {
      const [label, to] = entry.trim().split('>');
      return { label, to, slug: label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') };
    }),
  };
}

export const DEPARTMENTS: Department[] = [
  dept('General', 'Home>/; Action center; Executive intelligence; Chart widgets; Projects & Tasks; Team chat; Transit; Modules; Workflow overview'),
  dept('Production', 'Production runs>/production; Recipes>/recipes; Slices, Combos & Icing; Manufacturing planning>/planning; Production Yield & Variance>/yield; Materials consumption>/consumption; Departments (Bakery and Confectionery)>/departments'),
  dept('Warehouse', 'Stock>/inventory; Demand forecast; Procurement>/purchase-orders; Goods received; Supplier returns; Market runs; Supplier performance; Landed cost; Suppliers>/suppliers; Stock Entry (transfers and adjustments)>/transfers; Reorder Level; Batch>/lots; Traceability; Stock Reconciliation>/stock-counts; Reservations; Material Request; Products & Materials>/products'),
  dept('QA/QC', 'Rejections>/rejections; QA/QC incidents>/quality; Quality intelligence; Rework; Waste dashboard; Reports'),
  dept('Finance and Accounting', 'Finance overview>/accounting; Expenses; Supplier invoices>/supplier-invoices; Payables; Receivables>/receivables; VAT; Currencies; Fixed assets; Bank and cash>/banking; Journal entries; Chart of accounts; Period close; Cost of waste; Fuel approvals>/fuel; Statements; General ledger; Ageing>/ageing; Cash and profit; Inventory and cost of sales; Cash plan; Budget vs actual; Profitability; Recipe costing'),
  dept('Auditor', 'Audit trail>/audit; Audit findings'),
  dept('Admin', 'Users>/users; Department access; Locations>/branches; Reason codes; Import Inventory; Workflow automation; Packages; Website; API Integrations; Settings>/settings'),
  dept('Logistics', 'Deliveries>/deliveries; Routes and fleet>/fleet; Live Fleet; Fleet and costs; Logistics dashboard; Logistics overview; Distribution reports'),
  dept('People (HR)', 'Staff; Roster and attendance; Payroll; HR overview; Employees; Leave; Recruitment; Performance reviews; Records and training'),
  dept('Maintenance', 'Equipment and jobs>/equipment'),
  dept('Till POS', 'Point of Sale>/sales; Sales Register'),
  dept('CRM', 'CRM>/customers; Sales Order; Price List; Cake orders; Invoices>/invoices'),
];

export const screenPath = (s: Screen) => s.to ?? `/screen/${s.slug}`;
