import { useEffect, useMemo, useState } from 'react';
import { FileDown, LayoutGrid, List, Plus, Search, Trash2, UserPlus, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { ClientItem, DesignItem, OrderItem, VariationItem } from '../types';
import { generateOrderConfirmationPdf } from '../utils/pdfGenerator';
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
  const [showNewClient, setShowNewClient] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');

  const [designQuery, setDesignQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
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
            orderNumber: fullOrder.orderNumber,
            clientId: fullOrder.clientId,
            clientName: fullOrder.clientName,
            clientPhone: fullOrder.clientPhone,
            orderDate: fullOrder.orderDate,
            deliveryDate: fullOrder.deliveryDate,
            notes: fullOrder.notes,
            totalOrdered: fullOrder.totalOrdered,
            status: fullOrder.status,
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
    if (!q) return clients.slice(0, 8);
    return clients.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q)).slice(0, 12);
  }, [clients, clientQuery]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    designs.forEach((d) => {
      if (d.category) set.add(d.category);
    });
    return ['All', ...Array.from(set).sort()];
  }, [designs]);

  const filteredDesigns = useMemo(() => {
    const q = designQuery.trim().toLowerCase();
    return designs.filter((d) => {
      if (selectedCategory !== 'All' && d.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        d.designCode.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        (d.category && d.category.toLowerCase().includes(q))
      );
    });
  }, [designs, designQuery, selectedCategory]);

  const totalPieces = activeBasket.items.reduce((a, b) => a + b.qty, 0);

  return (
    <div className="space-y-4">
      {/* Multi-client Draft Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white border border-neutral-200 rounded p-2">
        {baskets.map((b) => (
          <div
            key={b.id}
            className={`flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded border cursor-pointer ${
              b.id === activeBasket.id
                ? 'bg-neutral-900 text-white border-neutral-900'
                : 'bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100'
            }`}
            onClick={() => onChangeBaskets(baskets, b.id)}
          >
            <span className="truncate max-w-[140px]">
              {b.editingOrderNumber ? `Edit ${b.editingOrderNumber}` : b.label}
            </span>
            {b.items.length > 0 && <span className="font-mono opacity-80">({b.items.reduce((a, c) => a + c.qty, 0)})</span>}
            {baskets.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rem = baskets.filter((x) => x.id !== b.id);
                  onChangeBaskets(rem, b.id === activeBasket.id ? rem[0].id : activeBasket.id);
                }}
                className="opacity-70 hover:opacity-100"
                aria-label="Close draft tab"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => {
            const next = createEmptyBasket(baskets.length + 1);
            onChangeBaskets([...baskets, next], next.id);
          }}
          className="px-2.5 py-1.5 text-xs font-medium text-[#926314] hover:bg-amber-50 rounded flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5" />
          New Client Tab
        </button>
      </div>

      {savedOrder && (
        <div className="bg-emerald-50 border border-emerald-200 rounded px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-emerald-900">
            Order <span className="font-mono font-semibold">{savedOrder.orderNumber}</span> saved for{' '}
            <span className="font-semibold">{savedOrder.clientName}</span> ({savedOrder.totalOrdered} pcs · Status: {savedOrder.stageBadge}).
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => generateOrderConfirmationPdf(savedOrder)}
              className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-800 hover:bg-emerald-900 rounded flex items-center gap-1.5"
            >
              <FileDown className="w-3.5 h-3.5" />
              Download Client PDF
            </button>
            <button
              type="button"
              onClick={() => setSavedOrder(null)}
              className="text-xs text-emerald-800 underline px-2"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Client, Delivery Date, Notes, & Basket Lines */}
        <div className="lg:col-span-7 bg-white border border-neutral-200 rounded p-5 space-y-5">
          {/* Client Selection */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-sm font-semibold text-neutral-900">1. Client</label>
              {!activeBasket.editingOrderId && (
                <button
                  type="button"
                  onClick={() => setShowNewClient((v) => !v)}
                  className="text-xs font-medium text-[#926314] hover:underline flex items-center gap-1"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {showNewClient ? 'Cancel New Client' : 'Add New Client'}
                </button>
              )}
            </div>

            {showNewClient ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 bg-neutral-50 border border-neutral-200 rounded">
                <input
                  type="text"
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="Client Name"
                  className="px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white"
                />
                <input
                  type="text"
                  value={newClientPhone}
                  onChange={(e) => setNewClientPhone(e.target.value)}
                  placeholder="WhatsApp / Phone"
                  className="px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white"
                />
                <button
                  type="button"
                  onClick={handleCreateClient}
                  className="px-3 py-1.5 text-sm font-medium text-white bg-neutral-900 rounded hover:bg-neutral-800"
                >
                  Save Client
                </button>
              </div>
            ) : activeBasket.clientId ? (
              <div className="flex items-center justify-between px-3 py-2 bg-neutral-50 border border-neutral-200 rounded">
                <div>
                  <span className="text-sm font-semibold text-neutral-900">{activeBasket.clientName}</span>
                  <span className="text-xs text-neutral-500 ml-2 font-mono">{activeBasket.clientPhone}</span>
                </div>
                {!activeBasket.editingOrderId && (
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveBasket({
                        clientId: null,
                        clientName: '',
                        clientPhone: '',
                        label: 'Order Draft',
                        existingUnassignedOrder: null,
                        appendToOrderId: null,
                      })
                    }
                    className="text-xs text-neutral-600 hover:text-neutral-900 underline"
                  >
                    Change
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={clientQuery}
                    onChange={(e) => setClientQuery(e.target.value)}
                    placeholder="Search client by name or phone..."
                    className="w-full pl-9 pr-3 py-2 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                  />
                </div>
                <div className="border border-neutral-200 rounded divide-y divide-neutral-100 max-h-40 overflow-y-auto">
                  {filteredClients.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => selectClient(c)}
                      className="w-full px-3 py-2 text-left text-sm hover:bg-neutral-50 flex items-center justify-between"
                    >
                      <span className="font-medium text-neutral-900">{c.name}</span>
                      <span className="text-xs font-mono text-neutral-500">{c.phone}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Double-order check prompt */}
            {activeBasket.existingUnassignedOrder && !activeBasket.editingOrderId && (
              <div className="mt-2.5 p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                <div>
                  This client already has an Unassigned order{' '}
                  <span className="font-mono font-semibold">{activeBasket.existingUnassignedOrder.order_number}</span> (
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
                    className={`px-2.5 py-1 rounded font-medium border ${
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
                      className="underline text-amber-800"
                    >
                      Create New Instead
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Order Date, Delivery Date & WhatsApp Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">Order Date (Date Received)</label>
              <input
                type="date"
                value={activeBasket.orderDate}
                onChange={(e) => {
                  const val = e.target.value;
                  const d = new Date(val + 'T00:00:00Z');
                  if (!isNaN(d.getTime())) {
                    d.setUTCDate(d.getUTCDate() + 15);
                    updateActiveBasket({ orderDate: val, deliveryDate: d.toISOString().slice(0, 10) });
                  } else {
                    updateActiveBasket({ orderDate: val });
                  }
                }}
                className="w-full px-3 py-2 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">Expected Delivery Date</label>
              <input
                type="date"
                value={activeBasket.deliveryDate}
                onChange={(e) => updateActiveBasket({ deliveryDate: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-neutral-700 mb-1">
                WhatsApp Message / Notes (saved as proof)
              </label>
              <textarea
                rows={2}
                value={activeBasket.notes}
                onChange={(e) => updateActiveBasket({ notes: e.target.value })}
                placeholder="Paste original client WhatsApp message here..."
                className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
          </div>

          {/* Order Items Table */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-neutral-900">2. Selected Items</h3>
              <span className="text-xs font-mono tabular-nums text-neutral-600">
                Total: {totalPieces} pcs
              </span>
            </div>

            {activeBasket.items.length === 0 ? (
              <div className="border border-dashed border-neutral-300 rounded p-6 text-center text-sm text-neutral-500">
                Pick a design from the catalog panel on the right or type a Design ID to add variations.
              </div>
            ) : (
              <div className="border border-neutral-200 rounded overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-[#1F2937] text-white text-left">
                      <th className="py-2 px-3 font-medium">Design / SKU</th>
                      <th className="py-2 px-3 font-medium">Finish / Size</th>
                      <th className="py-2 px-3 font-medium text-right">In Stock</th>
                      <th className="py-2 px-3 font-medium text-right w-24">Qty</th>
                      <th className="py-2 px-3 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {activeBasket.items.map((item) => (
                      <tr key={item.variationId} className="hover:bg-neutral-50">
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-3">
                            <ProductImage src={item.photoUrl} alt={item.sku} sizeClass="w-14 h-14 rounded border border-neutral-200 shrink-0" zoomable />
                            <div>
                              <div className="font-semibold text-neutral-900">
                                {item.designCode} {item.designName}
                              </div>
                              <div className="font-mono text-xs text-neutral-500">{item.sku}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2 px-3 text-neutral-700">
                          {item.karat ? `${item.karat} · ` : ''}
                          {item.finish}, {item.size}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">
                          {item.stockAvailable}
                        </td>
                        <td className="py-2 px-3 text-right">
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
                            className="w-16 px-2 py-1 text-right text-sm font-mono tabular-nums border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                          />
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              updateActiveBasket({
                                items: activeBasket.items.filter((x) => x.variationId !== item.variationId),
                              })
                            }
                            className="p-1 text-neutral-400 hover:text-red-600"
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

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-neutral-200">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveOrder}
              className="px-5 py-2.5 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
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
        <div className="lg:col-span-5 bg-white border border-neutral-200 rounded p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-neutral-900">Pick Design</h3>
              <p className="text-xs text-neutral-500">Tap to select variations & quantities</p>
            </div>
            <div className="flex items-center gap-1 bg-neutral-100 p-0.5 rounded border border-neutral-200 shrink-0">
              <button
                type="button"
                onClick={() => setDesignViewMode('grid')}
                className={`px-2 py-1 rounded text-xs flex items-center gap-1 transition-colors ${
                  designViewMode === 'grid'
                    ? 'bg-white shadow-xs text-neutral-900 font-medium'
                    : 'text-neutral-500 hover:text-neutral-900'
                }`}
                title="Large Photo Cards"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Photos</span>
              </button>
              <button
                type="button"
                onClick={() => setDesignViewMode('list')}
                className={`px-2 py-1 rounded text-xs flex items-center gap-1 transition-colors ${
                  designViewMode === 'list'
                    ? 'bg-white shadow-xs text-neutral-900 font-medium'
                    : 'text-neutral-500 hover:text-neutral-900'
                }`}
                title="List View"
              >
                <List className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">List</span>
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={designQuery}
              onChange={(e) => setDesignQuery(e.target.value)}
              placeholder="Type Design ID (e.g. LP101) or name..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
            />
          </div>

          {categories.length > 1 && (
            <div className="flex items-center gap-1 overflow-x-auto pb-1 text-xs">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded whitespace-nowrap transition-colors ${
                    selectedCategory === cat
                      ? 'bg-neutral-900 text-white font-medium'
                      : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}

          {filteredDesigns.length === 0 ? (
            <div className="p-8 text-center text-sm text-neutral-500 border border-dashed border-neutral-200 rounded">
              No designs found matching current filter.
            </div>
          ) : designViewMode === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 max-h-[560px] overflow-y-auto pr-1">
              {filteredDesigns.map((d) => (
                <div
                  key={d.id}
                  onClick={() => openVariationPicker(d)}
                  className="group relative border border-neutral-200 rounded-lg hover:border-neutral-900 bg-white hover:bg-neutral-50/50 p-2.5 flex flex-col justify-between cursor-pointer transition-all hover:shadow-sm"
                >
                  <div className="relative w-full aspect-square bg-neutral-100 rounded-md overflow-hidden mb-2 flex items-center justify-center">
                    <ProductImage
                      src={d.primaryPhoto}
                      alt={d.name}
                      sizeClass="w-full h-full object-cover"
                      zoomable
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-xs font-bold text-[#926314]">{d.designCode}</span>
                      {d.category && (
                        <span className="text-[10px] px-1.5 py-0.5 bg-neutral-100 text-neutral-600 rounded font-medium truncate max-w-[70px]">
                          {d.category}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-semibold text-neutral-900 line-clamp-1 mt-0.5" title={d.name}>
                      {d.name}
                    </div>
                    <div className="text-[11px] text-neutral-500 tabular-nums mt-1 flex items-center justify-between">
                      <span>{d.variations.length} var</span>
                      <span className="font-mono text-neutral-700 font-medium">Stock: {d.inStockTotal}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="divide-y divide-neutral-200 border border-neutral-200 rounded-lg max-h-[560px] overflow-y-auto">
              {filteredDesigns.map((d) => (
                <div
                  key={d.id}
                  onClick={() => openVariationPicker(d)}
                  className="flex items-center gap-3.5 p-3 hover:bg-neutral-50 cursor-pointer transition-colors"
                >
                  <ProductImage src={d.primaryPhoto} alt={d.name} sizeClass="w-20 h-20 rounded-md border border-neutral-200 shrink-0" zoomable />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-[#926314]">{d.designCode}</span>
                      {d.category && (
                        <span className="text-[10px] px-1.5 py-0.5 bg-neutral-100 text-neutral-600 rounded">
                          {d.category}
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-semibold text-neutral-900 truncate mt-0.5">{d.name}</div>
                    <div className="text-xs text-neutral-500 tabular-nums mt-1.5 flex items-center gap-4">
                      <span>{d.variations.length} variations</span>
                      <span>Stock: <strong className="font-mono text-neutral-800">{d.inStockTotal} pcs</strong></span>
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
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 backdrop-blur-xs" onClick={() => setPickerDesign(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyPickerToBasket();
            }}
            className="bg-white border border-neutral-200 rounded-xl max-w-2xl w-full p-5 space-y-4 shadow-xl"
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
    </div>
  );
}
