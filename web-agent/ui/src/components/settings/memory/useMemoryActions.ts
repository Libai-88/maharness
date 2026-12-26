import { useState } from 'react';
import type { MemoryFactWire } from '@/generated/contracts';
import { memoryApi } from '@/memory-api';
import type { MemoryFactCreateInput, MemoryFactPatchInput } from '@/memory-api';
import type { MemoryAdminState } from './useMemoryAdmin';

function useFactMutations(admin: MemoryAdminState) {
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MemoryFactWire | null>(null);
  const toggleCreate = () => {
    setEditingId(null);
    setCreating((value) => !value);
  };
  const startEdit = (id: string | null) => {
    setCreating(false);
    setEditingId(id);
  };
  const createFact = async (input: MemoryFactCreateInput | MemoryFactPatchInput) => {
    const ok = await admin.run(() => memoryApi.create(input as MemoryFactCreateInput));
    if (ok) setCreating(false);
    return ok;
  };
  const updateFact = async (id: string, patch: MemoryFactCreateInput | MemoryFactPatchInput) => {
    const ok = await admin.run(() => memoryApi.update(id, patch as MemoryFactPatchInput));
    if (ok) setEditingId(null);
    return ok;
  };
  const togglePin = (fact: MemoryFactWire) => admin.run(() => memoryApi.update(fact.id, { pinned: !fact.pinned }));
  const revoke = (fact: MemoryFactWire) => admin.run(() => memoryApi.revoke(fact.id));
  const restore = (fact: MemoryFactWire) => admin.run(() => memoryApi.restore(fact.id));
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const ok = await admin.run(() => memoryApi.remove(deleteTarget.id));
    if (ok) setDeleteTarget(null);
  };
  return {
    creating,
    editingId,
    deleteTarget,
    toggleCreate,
    closeCreate: () => setCreating(false),
    startEdit,
    createFact,
    updateFact,
    togglePin,
    revoke,
    restore,
    requestDelete: setDeleteTarget,
    cancelDelete: () => setDeleteTarget(null),
    confirmDelete,
  };
}

function useCleanup(admin: MemoryAdminState) {
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const confirmCleanup = async () => {
    const ok = await admin.run(() => memoryApi.cleanup('both'));
    if (ok) setCleanupOpen(false);
  };
  return { cleanupOpen, requestCleanup: () => setCleanupOpen(true), cancelCleanup: () => setCleanupOpen(false), confirmCleanup };
}

export function useMemoryActions(admin: MemoryAdminState) {
  const facts = useFactMutations(admin);
  const cleanup = useCleanup(admin);
  const saveBlock = (name: string, content: string) => admin.run(() => memoryApi.saveBlock(name, content));
  const deleteBlock = (name: string) => admin.run(() => memoryApi.deleteBlock(name));
  return { ...facts, ...cleanup, saveBlock, deleteBlock };
}

export type MemorySectionUi = ReturnType<typeof useMemoryActions>;
