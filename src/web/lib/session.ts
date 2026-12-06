import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { get, post } from './api';
import { clearCache } from './cache';
import type { Session } from './types';

export function useSession() {
  return useQuery({ queryKey: ['session'], queryFn: () => get<Session>('/auth/session'), staleTime: 5 * 60_000 });
}

export function useUser() {
  const { data } = useSession();
  return data?.user ?? null;
}

export function useIsAdmin(): boolean {
  const user = useUser();
  return user?.role === 'owner' || user?.role === 'admin';
}

export function useRefreshSession() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['session'] });
}

// Signs out, then shows the sign-in page. Throws if the server refused (the caller shows it).
export function useSignOut() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    await post('/auth/logout');
    clearCache();
    // Mark the session signed out in place and drop everything else. (Clearing the whole cache
    // orphaned the session query, so the app kept the old user and never reached the login page.)
    navigate('/login', { replace: true });
    qc.setQueryData<Session>(['session'], (s) => (s ? { ...s, user: null } : s));
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
  };
}
