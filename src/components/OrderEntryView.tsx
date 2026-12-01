import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { FileDown, FileText, LayoutGrid, List, Pencil, Plus, Search, SlidersHorizontal, Trash2, UserPlus, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { ClientItem, DesignItem, OrderItem, VariationItem } from '../types';
import { generateOrderConfirmationPdf } from '../utils/pdfGenerator';
import { SingleDateInput } from './DatePickers';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';
import { useFirebase } from './FirebaseContext';

export interface DraftBasket {
  id: string;
  label: string;
  editingOrderId?: number;
  editingOrderNumber?: string;
  clientId: number | null;
  clientName: string;
  clientPhone: string;
  orderDate: string;
  deliveryDate: string;
  notes: string;
  appendToOrderId: number | null;
  existingUnassignedOrder: { id: number; order_number: string; delivery_date: string; unassigned_pcs: number } | null;
  items: Array<{
    variationId: number;
    sku: string;
    designCode: string;
    designName: string;
    finish: string;
    size: string;
    karat: string;
    photoUrl: string;
    stockAvailable: number;
    qty: number;
  }>;
}

function defaultDeliveryDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 15);
  return d.toISOString().slice(0, 10);
}

export function createEmptyBasket(index: number): DraftBasket {
  return {
    id: `basket-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: `Order Draft ${index}`,
    clientId: null,
    clientName: '',
    clientPhone: '',
    orderDate: new Date().toISOString().slice(0, 10),
    deliveryDate: defaultDeliveryDate(),
    notes: '',
    appendToOrderId: null,
    existingUnassignedOrder: null,
    items: [],
  };
}

interface OrderEntryViewProps {
  baskets: DraftBasket[];
  activeBasketId: string;
  onChangeBaskets: (next: DraftBasket[], activeId: string) => void;
  preselectedDesign: { design: DesignItem; variation?: VariationItem } | null;
  onClearPreselected: () => void;
  onOrderSaved: () => void;
}

export function OrderEntryView({
  baskets,
  activeBasketId,
  onChangeBaskets,
  preselectedDesign,
  onClearPreselected,
  onOrderSaved,
}: OrderEntryViewProps) {
  const { syncOrderToFirestore } = useFirebase();
  const [clients, setClients] = useState<ClientItem[]>([]);
  const [designs, setDesigns] = useState<DesignItem[]>([]);
  const [clientQuery, setClientQuery] = useState('');
  const [clientFocused, setClientFocused] = useState(false);
  const [highlightedClientIdx, setHighlightedClientIdx] = useState(0);
  const clientBoxRef = useRef<HTMLDivElement | null>(null);
  const [showNewClient, setShowNewClient] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [editingClient, setEditingClient] = useState<ClientItem | null>(null);
  const [editClientName, setEditClientName] = useState('');
  const [editClientPhone, setEditClientPhone] = useState('');
  const [deleteClientTarget, setDeleteClientTarget] = useState<ClientItem | null>(null);
  const [clientActionBusy, setClientActionBusy] = useState(false);

  const [designQuery, setDesignQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [sizeFilter, setSizeFilter] = useState<string>('All');
  const [finishFilter, setFinishFilter] = useState<string>('All');
  const [showDesignFilters, setShowDesignFilters] = useState(false);
  const [designViewMode, setDesignViewMode] = useState<'grid' | 'list'>('grid');
  const [pickerDesign, setPickerDesign] = useState<DesignItem | null>(null);
  const [pickerQtys, setPickerQtys] = useState<Record<number, number>>({});

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedOrder, setSavedOrder] = useState<OrderItem | null>(null);

  const activeBasket = useMemo(
    () => baskets.find((b) => b.id === activeBasketId) || baskets[0],
    [baskets, activeBasketId]
  );

  useEffect(() => {
    Promise.all([
      apiFetch<{ clients: ClientItem[] }>('/api/clients'),
      apiFetch<{ designs: DesignItem[] }>('/api/catalog'),
    ])
      .then(([cRes, dRes]) => {
        setClients(cRes.clients);
        setDesigns(dRes.designs.filter((d) => d.status === 'Active'));
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load catalog/clients'));
  }, []);

  useEffect(() => {
    if (preselectedDesign) {
      openVariationPicker(preselectedDesign.design, preselectedDesign.variation?.id);
      onClearPreselected();
    }
  }, [preselectedDesign]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (clientBoxRef.current && !clientBoxRef.current.contains(e.target as Node)) {
        setClientFocused(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  function updateActiveBasket(patch: Partial<DraftBasket>) {
    onChangeBaskets(
      baskets.map((b) => (b.id === activeBasket.id ? { ...b, ...patch } : b)),
      activeBasket.id
    );
  }

  function openVariationPicker(d: DesignItem, focusVarId?: number) {
    setPickerDesign(d);
    const initial: Record<number, number> = {};
    for (const v of d.variations) {
      const existing = activeBasket.items.find((it) => it.variationId === v.id);
      initial[v.id] = existing ? existing.qty : v.id === focusVarId ? 1 : 0;
    }
    setPickerQtys(initial);
  }

  async function selectClient(c: ClientItem) {
    let existingUnassigned = null;
    if (!activeBasket.editingOrderId) {
      try {
        const res = await apiFetch<{
          existingOrder: { id: number; order_number: string; delivery_date: string; unassigned_pcs: number } | null;
        }>(`/api/clients/${c.id}/unassigned-order`);
        existingUnassigned = res.existingOrder;
      } catch {
        existingUnassigned = null;
      }
    }
    updateActiveBasket({
      clientId: c.id,
      clientName: c.name,
      clientPhone: c.phone,
      label: c.name,
      existingUnassignedOrder: existingUnassigned,
      appendToOrderId: null,
    });
    setClientQuery('');
    setClientFocused(false);
    setHighlightedClientIdx(0);
  }

  async function handleCreateClient() {
    if (!newClientName.trim() || !newClientPhone.trim()) return;
    setError('');
    try {
      const created = await apiFetch<ClientItem>('/api/clients', {
        method: 'POST',
        body: JSON.stringify({ name: newClientName.trim(), phone: newClientPhone.trim() }),
      });
      setClients((prev) => [...prev, created]);
      setNewClientName('');
      setNewClientPhone('');
      setShowNewClient(false);
      await selectClient(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create client');
    }
  }

  async function handleUpdateClient() {
    if (!editingClient || !editClientName.trim() || !editClientPhone.trim()) return;
    setClientActionBusy(true);
    setError('');
    try {
      const updated = await apiFetch<ClientItem>(`/api/clients/${editingClient.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: editClientName.trim(), phone: editClientPhone.trim() }),
      });
      setClients((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      onChangeBaskets(
        baskets.map((b) =>
          b.clientId === updated.id
            ? {
                ...b,
                clientName: updated.name,
                clientPhone: updated.phone,
                label: b.editingOrderNumber ? `Edit ${b.editingOrderNumber}` : updated.name,
              }
            : b
        ),
        activeBasket.id
      );
      setEditingClient(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update client');
    } finally {
      setClientActionBusy(false);
    }
  }

  async function handleDeleteClient() {
    if (!deleteClientTarget) return;
    setClientActionBusy(true);
    setError('');
    try {
      await apiFetch(`/api/clients/${deleteClientTarget.id}`, { method: 'DELETE' });
      const deletedId = deleteClientTarget.id;
      setClients((prev) => prev.filter((c) => c.id !== deletedId));
      onChangeBaskets(
        baskets.map((b) =>
          b.clientId === deletedId
            ? { ...b, clientId: null, clientName: '', clientPhone: '', existingUnassignedOrder: null, appendToOrderId: null }
            : b
        ),
        activeBasket.id
      );
      setDeleteClientTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete client');
      setDeleteClientTarget(null);
    } finally {
      setClientActionBusy(false);
    }
  }

  function applyPickerToBasket() {
    if (!pickerDesign) return;
    const nextItems = [...activeBasket.items];
    for (const v of pickerDesign.variations) {
      const q = Math.max(0, Math.floor(Number(pickerQtys[v.id]) || 0));
      const idx = nextItems.findIndex((x) => x.variationId === v.id);
      if (q > 0) {
        const entry = {
          variationId: v.id,
          sku: v.sku,
          designCode: pickerDesign.designCode,
          designName: pickerDesign.name,
          finish: v.finish,
          size: v.size,
          karat: v.karat,
          photoUrl: v.photoUrl || pickerDesign.primaryPhoto,
          stockAvailable: v.available,
          qty: q,
        };
        if (idx >= 0) nextItems[idx] = entry;
        else nextItems.push(entry);
      } else if (idx >= 0) {
        nextItems.splice(idx, 1);
      }
    }
    updateActiveBasket({ items: nextItems });
    setPickerDesign(null);
  }

  async function handleSaveOrder() {
    if (!activeBasket.clientId) {
      setError('Please select a client.');
      return;
    }
    if (activeBasket.items.length === 0) {
      setError('Add at least one design variation to the order.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      let savedId = 0;
      if (activeBasket.editingOrderId) {
        await apiFetch(`/api/orders/${activeBasket.editingOrderId}`, {
          method: 'PUT',
          body: JSON.stringify({
            clientId: activeBasket.clientId,
            orderDate: activeBasket.orderDate,
            deliveryDate: activeBasket.deliveryDate,
            notes: activeBasket.notes,
            items: activeBasket.items.map((i) => ({ variationId: i.variationId, qty: i.qty })),
          }),
        });
        savedId = activeBasket.editingOrderId;
      } else {
        const res = await apiFetch<{ id: number; orderNumber: string }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            clientId: activeBasket.clientId,
            orderDate: activeBasket.orderDate,
            deliveryDate: activeBasket.deliveryDate,
            notes: activeBasket.notes,
            appendToOrderId: activeBasket.appendToOrderId,
            items: activeBasket.items.map((i) => ({ variationId: i.variationId, qty: i.qty })),
          }),
        });
        savedId = res.id;
      }

      // Fetch full order for immediate confirmation PDF and Firestore sync
      const ordersRes = await apiFetch<{ orders: OrderItem[] }>('/api/orders');
      const fullOrder = ordersRes.orders.find((o) => o.id === savedId) || null;
      setSavedOrder(fullOrder);

      if (fullOrder) {
        try {
          await syncOrderToFirestore({
            localId: fullOrder.id,
            orderNumber: fullOrder.orderNumber,
            clientId: fullOrder.clientId,
            clientName: fullOrder.clientName,
            clientPhone: fullOrder.clientPhone,
            orderDate: fullOrder.orderDate,
            deliveryDate: fullOrder.deliveryDate,
            notes: fullOrder.notes,
            totalOrdered: fullOrder.totalOrdered,
            status: fullOrder.status,
            cancelReason: fullOrder.cancelReason,
            reopenReason: fullOrder.reopenReason,
            takenBy: fullOrder.takenBy,
          });
        } catch (cloudErr) {
          console.warn('Firestore order sync warning:', cloudErr);
        }
      }

      // Reset or close saved basket tab
      if (baskets.length > 1) {
        const remaining = baskets.filter((b) => b.id !== activeBasket.id);
        onChangeBaskets(remaining, remaining[0].id);
      } else {
        const fresh = createEmptyBasket(1);
        onChangeBaskets([fresh], fresh.id);
      }
      onOrderSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save order');
    } finally {
      setSaving(false);
    }
  }

  const filteredClients = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    if (!q) {
      return [...clients].sort((a, b) => a.name.localeCompare(b.name));
    }
    const matches = clients.filter((c) => c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q));
    matches.sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.name.localeCompare(b.name);
    });
    return matches.slice(0, 12);
  }, [clients, clientQuery]);

  useEffect(() => {
    setHighlightedClientIdx(0);
  }, [clientQuery]);

  function renderMatchHighlight(text: string, query: string) {
    const q = query.trim();
    if (!q) return text;
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return text;
    return (
      <>
        {text.slice(0, idx)}
        <span className="font-bold text-[#9A6B16] bg-amber-100/70 rounded-xs px-0.5">{text.slice(idx, idx + q.length)}</span>
        {text.slice(idx + q.length)}
      </>
    );
  }

  function openNewClientFromQuery() {
    const raw = clientQuery.trim();
    const isPhone = /^[\d+\-\s()]{4,}$/.test(raw);
    setNewClientName(isPhone ? '' : raw);
    setNewClientPhone(isPhone ? raw : '');
    setClientFocused(false);
    setShowNewClient(true);
  }

  const categories = useMemo(() => {
    const set = new Set<string>();
    designs.forEach((d) => {
      if (d.category?.trim()) set.add(d.category.trim());
    });
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }, [designs]);

  const dynamicSizes = useMemo(() => {
    const set = new Set<string>();
    for (const d of designs) {
      for (const v of d.variations) {
        if (v.size?.trim()) set.add(v.size.trim().toUpperCase());
      }
    }
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))];
  }, [designs]);

  const dynamicFinishes = useMemo(() => {
    const set = new Set<string>();
    for (const d of designs) {
      for (const v of d.variations) {
        if (v.finish?.trim()) set.add(v.finish.trim());
      }
    }
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }, [designs]);

  const activeFilterCount =
    (selectedCategory !== 'All' ? 1 : 0) + (sizeFilter !== 'All' ? 1 : 0) + (finishFilter !== 'All' ? 1 : 0);

  const filteredDesigns = useMemo(() => {
    const q = designQuery.trim().toLowerCase();
    return designs.filter((d) => {
      if (selectedCategory !== 'All' && d.category.trim() !== selectedCategory) return false;
      if (sizeFilter !== 'All' && !d.variations.some((v) => v.size.trim().toUpperCase() === sizeFilter)) {
        return false;
      }
      if (finishFilter !== 'All' && !d.variations.some((v) => v.finish.toLowerCase() === finishFilter.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      const matchDesign =
        d.designCode.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        (d.category && d.category.toLowerCase().includes(q));
      const matchSku = d.variations.some(
        (v) => v.sku.toLowerCase().includes(q) || v.size.toLowerCase().includes(q)
      );
      return matchDesign || matchSku;
    });
  }, [designs, designQuery, selectedCategory, sizeFilter, finishFilter]);

  const totalPieces = activeBasket.items.reduce((a, b) => a + b.qty, 0);

  return (
    <div className="space-y-4">
      {/* Multi-client Draft Tabs */}
      <div className="bg-slate-100/85 border border-slate-200/90 rounded-xl p-1.5 flex flex-wrap items-center gap-1.5 shadow-xs">
        {baskets.map((b) => {
          const isActive = b.id === activeBasket.id;
          const tabPieces = b.items.reduce((a, c) => a + c.qty, 0);
          return (
            <div
              key={b.id}
              onClick={() => onChangeBaskets(baskets, b.id)}
              className={`group flex items-center gap-2 px-3.5 py-2 text-xs rounded-lg border cursor-pointer transition-all active:scale-[0.98] ${
                isActive
                  ? 'bg-white text-slate-900 font-bold border-amber-300 shadow-sm ring-1 ring-amber-400/25'
                  : 'bg-transparent text-slate-600 font-semibold border-transparent hover:bg-white/75 hover:text-slate-900 hover:border-slate-200/80'
              }`}
            >
              <FileText className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-[#9A6B16]' : 'text-slate-400 group-hover:text-slate-600'}`} />
              <span className="truncate max-w-[160px]">
                {b.editingOrderNumber ? `Edit ${b.editingOrderNumber}` : b.label}
              </span>
              {tabPieces > 0 && (
                <span className={`font-mono text-[11px] tabular-nums ${isActive ? 'text-[#9A6B16] font-bold' : 'text-slate-500'}`}>
                  · {tabPieces} pcs
                </span>
              )}
              {baskets.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rem = baskets.filter((x) => x.id !== b.id);
                    onChangeBaskets(rem, b.id === activeBasket.id ? rem[0].id : activeBasket.id);
                  }}
                  className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                  aria-label="Close draft tab"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => {
            const next = createEmptyBasket(baskets.length + 1);
            onChangeBaskets([...baskets, next], next.id);
          }}
          className="px-3 py-2 text-xs font-bold text-[#9A6B16] bg-amber-50/80 hover:bg-amber-100/80 border border-amber-200/80 rounded-lg flex items-center gap-1.5 active:scale-[0.98]"
        >
          <Plus className="w-3.5 h-3.5" />
          New Client Tab
        </button>
      </div>

      {savedOrder && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 animate-fade-up">
          <div className="text-sm font-medium text-emerald-900">
            Order <span className="font-mono font-bold">{savedOrder.orderNumber}</span> saved for{' '}
            <span className="font-bold">{savedOrder.clientName}</span> ({savedOrder.totalOrdered} pcs · Status: {savedOrder.stageBadge}).
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => generateOrderConfirmationPdf(savedOrder)}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-800 hover:bg-emerald-900 rounded-lg flex items-center gap-1.5 active:scale-[0.98]"
            >
              <FileDown className="w-3.5 h-3.5" />
              Download Client PDF
            </button>
            <button
              type="button"
              onClick={() => setSavedOrder(null)}
              className="text-xs font-semibold text-emerald-800 underline px-2"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-2.5 text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Client, Delivery Date, Notes, & Basket Lines */}
        <div className="lg:col-span-7 surface-card p-5 space-y-5">
          {/* Client Selection */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-bold text-slate-900">1. Client / Party</label>
              {!activeBasket.editingOrderId && (
                <button
                  type="button"
                  onClick={() => setShowNewClient((v) => !v)}
                  className="text-xs font-bold text-[#9A6B16] hover:underline flex items-center gap-1"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {showNewClient ? 'Cancel New Client' : 'Add New Client'}
                </button>
              )}
            </div>

            {showNewClient ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-xl animate-fade-up">
                <input
                  type="text"
                  autoFocus
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="Party / Client Name"
                  className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
                />
                <input
                  type="text"
                  value={newClientPhone}
                  onChange={(e) => setNewClientPhone(e.target.value)}
                  placeholder="WhatsApp / Phone"
                  className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
                />
                <button
                  type="button"
                  onClick={handleCreateClient}
                  className="px-3 py-2 text-sm font-bold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shadow-xs active:scale-[0.98]"
                >
                  Save Client
                </button>
              </div>
            ) : activeBasket.clientId ? (
              <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-r from-amber-50/80 via-white to-white border border-amber-200/90 rounded-xl shadow-xs animate-fade-up">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-amber-100/90 border border-amber-200 flex items-center justify-center font-bold text-sm text-[#9A6B16] shrink-0">
                    {activeBasket.clientName.trim().slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">{activeBasket.clientName}</div>
                    <div className="text-xs text-slate-500 font-mono">{activeBasket.clientPhone}</div>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const found = clients.find((c) => c.id === activeBasket.clientId) || {
                        id: activeBasket.clientId!,
                        name: activeBasket.clientName,
                        phone: activeBasket.clientPhone,
                      };
                      setEditingClient(found);
                      setEditClientName(found.name);
                      setEditClientPhone(found.phone);
                    }}
                    className="text-xs font-bold text-[#9A6B16] hover:underline flex items-center gap-1"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveBasket({
                        clientId: null,
                        clientName: '',
                        clientPhone: '',
                        label: activeBasket.editingOrderNumber ? `Edit ${activeBasket.editingOrderNumber}` : 'Order Draft',
                        existingUnassignedOrder: null,
                        appendToOrderId: null,
                      })
                    }
                    className="px-2.5 py-1 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                  >
                    Change
                  </button>
                </div>
              </div>
            ) : (
              <div ref={clientBoxRef} className="relative">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={clientQuery}
                    onFocus={() => setClientFocused(true)}
                    onClick={() => setClientFocused(true)}
                    onChange={(e) => {
                      setClientQuery(e.target.value);
                      setClientFocused(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setClientFocused(true);
                        if (filteredClients.length > 0) {
                          setHighlightedClientIdx((i) => Math.min(filteredClients.length - 1, i + 1));
                        }
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        if (filteredClients.length > 0) {
                          setHighlightedClientIdx((i) => Math.max(0, i - 1));
                        }
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        if (filteredClients[highlightedClientIdx]) {
                          selectClient(filteredClients[highlightedClientIdx]);
                        } else if (clientQuery.trim()) {
                          openNewClientFromQuery();
                        }
                      } else if (e.key === 'Escape') {
                        setClientFocused(false);
                      }
                    }}
                    placeholder="Click to select or type party name / phone..."
                    className="w-full pl-10 pr-9 py-2.5 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:border-[#9A6B16] focus:ring-2 focus:ring-amber-500/15 transition-all"
                  />
                  {clientQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setClientQuery('');
                        setClientFocused(true);
                      }}
                      aria-label="Clear party search"
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 rounded"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <AnimatePresence>
                  {clientFocused && (
                    <motion.div
                      initial={{ opacity: 0, y: -4, scale: 0.99 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -4, scale: 0.99 }}
                      transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute left-0 right-0 top-full mt-1.5 z-30 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
                    >
                      {filteredClients.length > 0 ? (
                        <>
                          <div className="px-3.5 py-1.5 bg-slate-50/90 border-b border-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                            <span>
                              {clientQuery.trim()
                                ? `Matching Parties (${filteredClients.length})`
                                : `Saved Parties (${filteredClients.length})`}
                            </span>
                            <span className="font-normal normal-case tracking-normal text-slate-400">
                              Click to select
                            </span>
                          </div>
                          <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                            {filteredClients.map((c, idx) => {
                              const isHighlighted = idx === highlightedClientIdx;
                              return (
                                <div
                                  key={c.id}
                                  onMouseEnter={() => setHighlightedClientIdx(idx)}
                                  onClick={() => selectClient(c)}
                                  className={`w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                    isHighlighted ? 'bg-amber-50/80' : 'hover:bg-slate-50'
                                  }`}
                                >
                                  <div className="min-w-0 flex-1 flex items-center justify-between gap-3">
                                    <span className="font-semibold text-slate-900 truncate">
                                      {renderMatchHighlight(c.name, clientQuery)}
                                    </span>
                                    <span className="text-xs font-mono text-slate-500 shrink-0">
                                      {renderMatchHighlight(c.phone, clientQuery)}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingClient(c);
                                        setEditClientName(c.name);
                                        setEditClientPhone(c.phone);
                                      }}
                                      className="p-1 text-slate-400 hover:text-[#9A6B16] hover:bg-white rounded-md"
                                      title="Edit Client"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDeleteClientTarget(c)}
                                      className="p-1 text-slate-400 hover:text-red-600 hover:bg-white rounded-md"
                                      title="Delete Client"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </>
                      ) : (
                        <div className="px-4 py-3 text-xs text-slate-500">
                          {clientQuery.trim() ? (
                            <>
                              No saved party matched &ldquo;
                              <span className="font-semibold text-slate-800">{clientQuery.trim()}</span>&rdquo;.
                            </>
                          ) : (
                            'No saved parties yet.'
                          )}
                        </div>
                      )}
                      {!activeBasket.editingOrderId && (
                        <button
                          type="button"
                          onClick={openNewClientFromQuery}
                          className="w-full px-3.5 py-2.5 bg-slate-50/90 hover:bg-amber-50 border-t border-slate-200/80 text-xs font-bold text-[#9A6B16] flex items-center gap-1.5 transition-colors text-left"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          {clientQuery.trim() ? (
                            <>Add &ldquo;{clientQuery.trim()}&rdquo; as New Party</>
                          ) : (
                            'Add New Party'
                          )}
                        </button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}

            {/* Double-order check prompt */}
            {activeBasket.existingUnassignedOrder && !activeBasket.editingOrderId && (
              <div className="mt-2.5 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2 animate-fade-up">
                <div>
                  This client already has an Unassigned order{' '}
                  <span className="font-mono font-bold">{activeBasket.existingUnassignedOrder.order_number}</span> (
                  {activeBasket.existingUnassignedOrder.unassigned_pcs} pcs). Add to that order?
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveBasket({
                        appendToOrderId: activeBasket.existingUnassignedOrder!.id,
                        deliveryDate: activeBasket.existingUnassignedOrder!.delivery_date,
                      })
                    }
                    className={`px-2.5 py-1 rounded-lg font-semibold border transition-colors ${
                      activeBasket.appendToOrderId
                        ? 'bg-amber-900 text-white border-amber-900'
                        : 'bg-white text-amber-900 border-amber-300 hover:bg-amber-100'
                    }`}
                  >
                    {activeBasket.appendToOrderId ? 'Adding to Existing' : 'Add to Existing Order'}
                  </button>
                  {activeBasket.appendToOrderId && (
                    <button
                      type="button"
                      onClick={() => updateActiveBasket({ appendToOrderId: null })}
                      className="underline font-semibold text-amber-800"
                    >
                      Create New Instead
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Order Date & WhatsApp Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Order Date (Date Received)</label>
              <SingleDateInput
                value={activeBasket.orderDate}
                ariaLabel="Order Date (Date Received)"
                onChange={(val) => {
                  const d = new Date(val + 'T00:00:00Z');
                  if (!isNaN(d.getTime())) {
                    d.setUTCDate(d.getUTCDate() + 15);
                    updateActiveBasket({ orderDate: val, deliveryDate: d.toISOString().slice(0, 10) });
                  } else {
                    updateActiveBasket({ orderDate: val });
                  }
                }}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                WhatsApp Message / Notes (saved as proof)
              </label>
              <textarea
                rows={2}
                value={activeBasket.notes}
                onChange={(e) => updateActiveBasket({ notes: e.target.value })}
                placeholder="Paste original client WhatsApp message here..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-[#9A6B16] focus:ring-2 focus:ring-amber-500/15"
              />
            </div>
          </div>

          {/* Order Items Table */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-bold text-slate-900">2. Selected Items</h3>
              <span className="text-xs font-mono font-bold tabular-nums text-slate-700">
                Total: {totalPieces} pcs
              </span>
            </div>

            {activeBasket.items.length === 0 ? (
              <div className="border border-dashed border-slate-300 rounded-xl p-6 text-center text-sm text-slate-500">
                Pick a design from the catalog panel on the right or type a Design ID to add variations.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-900 text-white text-left">
                      <th className="py-2.5 px-3 font-semibold">Design / SKU</th>
                      <th className="py-2.5 px-3 font-semibold">Finish / Size</th>
                      <th className="py-2.5 px-3 font-semibold text-right">In Stock</th>
                      <th className="py-2.5 px-3 font-semibold text-right w-24">Qty</th>
                      <th className="py-2.5 px-3 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {activeBasket.items.map((item) => (
                      <tr key={item.variationId} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-3">
                            <ProductImage src={item.photoUrl} alt={item.sku} sizeClass="w-14 h-14 rounded-lg border border-slate-200 shrink-0" zoomable />
                            <div>
                              <div className="font-bold text-slate-900">
                                {item.designCode} {item.designName}
                              </div>
                              <div className="font-mono text-xs text-slate-500">{item.sku}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {item.karat ? `${item.karat} · ` : ''}
                          {item.finish}, {item.size}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                          {item.stockAvailable}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <NumericInput
                            min={1}
                            value={item.qty}
                            onChange={(val) => {
                              updateActiveBasket({
                                items: activeBasket.items.map((x) =>
                                  x.variationId === item.variationId ? { ...x, qty: val } : x
                                ),
                              });
                            }}
                            className="w-16 px-2 py-1 text-right text-sm font-mono font-bold tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                          />
                        </td>
                        <td className="py-2.5 px-2 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              updateActiveBasket({
                                items: activeBasket.items.filter((x) => x.variationId !== item.variationId),
                              })
                            }
                            className="p-1 text-slate-400 hover:text-red-600 rounded"
                            aria-label="Remove item"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveOrder}
              className="px-5 py-2.5 text-sm font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-xs active:scale-[0.98] disabled:opacity-50"
            >
              {saving
                ? 'Saving...'
                : activeBasket.editingOrderId
                ? 'Update Order'
                : activeBasket.appendToOrderId
                ? 'Add to Existing Order'
                : 'Save Order (Unassigned)'}
            </button>
          </div>
        </div>

        {/* Right: Quick Design Selector */}
        <div className="lg:col-span-5 surface-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Pick Design</h3>
              <p className="text-xs text-slate-500">Tap to select variations & quantities</p>
            </div>
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200/80 shrink-0">
              <button
                type="button"
                onClick={() => setDesignViewMode('grid')}
                className={`px-2.5 py-1 rounded-md text-xs flex items-center gap-1 transition-all ${
                  designViewMode === 'grid'
                    ? 'bg-white shadow-xs text-slate-900 font-bold'
                    : 'text-slate-500 font-medium hover:text-slate-900'
                }`}
                title="Large Photo Cards"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Photos</span>
              </button>
              <button
                type="button"
                onClick={() => setDesignViewMode('list')}
                className={`px-2.5 py-1 rounded-md text-xs flex items-center gap-1 transition-all ${
                  designViewMode === 'list'
                    ? 'bg-white shadow-xs text-slate-900 font-bold'
                    : 'text-slate-500 font-medium hover:text-slate-900'
                }`}
                title="List View"
              >
                <List className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">List</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={designQuery}
                onChange={(e) => setDesignQuery(e.target.value)}
                placeholder="Type Design ID (e.g. LP101), name, or SKU..."
                className="w-full pl-9 pr-8 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-[#9A6B16] focus:ring-2 focus:ring-amber-500/15"
              />
              {designQuery && (
                <button
                  type="button"
                  onClick={() => setDesignQuery('')}
                  aria-label="Clear design search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowDesignFilters((v) => !v)}
              aria-expanded={showDesignFilters}
              title="Open Catalog Filters"
              className={`px-3 py-2 text-sm font-semibold rounded-xl border flex items-center gap-1.5 shrink-0 transition-all active:scale-[0.98] ${
                showDesignFilters || activeFilterCount > 0
                  ? 'bg-amber-50 text-[#9A6B16] border-amber-300 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>Filter</span>
              {activeFilterCount > 0 && (
                <span className="ml-0.5 font-mono text-xs font-bold text-[#9A6B16]">
                  ({activeFilterCount})
                </span>
              )}
            </button>
          </div>

          <AnimatePresence initial={false}>
            {showDesignFilters && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className="p-3.5 bg-slate-50/90 border border-slate-200 rounded-xl space-y-3"
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">Catalog Filters</span>
                    <span className="text-xs text-slate-500 font-mono font-semibold">({filteredDesigns.length} shown)</span>
                  </div>
                  <div className="flex items-center gap-3">
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCategory('All');
                          setSizeFilter('All');
                          setFinishFilter('All');
                        }}
                        className="text-xs font-bold text-[#9A6B16] hover:underline"
                      >
                        Clear All
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowDesignFilters(false)}
                      aria-label="Close filters"
                      className="p-0.5 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {categories.length > 1 && (
                  <div>
                    <div className="text-xs font-bold text-slate-600 mb-1.5">Category</div>
                    <div className="flex flex-wrap gap-1.5">
                      {categories.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setSelectedCategory(cat)}
                          className={`px-2.5 py-1 text-xs rounded-lg border transition-all ${
                            selectedCategory === cat
                              ? 'bg-amber-50 text-[#9A6B16] border-amber-300 font-bold shadow-xs'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {dynamicSizes.length > 1 && (
                  <div>
                    <div className="text-xs font-bold text-slate-600 mb-1.5">Size</div>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                      {dynamicSizes.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => setSizeFilter(sz)}
                          className={`px-2.5 py-1 text-xs font-mono rounded-lg border transition-all ${
                            sizeFilter === sz
                              ? 'bg-amber-50 text-[#9A6B16] border-amber-300 font-bold shadow-xs'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {dynamicFinishes.length > 1 && (
                  <div>
                    <div className="text-xs font-bold text-slate-600 mb-1.5">Finish</div>
                    <div className="flex flex-wrap gap-1.5">
                      {dynamicFinishes.map((fin) => (
                        <button
                          key={fin}
                          type="button"
                          onClick={() => setFinishFilter(fin)}
                          className={`px-2.5 py-1 text-xs rounded-lg border transition-all ${
                            finishFilter === fin
                              ? 'bg-amber-50 text-[#9A6B16] border-amber-300 font-bold shadow-xs'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          {fin}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {categories.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1 rounded-lg whitespace-nowrap border transition-all ${
                    selectedCategory === cat
                      ? 'bg-amber-50 text-[#9A6B16] border-amber-300 font-bold shadow-xs'
                      : 'bg-slate-100/80 text-slate-600 border-transparent hover:bg-slate-200/70 hover:text-slate-900'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}

          {(sizeFilter !== 'All' || finishFilter !== 'All') && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-slate-500 font-medium">Active:</span>
              {sizeFilter !== 'All' && (
                <button
                  type="button"
                  onClick={() => setSizeFilter('All')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-50 border border-amber-200 text-[#9A6B16] rounded-lg font-mono font-semibold"
                >
                  Size: {sizeFilter}
                  <X className="w-3 h-3" />
                </button>
              )}
              {finishFilter !== 'All' && (
                <button
                  type="button"
                  onClick={() => setFinishFilter('All')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-50 border border-amber-200 text-[#9A6B16] rounded-lg font-semibold"
                >
                  Finish: {finishFilter}
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {filteredDesigns.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-xl space-y-2">
              <div>No designs found matching current filter.</div>
              {(activeFilterCount > 0 || designQuery.trim() !== '') && (
                <button
                  type="button"
                  onClick={() => {
                    setDesignQuery('');
                    setSelectedCategory('All');
                    setSizeFilter('All');
                    setFinishFilter('All');
                  }}
                  className="text-xs font-bold text-[#9A6B16] hover:underline"
                >
                  Reset All Filters
                </button>
              )}
            </div>
          ) : designViewMode === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 max-h-[560px] overflow-y-auto pr-1">
              {filteredDesigns.map((d) => (
                <div
                  key={d.id}
                  onClick={() => openVariationPicker(d)}
                  className="group relative border border-slate-200/90 rounded-xl hover:border-amber-400/80 bg-white p-2.5 flex flex-col justify-between cursor-pointer transition-all hover:-translate-y-0.5 hover:shadow-md"
                >
                  <div className="relative w-full aspect-square bg-slate-100 rounded-lg overflow-hidden mb-2.5 flex items-center justify-center">
                    <ProductImage
                      src={d.primaryPhoto}
                      alt={d.name}
                      sizeClass="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                      zoomable
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-1 text-xs">
                      <span className="font-mono font-bold text-[#9A6B16]">{d.designCode}</span>
                      {d.category && (
                        <span className="text-[11px] text-slate-500 font-medium truncate max-w-[85px]">
                          {d.category}
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-bold text-slate-900 line-clamp-1 mt-0.5" title={d.name}>
                      {d.name}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums mt-1 flex items-center justify-between">
                      <span>{d.variations.length} var</span>
                      <span className="font-mono text-slate-700 font-semibold">Stock: {d.inStockTotal}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="divide-y divide-slate-200/80 border border-slate-200 rounded-xl max-h-[560px] overflow-y-auto">
              {filteredDesigns.map((d) => (
                <div
                  key={d.id}
                  onClick={() => openVariationPicker(d)}
                  className="flex items-center gap-3.5 p-3 hover:bg-amber-50/35 cursor-pointer transition-colors"
                >
                  <ProductImage src={d.primaryPhoto} alt={d.name} sizeClass="w-20 h-20 rounded-lg border border-slate-200 shrink-0" zoomable />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#9A6B16]">{d.designCode}</span>
                      {d.category && (
                        <span className="text-slate-500 font-medium">· {d.category}</span>
                      )}
                    </div>
                    <div className="text-sm font-bold text-slate-900 truncate mt-0.5">{d.name}</div>
                    <div className="text-xs text-slate-500 tabular-nums mt-1.5 flex items-center gap-3">
                      <span>{d.variations.length} variations</span>
                      <span>·</span>
                      <span>Stock: <strong className="font-mono text-slate-800">{d.inStockTotal} pcs</strong></span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Variation Picker Window */}
      {pickerDesign && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 backdrop-blur-xs animate-backdrop-in" onClick={() => setPickerDesign(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyPickerToBasket();
            }}
            className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-5 space-y-4 shadow-xl animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Design Header with Prominent Large Photo */}
            <div className="flex items-start gap-4 border-b border-neutral-200 pb-4">
              <div className="shrink-0 text-center">
                <ProductImage
                  src={pickerDesign.primaryPhoto}
                  alt={pickerDesign.name}
                  sizeClass="w-28 h-28 sm:w-36 sm:h-36 rounded-lg border border-neutral-200 shadow-xs"
                  zoomable
                />
                <div className="text-[11px] text-neutral-500 mt-1 font-medium">Click photo to zoom</div>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="inline-block px-2 py-0.5 bg-amber-50 border border-amber-200 text-[#926314] font-mono text-xs font-bold rounded mb-1">
                      {pickerDesign.designCode}
                    </div>
                    <h3 className="text-lg sm:text-xl font-bold text-neutral-900 leading-tight">
                      {pickerDesign.name}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPickerDesign(null)}
                    className="p-1.5 text-neutral-400 hover:text-neutral-900 rounded-lg hover:bg-neutral-100"
                    aria-label="Close"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-3 text-xs bg-neutral-50 p-2.5 rounded-lg border border-neutral-200">
                  <div>
                    <span className="text-neutral-500 block">Category</span>
                    <span className="font-semibold text-neutral-900">{pickerDesign.category || 'Jewelry'}</span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Variations</span>
                    <span className="font-semibold text-neutral-900">{pickerDesign.variations.length} available</span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Total In Stock</span>
                    <span className="font-semibold text-neutral-900 font-mono">{pickerDesign.inStockTotal} pcs</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Variations List with Large Thumbnails & Zoom */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-neutral-600">Select Quantities by Variation</span>
                <span className="text-xs font-mono text-neutral-500">
                  Selected: <strong>{Object.values(pickerQtys).reduce((a, b) => a + (b || 0), 0)} pcs</strong>
                </span>
              </div>
              <div className="divide-y divide-neutral-200 border border-neutral-200 rounded-lg max-h-80 sm:max-h-96 overflow-y-auto">
                {pickerDesign.variations.map((v, idx) => (
                  <div key={v.id} className="p-3.5 flex items-center justify-between gap-4 hover:bg-neutral-50/70 transition-colors">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <ProductImage
                        src={v.photoUrl || pickerDesign.primaryPhoto}
                        alt={v.sku}
                        sizeClass="w-16 h-16 sm:w-20 sm:h-20 rounded-md border border-neutral-200 shrink-0"
                        zoomable
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-neutral-900">
                          {v.karat ? `${v.karat} · ` : ''}
                          {v.finish}, Size {v.size}
                        </div>
                        <div className="text-xs text-neutral-500 font-mono mt-0.5">
                          SKU: {v.sku}
                        </div>
                        <div className="text-xs font-mono tabular-nums text-neutral-600 mt-1">
                          In Stock:{' '}
                          <strong className={v.available > 0 ? 'text-emerald-700 font-medium' : 'text-neutral-500'}>
                            {v.available} pcs
                          </strong>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-neutral-500 font-medium hidden sm:inline">Qty:</span>
                      <NumericInput
                        min={0}
                        autoFocus={idx === 0}
                        value={pickerQtys[v.id] ?? 0}
                        onChange={(val) =>
                          setPickerQtys((prev) => ({
                            ...prev,
                            [v.id]: val,
                          }))
                        }
                        className="w-20 px-2.5 py-1.5 text-right text-sm font-mono tabular-nums border border-neutral-300 rounded focus:outline-none focus:border-neutral-900 bg-white"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-neutral-200">
              <button
                type="button"
                onClick={() => setPickerDesign(null)}
                className="px-4 py-2 text-sm border border-neutral-300 rounded hover:bg-neutral-50 text-neutral-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded shadow-xs"
              >
                Apply Quantities ({Object.values(pickerQtys).reduce((a, b) => a + (b || 0), 0)} pcs)
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Edit Client Modal */}
      {editingClient && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-base font-bold text-slate-900">Edit Client</h3>
              <button type="button" onClick={() => setEditingClient(null)} className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Client Name</label>
                <input
                  type="text"
                  value={editClientName}
                  onChange={(e) => setEditClientName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Phone / WhatsApp</label>
                <input
                  type="text"
                  value={editClientPhone}
                  onChange={(e) => setEditClientPhone(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={clientActionBusy}
                onClick={() => setEditingClient(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clientActionBusy || !editClientName.trim() || !editClientPhone.trim()}
                onClick={handleUpdateClient}
                className="px-3.5 py-2 text-xs font-bold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shadow-xs active:scale-[0.98] disabled:opacity-50"
              >
                {clientActionBusy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Client Confirmation Modal */}
      {deleteClientTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <h3 className="text-base font-bold text-slate-900">Delete Client {deleteClientTarget.name}?</h3>
            <p className="text-xs text-slate-600">
              Clients with existing orders cannot be deleted until their orders are removed first.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={clientActionBusy}
                onClick={() => setDeleteClientTarget(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clientActionBusy}
                onClick={handleDeleteClient}
                className="px-3.5 py-2 text-xs font-bold text-white bg-red-600 rounded-lg hover:bg-red-700 shadow-xs active:scale-[0.98] disabled:opacity-50"
              >
                {clientActionBusy ? 'Deleting...' : 'Delete Client'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
