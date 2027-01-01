/** Register screens: each table is one server list. The server decides who may read and change it. */
type Data = Record<string, unknown>;
export interface Field { key: string; label: string; type?: 'number'; options?: string[]; optional?: boolean; from?: string }
export interface Action { label: string; method: 'POST' | 'PUT' | 'PATCH'; path: (r: Data) => string; roles: string[]; when?: (r: Data) => boolean; fields?: Field[]; body?: (r: Data, values: Data) => Data }
export interface Column { key: string; label: string; type?: 'date' | 'number' | 'yesno' | 'count' }
export interface Table { title: string; path: string; field?: string; columns: Column[]; actions?: Action[]; create?: Create }
/** `list` fills a drop-down from the server. `multi` sends an array; `lines` sends item and quantity rows. */
export interface Input { key: string; label: string; type?: 'number' | 'date' | 'multi' | 'lines'; options?: string[]; list?: string; optional?: boolean }
export interface Create { label: string; path: string; fields: Input[]; body?: (values: Record<string, unknown>) => Record<string, unknown> }
export interface Register { title: string; tables: Table[] }

/** "key:Label" or "key:Label:type", separated by |. */
function cols(spec: string): Column[] {
  return spec.split('|').map((part) => {
    const [key, label, type] = part.split(':');
    return { key, label, type: type as Column['type'] };
  });
}

const MANAGE = ['OWNER', 'ADMIN', 'MANAGER'];
const ANY = [...MANAGE, 'ACCOUNTANT', 'STAFF'];
const BOOKS = ['OWNER', 'ADMIN', 'ACCOUNTANT'];
const REASON: Field = { key: 'reason', label: 'Reason' };
const is = (...statuses: string[]) => (r: Data) => statuses.includes(String(r.status));

const quality = (label: string, value: string): Action => ({ label, method: 'PATCH', path: (r) => `/lots/${r.id}/quality`, roles: MANAGE, when: (r) => r.quality !== value,
  fields: [{ key: 'note', label: 'Note', optional: true }], body: (_r, v) => ({ ...v, quality: value }) });
const post = (base: string, label: string, verb: string, roles: string[], when: Action['when'], fields?: Field[]): Action =>
  ({ label, method: 'POST', path: (r) => `${base}/${r.id}/${verb}`, roles, when, fields });
const toggle = (base: string, key: string): Action[] => [true, false].map((on) => ({ label: on ? 'Put in use' : 'Take out of use', method: 'PATCH', path: (r) => `${base}/${r.id}`, roles: MANAGE,
  when: (r) => r[key] === !on, body: () => ({ isActive: on }) }));

export const REGISTERS = {
  departments: { title: 'Departments', tables: [{ title: 'Production departments', path: '/production/departments', columns: cols('name:Department|isActive:In use:yesno'), actions: toggle('/production/departments', 'isActive') }] },
  lots: { title: 'Batch', tables: [{ title: 'Batches in stock', path: '/lots', columns: cols('no:Batch|product.name:Item|warehouse.name:Location|quantity:Quantity:number|product.unit:Unit|expiryAt:Expires:date|quality:Quality|expired:Expired:yesno'), actions: [quality('Hold', 'HOLD'), quality('Release', 'RELEASED'), quality('Reject', 'REJECTED')] }] },
  transfers: { title: 'Stock Entry (transfers)', tables: [{ title: 'Transfers', path: '/transfers', columns: cols('no:Number|from.name:From|to.name:To|status:Status|sentAt:Sent:date|receivedAt:Received:date|discrepancy:Discrepancy'), actions: [
    post('/transfers', 'Receive in full', 'receive', MANAGE, is('IN_TRANSIT')),
    post('/transfers', 'Cancel', 'cancel', MANAGE, is('IN_TRANSIT'), [{ ...REASON, optional: true }]),
  ] }] },
  equipment: { title: 'Equipment and jobs', tables: [
    { title: 'Equipment', path: '/maintenance/equipment', columns: cols('code:Code|name:Name|type:Type|status:Status|lastServiceOn:Last service:date|openJobs:Open jobs:number') },
    { title: 'Jobs', path: '/maintenance/work-orders', columns: cols('no:Number|title:Job|kind:Kind|priority:Priority|status:Status|openedAt:Opened:date|dueOn:Due:date'), actions: [
      post('/maintenance/work-orders', 'Start', 'start', MANAGE, is('OPEN')),
      post('/maintenance/work-orders', 'Complete', 'complete', MANAGE, is('IN_PROGRESS'), [{ key: 'cost', label: 'Cost', type: 'number' }, { key: 'notes', label: 'Notes', optional: true }]),
      post('/maintenance/work-orders', 'Cancel', 'cancel', MANAGE, is('OPEN', 'IN_PROGRESS'), [REASON]),
    ] },
  ] },
  deliveries: { title: 'Deliveries', tables: [{ title: 'Deliveries', path: '/fleet/deliveries', columns: cols('no:Number|date:Date:date|status:Status|stops:Stops:count'), actions: [
    post('/fleet/deliveries', 'Mark ready', 'ready', ANY, is('PLANNED')),
    post('/fleet/deliveries', 'Dispatch', 'dispatch', MANAGE, is('PLANNED', 'READY')),
    post('/fleet/deliveries', 'Cancel', 'cancel', MANAGE, is('PLANNED', 'READY', 'OUT'), [REASON]),
  ] }] },
  fleet: { title: 'Routes and fleet', tables: [
    { title: 'Routes', path: '/fleet/routes', columns: cols('code:Code|name:Name|stops:Stops:count|isActive:In use:yesno'), actions: [...toggle('/fleet/routes', 'isActive')] },
    { title: 'Vehicles', path: '/fleet/vehicles', columns: cols('code:Code|name:Name|plate:Plate|onRoad:On the road:yesno|serviceDueOn:Service due:date|insuranceExpiresOn:Insurance ends:date'), actions: [...toggle('/fleet/vehicles', 'isActive')] },
  ] },
  audit: { title: 'Audit trail', tables: [{ title: 'Latest entries', path: '/audit', columns: cols('createdAt:Date:date|action:Action|entityType:Record type|entityId:Record|actorUserId:User') }] },
  receivables: { title: 'Receivables', tables: [{ title: 'Customer accounts', path: '/receivables/customers', columns: cols('name:Customer|balance:Balance:number|creditLimit:Credit limit:number|available:Available:number|overLimit:Over limit:yesno'), actions: [
    { label: 'Receive payment', method: 'POST', path: () => '/receivables/payments', roles: BOOKS,
      fields: [{ key: 'amount', label: 'Amount', type: 'number' }, { key: 'method', label: 'Method', options: ['CASH', 'CARD', 'TRANSFER', 'MOBILE', 'OTHER'] }, { key: 'reference', label: 'Reference', optional: true }],
      body: (r, v) => ({ ...v, customerId: r.customerId ?? r.id }) },
    { label: 'Credit limit', method: 'PUT', path: (r) => `/receivables/customers/${r.customerId ?? r.id}/credit-limit`, roles: BOOKS,
      fields: [{ key: 'creditLimit', label: 'Credit limit (blank = no limit)', type: 'number', optional: true, from: 'creditLimit' }], body: (_r, v) => ({ creditLimit: v.creditLimit ?? null }) },
  ] }] },
  ageing: { title: 'Ageing', tables: [{ title: 'Money owed by age', path: '/receivables/ageing', field: 'customers', columns: cols('name:Customer|owed:Owed:number|current:0–30 days:number|days31to60:31–60 days:number|days61to90:61–90 days:number|over90:Over 90 days:number') }] },
} satisfies Record<string, Register>;

