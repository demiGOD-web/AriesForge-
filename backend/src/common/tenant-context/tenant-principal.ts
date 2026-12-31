export type TenantPrincipal = {
  userId: string;
  tenantId: string;
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'ACCOUNTANT' | 'STAFF';
};
