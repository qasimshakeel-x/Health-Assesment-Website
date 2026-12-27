import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getMembers } from '../services/api';
import { useAuth } from './AuthContext';

const MemberContext = createContext(null);

// Shared account-level state: names, quota counters, checkbox catalog, selected name.
// Backend hi quotas enforce karta hai; yahan sirf display + selected name sync hota hai.
export function MemberProvider({ children }) {
  const { user } = useAuth();
  const [members, setMembers] = useState([]);
  const [quota, setQuota] = useState(null);
  const [selectableDiseases, setSelectableDiseases] = useState([]);
  const [selectedMemberId, setSelectedMemberIdState] = useState(null);
  const [loading, setLoading] = useState(false);

  const storageKey = user ? `vitalens_member_${user.id}` : null;

  const refreshMembers = useCallback(async (preferredId) => {
    if (!user) return null;
    setLoading(true);
    try {
      const res = await getMembers();
      const list = res.data.members || [];
      setMembers(list);
      setQuota(res.data.quota || null);
      setSelectableDiseases(res.data.selectable_diseases || []);

      const saved = preferredId ?? (Number(localStorage.getItem(storageKey) || 0) || null);
      const chosen = list.some((m) => m.id === saved) ? saved : (list[0]?.id ?? null);
      setSelectedMemberIdState(chosen);
      if (chosen) localStorage.setItem(storageKey, String(chosen));
      else localStorage.removeItem(storageKey);
      return { members: list, quota: res.data.quota, selectedMemberId: chosen };
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, [user, storageKey]);

  useEffect(() => {
    if (!user) {
      setMembers([]);
      setQuota(null);
      setSelectableDiseases([]);
      setSelectedMemberIdState(null);
      return;
    }
    refreshMembers();
  }, [user, refreshMembers]);

  const setSelectedMemberId = useCallback((id) => {
    const value = id == null ? null : Number(id);
    setSelectedMemberIdState(value);
    if (!storageKey) return;
    if (value) localStorage.setItem(storageKey, String(value));
    else localStorage.removeItem(storageKey);
  }, [storageKey]);

  const selectedMember = members.find((m) => m.id === selectedMemberId) || null;

  return (
    <MemberContext.Provider value={{
      members, quota, selectableDiseases, selectedMemberId, selectedMember,
      loading, refreshMembers, setSelectedMemberId,
    }}>
      {children}
    </MemberContext.Provider>
  );
}

export function useMembers() {
  const ctx = useContext(MemberContext);
  if (!ctx) throw new Error('useMembers must be used within MemberProvider');
  return ctx;
}
