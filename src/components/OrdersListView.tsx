import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronDown, ChevronRight, FileDown, Search, Trash2, Users, LayoutList, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { OrderItem } from '../types';
import { generateOrderConfirmationPdf, generateConsolidatedClientPdf } from '../utils/pdfGenerator';
import { DateRangePickerPopover, formatRangeLabel, type QuickDatePreset } from './DatePickers';
import { useFirebase } from './FirebaseContext';
import { ProductImage } from './ProductImage';

interface OrdersListViewProps {
  isAdmin: boolean;
  canViewWeight: boolean;
  canEditUnassigned: boolean;
  canCancelOrder: boolean;
  initialFilter?: string;
  onEditOrder: (order: OrderItem) => void;
}

const TABS = ['All Open', 'Unassigned', 'With Manufacturer', 'Ready to Deliver', 'Late', 'Completed', 'Cancelled', 'All'];

export function OrdersListView({
  isAdmin,
  canViewWeight,
  canEditUnassigned,
  canCancelOrder,
  initialFilter,
  onEditOrder,
}: OrdersListViewProps) {
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState(initialFilter && TABS.includes(initialFilter) ? initialFilter : 'All Open');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'consolidated'>('consolidated');
  const [selectedClientKey, setSelectedClientKey] = useState<string | null>(null);
  const [datePreset, setDatePreset] = useState<QuickDatePreset>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const dateBtnRef = useRef<HTMLButtonElement | null>(null);
  const { syncOrderToFirestore, deleteOrderFromFirestore } = useFirebase();

  const [reasonModal, setReasonModal] = useState<{ mode: 'cancel' | 'reopen'; order: OrderItem } | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<OrderItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function loadOrders() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ orders: OrderItem[] }>('/api/orders');
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadOrders();
  }, []);

  useEffect(() => {
    if (initialFilter && TABS.includes(initialFilter)) {
      setActiveTab(initialFilter);
    }
  }, [initialFilter]);

  const matchesSearch = (o: OrderItem, rawQuery: string) => {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return true;
    const qDigits = q.replace(/\D/g, '');
    const phoneDigits = o.clientPhone.replace(/\D/g, '');
    const hitHeader =
      o.orderNumber.toLowerCase().includes(q) ||
      o.clientName.toLowerCase().includes(q) ||
      o.clientPhone.toLowerCase().includes(q) ||
      (qDigits.length >= 2 && phoneDigits.includes(qDigits));
    const hitLines = o.lines.some(
      (l) => l.designCode.toLowerCase().includes(q) || l.designName.toLowerCase().includes(q) || l.sku.toLowerCase().includes(q),
    );
    return hitHeader || hitLines;
  };

  const filtered = useMemo(() => {
    return orders.filter((o) => {
      if (activeTab === 'All Open' && o.status !== 'Open') return false;
      if (activeTab === 'Unassigned' && (o.status !== 'Open' || o.totalUnassigned === 0)) return false;
      if (activeTab === 'With Manufacturer' && (o.status !== 'Open' || o.totalInWo === 0)) return false;
      if (activeTab === 'Ready to Deliver' && (o.status !== 'Open' || o.totalReady === 0)) return false;
      if (activeTab === 'Late' && !o.isLate) return false;
      if (activeTab === 'Completed' && o.status !== 'Completed') return false;
      if (activeTab === 'Cancelled' && o.status !== 'Cancelled') return false;

      if (dateFrom && o.orderDate < dateFrom) return false;
      if (dateTo && o.orderDate > dateTo) return false;

      return matchesSearch(o, search);
    });
  }, [orders, activeTab, search, dateFrom, dateTo]);

  const totalSearchMatchesAcrossAllTabs = useMemo(() => {
    if (!search.trim() || activeTab === 'All') return 0;
    return orders.filter((o) => matchesSearch(o, search)).length;
  }, [orders, activeTab, search]);

  const clientGroups = useMemo(() => {
    const map = new Map<string, { key: string; clientName: string; clientPhone: string; orders: OrderItem[] }>();
    for (const o of filtered) {
      const key = `${o.clientName}___${o.clientPhone}`;
      let group = map.get(key);
      if (!group) {
        group = { key, clientName: o.clientName, clientPhone: o.clientPhone, orders: [] };
        map.set(key, group);
      }
      group.orders.push(o);
    }
    return Array.from(map.values());
  }, [filtered]);

  const selectedClientGroup = useMemo(
    () => (selectedClientKey ? clientGroups.find((g) => g.key === selectedClientKey) || null : null),
    [clientGroups, selectedClientKey],
  );

  async function submitReasonAction() {
    if (!reasonModal || !reasonText.trim()) return;
    try {
      const targetOrder = reasonModal.order;
      const nextStatus: 'Open' | 'Cancelled' = reasonModal.mode === 'cancel' ? 'Cancelled' : 'Open';
      if (reasonModal.mode === 'cancel') {
        await apiFetch(`/api/orders/${targetOrder.id}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: reasonText.trim() }),
        });
      } else {
        await apiFetch(`/api/orders/${targetOrder.id}/reopen`, {
          method: 'POST',
          body: JSON.stringify({ reason: reasonText.trim() }),
        });
      }
      try {
        await syncOrderToFirestore({
          localId: targetOrder.id,
          orderNumber: targetOrder.orderNumber,
          clientId: targetOrder.clientId,
          clientName: targetOrder.clientName,
          clientPhone: targetOrder.clientPhone,
          orderDate: targetOrder.orderDate,
          deliveryDate: targetOrder.deliveryDate,
          notes: targetOrder.notes,
          totalOrdered: targetOrder.totalOrdered,
          status: nextStatus,
          cancelReason: reasonModal.mode === 'cancel' ? reasonText.trim() : targetOrder.cancelReason,
          reopenReason: reasonModal.mode === 'reopen' ? reasonText.trim() : targetOrder.reopenReason,
          takenBy: targetOrder.takenBy,
        });
      } catch (cloudErr) {
        console.warn('Firestore order status sync warning:', cloudErr);
      }
      setReasonModal(null);
      setReasonText('');
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  async function confirmDeleteOrder() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/orders/${deleteTarget.id}`, { method: 'DELETE' });
      try {
        await deleteOrderFromFirestore(deleteTarget.orderNumber);
      } catch (cloudErr) {
        console.warn('Firestore order delete warning:', cloudErr);
      }
      setDeleteTarget(null);
      if (expandedId === deleteTarget.id) setExpandedId(null);
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete order');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Filter & View Mode Bar */}
      <div className="surface-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[240px] max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search orders by client name, phone number, or order number"
              placeholder="Search by client name, phone number, or order number..."
              className="w-full pl-9 pr-8 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900 bg-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {search.trim() && (
              <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap font-semibold">
                {filtered.length} match{filtered.length === 1 ? '' : 'es'}
              </span>
            )}
            <button
              ref={dateBtnRef}
              type="button"
              onClick={() => setShowDatePicker((v) => !v)}
              className={`px-3 py-2 text-xs rounded-lg border inline-flex items-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-colors ${
                dateFrom || dateTo
                  ? 'border-slate-900 bg-slate-900 text-white font-bold shadow-xs'
                  : 'border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50'
              }`}
            >
              <Calendar className={`w-3.5 h-3.5 ${dateFrom || dateTo ? 'text-amber-300' : 'text-[#9A6B16]'}`} />
              {datePreset === 'all' && !dateFrom && !dateTo
                ? 'All Dates'
                : datePreset === 'today'
                ? 'Today'
                : datePreset === 'yesterday'
                ? 'Yesterday'
                : datePreset === 'last7'
                ? 'Last 7 Days'
                : datePreset === 'last30'
                ? 'Last 30 Days'
                : datePreset === 'last90'
                ? 'Last 90 Days'
                : datePreset === 'month'
                ? 'This Month'
                : datePreset === 'lastMonth'
                ? 'Last Month'
                : formatRangeLabel(dateFrom, dateTo, 'All Dates')}
            </button>
            <DateRangePickerPopover
              open={showDatePicker}
              onClose={() => setShowDatePicker(false)}
              anchorRef={dateBtnRef}
              fromDate={dateFrom}
              toDate={dateTo}
              activePreset={datePreset}
              allowAllTime
              preferredAlign="right"
              onApply={(from, to, nextPreset) => {
                setDatePreset(nextPreset);
                setDateFrom(from);
                setDateTo(to);
              }}
            />
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
              <button
                type="button"
                onClick={() => setViewMode('consolidated')}
                className={`px-3 py-1.5 text-xs rounded-md flex items-center gap-1.5 whitespace-nowrap active:scale-[0.98] ${
                  viewMode === 'consolidated' ? 'bg-slate-900 text-white font-bold shadow-xs' : 'text-slate-600 font-medium hover:text-slate-900'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                Consolidated by Client
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`px-3 py-1.5 text-xs rounded-md flex items-center gap-1.5 whitespace-nowrap active:scale-[0.98] ${
                  viewMode === 'list' ? 'bg-slate-900 text-white font-bold shadow-xs' : 'text-slate-600 font-medium hover:text-slate-900'
                }`}
              >
                <LayoutList className="w-3.5 h-3.5" />
                List
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit max-w-full">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setActiveTab(t)}
              className={`px-3 py-1.5 text-xs rounded-md whitespace-nowrap shrink-0 active:scale-[0.98] ${
                activeTab === t ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs' : 'text-slate-600 font-medium hover:text-slate-900'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
      )}

      {viewMode === 'consolidated' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-fade-up">
          {clientGroups.length === 0 ? (
            <div className="col-span-full py-12 text-center text-sm text-slate-500 surface-card space-y-2">
              <div>No clients match your current filters.</div>
              {search.trim() && totalSearchMatchesAcrossAllTabs > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('All')}
                  className="text-xs font-bold text-slate-900 underline"
                >
                  Show {totalSearchMatchesAcrossAllTabs} matching order{totalSearchMatchesAcrossAllTabs === 1 ? '' : 's'} across all statuses
                </button>
              )}
            </div>
          ) : (
            clientGroups.map((group) => {
              const totalOrders = group.orders.length;
              const totalPieces = group.orders.reduce((sum, o) => sum + o.totalOrdered, 0);
              const totalWeight = group.orders.reduce((sum, o) => sum + (o.totalWeight || 0), 0);
              const totalDelivered = group.orders.reduce((sum, o) => sum + o.totalDelivered, 0);

              return (
                <div
                  key={group.key}
                  onClick={() => setSelectedClientKey(group.key)}
                  className="group surface-card hover:border-slate-400 hover:shadow-md hover:-translate-y-0.5 p-4 cursor-pointer transition-all duration-150 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-slate-900 truncate">{group.clientName}</h3>
                      <p className="text-xs font-mono text-slate-500 mt-0.5">{group.clientPhone}</p>
                    </div>
                    <span className="text-xs font-bold font-mono text-[#9A6B16] shrink-0">
                      {totalOrders} Order{totalOrders === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-100 text-center">
                    <div className="bg-slate-50/90 p-2 rounded-lg">
                      <div className="text-[11px] font-medium text-slate-500">Ordered</div>
                      <div className="text-sm font-extrabold font-mono text-slate-900 mt-0.5">{totalPieces}</div>
                    </div>
                    <div className="bg-slate-50/90 p-2 rounded-lg">
                      <div className="text-[11px] font-medium text-slate-500">Delivered</div>
                      <div className="text-sm font-extrabold font-mono text-emerald-700 mt-0.5">{totalDelivered}</div>
                    </div>
                    {canViewWeight && (
                      <div className="bg-slate-50/90 p-2 rounded-lg">
                        <div className="text-[11px] font-medium text-slate-500">Weight</div>
                        <div className="text-sm font-extrabold font-mono text-slate-700 mt-0.5">{totalWeight.toFixed(1)}g</div>
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end pt-1">
                    <span className="text-xs font-bold text-[#9A6B16] group-hover:translate-x-0.5 transition-transform inline-flex items-center gap-1">
                      View Client Order Sheet →
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="table-shell animate-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white text-left">
                  <th className="py-3 px-3 w-8" />
                  <th className="py-3 px-3 font-semibold">Order No</th>
                  <th className="py-3 px-3 font-semibold">Client</th>
                  <th className="py-3 px-3 font-semibold">Date Given</th>
                  <th className="py-3 px-3 font-semibold">Delivery Date</th>
                  <th className="py-3 px-3 font-semibold text-right">Pieces</th>
                  {canViewWeight && <th className="py-3 px-3 font-semibold text-right">Wt (gm)</th>}
                  <th className="py-3 px-3 font-semibold">Status</th>
                  <th className="py-3 px-3 font-semibold">Taken By</th>
                  <th className="py-3 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <tr>
                    <td colSpan={canViewWeight ? 10 : 9} className="py-8 text-center text-neutral-500">
                      Loading orders...
                    </td>
                  </tr>
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={canViewWeight ? 10 : 9} className="py-8 text-center text-neutral-500 space-y-2">
                      <div>No orders match your current search or filter.</div>
                      {search.trim() && (
                        <div className="flex items-center justify-center gap-3">
                          {totalSearchMatchesAcrossAllTabs > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('All')}
                              className="text-xs font-medium text-neutral-900 underline"
                            >
                              Show {totalSearchMatchesAcrossAllTabs} matching order{totalSearchMatchesAcrossAllTabs === 1 ? '' : 's'} across all statuses
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSearch('')}
                            className="text-xs font-medium text-neutral-600 hover:text-neutral-900 underline"
                          >
                            Clear search
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ) : (
                  filtered.map((o) => {
                    const isExp = expandedId === o.id;
                    const canEditThis =
                      o.status !== 'Cancelled' && (isAdmin || (o.status === 'Open' && canEditUnassigned && o.isFullyUnassigned));
                    const canDeleteThis =
                      isAdmin || (o.totalDelivered === 0 && (canCancelOrder || (canEditUnassigned && o.isFullyUnassigned)));
                    return (
                      <Fragment key={o.id}>
                        <tr
                          className="hover:bg-neutral-50 cursor-pointer"
                          onClick={() => setExpandedId(isExp ? null : o.id)}
                        >
                          <td className="py-2.5 px-3 text-neutral-500">
                            {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-semibold text-neutral-900 whitespace-nowrap">
                            {o.orderNumber}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-neutral-900">{o.clientName}</div>
                            <div className="text-xs font-mono text-neutral-500">{o.clientPhone}</div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-xs text-neutral-700 whitespace-nowrap">{o.orderDate}</td>
                          <td className="py-2.5 px-3 font-mono text-xs whitespace-nowrap">
                            <span className={o.isLate ? 'text-red-700 font-semibold' : 'text-neutral-700'}>
                              {o.deliveryDate}
                              {o.isLate ? ' (Late)' : ''}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                            {o.totalOrdered}
                          </td>
                          {canViewWeight && (
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-neutral-700">
                              {(o.totalWeight || 0).toFixed(2)}
                            </td>
                          )}
                          <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                            <span
                              className={`font-medium ${
                                o.status === 'Completed'
                                  ? 'text-emerald-700'
                                  : o.status === 'Cancelled'
                                  ? 'text-red-700'
                                  : o.stageBadge === 'Ready to Deliver'
                                  ? 'text-emerald-700'
                                  : 'text-neutral-800'
                              }`}
                            >
                              {o.stageBadge}
                            </span>
                            {o.hasDraftWo && <span className="ml-1.5 text-amber-700">· WO Draft</span>}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-neutral-600">{o.takenBy}</td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => generateOrderConfirmationPdf(o)}
                                className="text-xs font-medium text-neutral-700 hover:text-neutral-900 flex items-center gap-1"
                                title="Download Client Confirmation PDF"
                              >
                                <FileDown className="w-3.5 h-3.5" />
                                PDF
                              </button>
                              {canEditThis && (
                                <button
                                  type="button"
                                  onClick={() => onEditOrder(o)}
                                  className="text-xs font-medium text-[#926314] hover:underline"
                                >
                                  Edit
                                </button>
                              )}
                              {o.status === 'Open' && canCancelOrder && o.totalDelivered === 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReasonModal({ mode: 'cancel', order: o });
                                    setReasonText('');
                                  }}
                                  className="text-xs font-medium text-amber-700 hover:underline"
                                >
                                  Cancel
                                </button>
                              )}
                              {o.status === 'Cancelled' && canCancelOrder && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReasonModal({ mode: 'reopen', order: o });
                                    setReasonText('');
                                  }}
                                  className="text-xs font-medium text-emerald-700 hover:underline"
                                >
                                  Reopen
                                </button>
                              )}
                              {canDeleteThis && (
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(o)}
                                  className="text-xs font-medium text-red-600 hover:underline inline-flex items-center gap-0.5"
                                  title="Delete Order"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Delete
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExp && (
                          <tr className="bg-neutral-50">
                            <td colSpan={canViewWeight ? 10 : 9} className="p-4">
                              <div className="bg-white border border-neutral-200 rounded p-3 space-y-3">
                                <div className="text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                                  Order Lines ({o.lines.length})
                                </div>
                                <table className="w-full text-xs border-collapse">
                                  <thead>
                                    <tr className="border-b border-neutral-200 text-neutral-500 text-left">
                                      <th className="py-1.5 px-2">Photo</th>
                                      <th className="py-1.5 px-2">Design Code & Name</th>
                                      <th className="py-1.5 px-2">SKU</th>
                                      <th className="py-1.5 px-2">Finish</th>
                                      <th className="py-1.5 px-2">Size</th>
                                      {canViewWeight && <th className="py-1.5 px-2 text-right">Wt (g)</th>}
                                      <th className="py-1.5 px-2 text-right">Ordered</th>
                                      <th className="py-1.5 px-2 text-right">In WO</th>
                                      <th className="py-1.5 px-2 text-right">Ready</th>
                                      <th className="py-1.5 px-2 text-right">Delivered</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-neutral-100">
                                    {o.lines.map((l) => (
                                      <tr key={l.id}>
                                        <td className="py-1.5 px-2 w-10">
                                          <div className="w-8 h-8 rounded bg-neutral-100 overflow-hidden border border-neutral-200">
                                            <ProductImage src={l.photoUrl} alt={l.designCode} sizeClass="w-full h-full" />
                                          </div>
                                        </td>
                                        <td className="py-1.5 px-2 font-medium text-neutral-900">
                                          <span className="font-mono text-[#926314] mr-1.5">{l.designCode}</span>
                                          {l.designName} {l.karat ? `(${l.karat})` : ''}
                                        </td>
                                        <td className="py-1.5 px-2 font-mono text-neutral-500">{l.sku}</td>
                                        <td className="py-1.5 px-2 text-neutral-700">{l.finish}</td>
                                        <td className="py-1.5 px-2 text-neutral-700">{l.size}</td>
                                        {canViewWeight && (
                                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-neutral-700">
                                            {(l.approxWeight || 0).toFixed(2)}
                                          </td>
                                        )}
                                        <td className="py-1.5 px-2 text-right font-mono font-bold">{l.qtyOrdered}</td>
                                        <td className="py-1.5 px-2 text-right font-mono text-amber-700">{l.qtyInWo}</td>
                                        <td className="py-1.5 px-2 text-right font-mono text-emerald-700">{l.qtyReady}</td>
                                        <td className="py-1.5 px-2 text-right font-mono text-blue-700">{l.qtyDelivered}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Client Consolidated Order Sheet Modal */}
      {selectedClientGroup && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Client Order Sheet — {selectedClientGroup.clientName}</h2>
                <p className="text-xs font-mono text-slate-500">Phone: {selectedClientGroup.clientPhone} · {selectedClientGroup.orders.length} Total Orders</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => generateConsolidatedClientPdf(selectedClientGroup.clientName, selectedClientGroup.clientPhone, selectedClientGroup.orders)}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 flex items-center gap-1.5 shadow-xs active:scale-[0.98]"
                >
                  <FileDown className="w-4 h-4" />
                  Download Client Order Sheet PDF
                </button>
                <button type="button" onClick={() => setSelectedClientKey(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {selectedClientGroup.orders.map((o) => {
                const canEditThis =
                  o.status !== 'Cancelled' && (isAdmin || (o.status === 'Open' && canEditUnassigned && o.isFullyUnassigned));
                const canDeleteThis =
                  isAdmin || (o.totalDelivered === 0 && (canCancelOrder || (canEditUnassigned && o.isFullyUnassigned)));
                return (
                <div key={o.id} className="border border-neutral-200 rounded p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono font-bold text-neutral-900">{o.orderNumber}</span>
                      <span className="text-xs text-neutral-500">Date Given: {o.orderDate}</span>
                      <span className="text-xs text-neutral-500">Delivery: {o.deliveryDate}</span>
                      <span className="text-xs font-semibold text-emerald-700">{o.stageBadge}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => generateOrderConfirmationPdf(o)}
                        className="text-xs font-medium text-neutral-700 hover:text-neutral-900 flex items-center gap-1"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        PDF
                      </button>
                      {canEditThis && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedClientKey(null);
                            onEditOrder(o);
                          }}
                          className="text-xs font-medium text-[#926314] hover:underline"
                        >
                          Edit
                        </button>
                      )}
                      {o.status === 'Open' && canCancelOrder && o.totalDelivered === 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setReasonModal({ mode: 'cancel', order: o });
                            setReasonText('');
                          }}
                          className="text-xs font-medium text-amber-700 hover:underline"
                        >
                          Cancel
                        </button>
                      )}
                      {o.status === 'Cancelled' && canCancelOrder && (
                        <button
                          type="button"
                          onClick={() => {
                            setReasonModal({ mode: 'reopen', order: o });
                            setReasonText('');
                          }}
                          className="text-xs font-medium text-emerald-700 hover:underline"
                        >
                          Reopen
                        </button>
                      )}
                      {canDeleteThis && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(o)}
                          className="text-xs font-medium text-red-600 hover:underline inline-flex items-center gap-0.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>

                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="text-neutral-500 text-left">
                        <th className="py-1 px-2">Photo</th>
                        <th className="py-1 px-2">Design Code & Name</th>
                        <th className="py-1 px-2">Finish</th>
                        <th className="py-1 px-2">Size</th>
                        <th className="py-1 px-2 text-right">Ordered</th>
                        <th className="py-1 px-2 text-right">Ready</th>
                        <th className="py-1 px-2 text-right">Delivered</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {o.lines.map((l) => (
                        <tr key={l.id}>
                          <td className="py-1.5 px-2 w-10">
                            <div className="w-8 h-8 rounded bg-neutral-100 overflow-hidden border border-neutral-200">
                              <ProductImage src={l.photoUrl} alt={l.designCode} sizeClass="w-full h-full" />
                            </div>
                          </td>
                          <td className="py-1.5 px-2 font-medium text-neutral-900">
                            <span className="font-mono text-[#926314] mr-1.5">{l.designCode}</span>
                            {l.designName} {l.karat ? `(${l.karat})` : ''}
                          </td>
                          <td className="py-1.5 px-2 text-neutral-700">{l.finish}</td>
                          <td className="py-1.5 px-2 text-neutral-700">{l.size}</td>
                          <td className="py-1.5 px-2 text-right font-mono font-bold">{l.qtyOrdered}</td>
                          <td className="py-1.5 px-2 text-right font-mono text-emerald-700">{l.qtyReady}</td>
                          <td className="py-1.5 px-2 text-right font-mono text-blue-700">{l.qtyDelivered}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Reason Modal for Cancel / Reopen */}
      {reasonModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <h3 className="text-base font-bold text-slate-900">
              {reasonModal.mode === 'cancel' ? 'Cancel Order' : 'Reopen Order'} — {reasonModal.order.orderNumber}
            </h3>
            <p className="text-xs text-slate-500">
              Please enter a reason for {reasonModal.mode === 'cancel' ? 'cancelling' : 'reopening'} this order.
            </p>
            <textarea
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder="Enter reason..."
              className="w-full h-24 text-xs border border-slate-300 rounded-lg p-2.5 focus:outline-none focus:border-slate-900"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReasonModal(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 active:scale-[0.98]"
              >
                Close
              </button>
              <button
                type="button"
                onClick={submitReasonAction}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 active:scale-[0.98]"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Delete Order Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <h3 className="text-base font-bold text-slate-900">
              Delete Order {deleteTarget.orderNumber}?
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              This permanently deletes order <span className="font-mono font-bold">{deleteTarget.orderNumber}</span> for{' '}
              <span className="font-bold">{deleteTarget.clientName}</span> ({deleteTarget.totalOrdered} pcs) and releases any linked stock or work-order allocations.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 active:scale-[0.98] disabled:opacity-50"
              >
                Keep Order
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDeleteOrder}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 active:scale-[0.98] disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