const PLACES = '/inventory/warehouses';
const f = (key: string, label: string, extra: Partial<Input> = {}): Input => ({ key, label, ...extra });
const opt: Partial<Input> = { optional: true };
const day: Partial<Input> = { type: 'date', optional: true };

/** "New ..." forms, by list path. Only owners, admins and managers may create these. */
export const CREATE_ROLES = MANAGE;
export const CREATES: Record<string, Create> = {
  '/production/departments': { label: 'New department', path: '/production/departments', fields: [f('name', 'Name')] },
  '/transfers': { label: 'New transfer', path: '/transfers', fields: [f('fromWarehouseId', 'From', { list: PLACES }), f('toWarehouseId', 'To', { list: PLACES }), f('lines', 'Items', { type: 'lines', list: '/products' }), f('notes', 'Notes', opt)] },
  '/maintenance/equipment': { label: 'New equipment', path: '/maintenance/equipment', fields: [f('name', 'Name'), f('type', 'Type'), f('warehouseId', 'Location', { list: PLACES }), f('everyDays', 'Service every (days)', { type: 'number' }), f('serial', 'Serial number', opt), f('lastServiceOn', 'Last service', day)] },
  '/maintenance/work-orders': { label: 'New job', path: '/maintenance/work-orders', fields: [f('equipmentId', 'Equipment', { list: '/maintenance/equipment' }), f('kind', 'Kind', { options: ['PLANNED', 'BREAKDOWN'] }), f('title', 'Job'), f('dueOn', 'Due', day), f('notes', 'Notes', opt)] },
  '/fleet/vehicles': { label: 'New vehicle', path: '/fleet/vehicles', fields: [f('name', 'Name'), f('plate', 'Plate'), f('capacity', 'Capacity', { type: 'number', optional: true }), f('serviceDueOn', 'Service due', day), f('insuranceExpiresOn', 'Insurance ends', day), f('licenceExpiresOn', 'Licence ends', day)] },
  '/fleet/routes': { label: 'New route', path: '/fleet/routes', fields: [f('name', 'Name'), f('fromWarehouseId', 'Starts at', { list: PLACES }), f('stops', 'Stops, in order', { type: 'multi', list: PLACES }), f('vehicleId', 'Vehicle', { list: '/fleet/vehicles', optional: true })] },
  '/fleet/deliveries': { label: 'New delivery', path: '/fleet/deliveries', fields: [f('routeId', 'Route (fills start and stops)', { list: '/fleet/routes', optional: true }), f('fromWarehouseId', 'Starts at', { list: PLACES, optional: true }), f('stops', 'Stops, in order', { type: 'multi', list: PLACES, optional: true }), f('vehicleId', 'Vehicle', { list: '/fleet/vehicles', optional: true }), f('date', 'Date', day), f('notes', 'Notes', opt)],
    body: (v) => ({ ...v, stops: (v.stops as string[] | undefined)?.map((warehouseId) => ({ warehouseId })) }) },
};
