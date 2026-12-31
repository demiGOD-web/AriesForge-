import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { authApi, branchesApi } from '../api/endpoints';
import { getAccessToken, setTokens } from '../api/client';
import type { AuthUser, Branch } from '../types/api';

interface AuthContextValue {
  user: AuthUser | null;
  branches: Branch[];
  activeBranchId: string;
  setActiveBranchId: (id: string) => void;
  loading: boolean;
  login: (email: string, password: string, tenantSlug: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshBranches: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState('');
  const [loading, setLoading] = useState(true);

  const refreshBranches = useCallback(async () => {
    try {
      const list = await branchesApi.list();
      setBranches(list);
      setActiveBranchId((prev) => (prev && list.some((b) => b.id === prev) ? prev : list[0]?.id || ''));
    } catch {
      setBranches([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function restore() {
      if (!getAccessToken()) {
        if (active) setLoading(false);
        return;
      }
      try {
        const me = await authApi.me();
        if (!active) return;
        setUser(me);
        await refreshBranches();
      } catch {
        setTokens(null);
        if (active) setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    }
    void restore();
    return () => {
      active = false;
    };
  }, [refreshBranches]);

  const login = useCallback(
    async (email: string, password: string, tenantSlug: string) => {
      await authApi.login(email, password, tenantSlug);
      const me = await authApi.me();
      setUser(me);
      await refreshBranches();
    },
    [refreshBranches],
  );

  const logout = useCallback(async () => {
    await authApi.logout();
    setUser(null);
    setBranches([]);
    setActiveBranchId('');
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        branches,
        activeBranchId,
        setActiveBranchId,
        loading,
        login,
        logout,
        refreshBranches,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
