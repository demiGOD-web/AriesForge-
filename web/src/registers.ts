/** View-only screens: each table is one server list. The server decides who may read it. */
export interface Column { key: string; label: string; type?: 'date' | 'number' | 'yesno' | 'count' }
export interface Table { title: string; path: string; field?: string; columns: Column[] }
export interface Register { title: string; tables: Table[] }

/** "key:Label" or "key:Label:type", separated by |. */
function cols(spec: string): Column[] {
  return spec.split('|').map((part) => {
    const [key, label, type] = part.split(':');
    return { key, label, type: type as Column['type'] };
  });
}

export const REGISTERS = {
  lots: { title: 'Batch', tables: [{ title: 'Batches in stock', path: '/lots', columns: cols('no:Batch|product.name:Item|warehouse.name:Location|quantity:Quantity:number|product.unit:Unit|expiryAt:Expires:date|quality:Quality|expired:Expired:yesno') }] },
  transfers: { title: 'Stock Entry (transfers)', tables: [{ title: 'Transfers', path: '/transfers', columns: cols('no:Number|from.name:From|to.name:To|status:Status|sentAt:Sent:date|receivedAt:Received:date|discrepancy:Discrepancy') }] },
  'supplier-invoices': { title: 'Supplier invoices', tables: [{ title: 'Invoices', path: '/procurement/supplier-bills', columns: cols('invoiceNumber:Number|supplier.name:Supplier|invoiceDate:Date:date|dueDate:Due:date|currencyCode:Currency|total:Total:number|amountPaid:Paid:number|status:Status') }] },
  equipment: { title: 'Equipment and jobs', tables: [
    { title: 'Equipment', path: '/maintenance/equipment', columns: cols('code:Code|name:Name|type:Type|status:Status|lastServiceOn:Last service:date|openJobs:Open jobs:number') },
    { title: 'Jobs', path: '/maintenance/work-orders', columns: cols('no:Number|title:Job|kind:Kind|priority:Priority|status:Status|openedAt:Opened:date|dueOn:Due:date') },
  ] },
  deliveries: { title: 'Deliveries', tables: [{ title: 'Deliveries', path: '/fleet/deliveries', columns: cols('no:Number|date:Date:date|status:Status|stops:Stops:count') }] },
  fleet: { title: 'Routes and fleet', tables: [
    { title: 'Routes', path: '/fleet/routes', columns: cols('code:Code|name:Name|stops:Stops:count|isActive:In use:yesno') },
    { title: 'Vehicles', path: '/fleet/vehicles', columns: cols('code:Code|name:Name|plate:Plate|onRoad:On the road:yesno|serviceDueOn:Service due:date|insuranceExpiresOn:Insurance ends:date') },
  ] },
  audit: { title: 'Audit trail', tables: [{ title: 'Latest entries', path: '/audit', columns: cols('createdAt:Date:date|action:Action|entityType:Record type|entityId:Record|actorUserId:User') }] },
  receivables: { title: 'Receivables', tables: [{ title: 'Customer accounts', path: '/receivables/customers', columns: cols('name:Customer|balance:Balance:number|creditLimit:Credit limit:number|available:Available:number|overLimit:Over limit:yesno') }] },
  ageing: { title: 'Ageing', tables: [{ title: 'Money owed by age', path: '/receivables/ageing', field: 'customers', columns: cols('name:Customer|owed:Owed:number|current:0–30 days:number|days31to60:31–60 days:number|days61to90:61–90 days:number|over90:Over 90 days:number') }] },
} satisfies Record<string, Register>;
