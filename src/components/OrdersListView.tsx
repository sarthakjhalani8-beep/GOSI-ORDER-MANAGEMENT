import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileDown, Search, Users, LayoutList, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { OrderItem } from '../types';
import { generateOrderConfirmationPdf, generateConsolidatedClientPdf } from '../utils/pdfGenerator';
import { ProductImage } from './ProductImage';

interface OrdersListViewProps {
  isAdmin: boolean;
  canViewWeight: boolean;
  canEditUnassigned: boolean;
  canCancelOrder: boolean;
  initialFilter?: string;
  onEditOrder: (order: OrderItem) => void;
}

const TABS = ['All Open', 'Unassigned', 'With Manufacturer', 'Ready to Deliver', 'Late', 'Completed', 'Cancelled'];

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
  const [viewMode, setViewMode] = useState<'list' | 'consolidated'>('list');
  const [selectedClientGroup, setSelectedClientGroup] = useState<{ clientName: string; clientPhone: string; orders: OrderItem[] } | null>(null);

  const [reasonModal, setReasonModal] = useState<{ mode: 'cancel' | 'reopen'; order: OrderItem } | null>(null);
  const [reasonText, setReasonText] = useState('');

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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (activeTab === 'All Open' && o.status !== 'Open') return false;
      if (activeTab === 'Unassigned' && (o.status !== 'Open' || o.totalUnassigned === 0)) return false;
      if (activeTab === 'With Manufacturer' && (o.status !== 'Open' || o.totalInWo === 0)) return false;
      if (activeTab === 'Ready to Deliver' && (o.status !== 'Open' || o.totalReady === 0)) return false;
      if (activeTab === 'Late' && !o.isLate) return false;
      if (activeTab === 'Completed' && o.status !== 'Completed') return false;
      if (activeTab === 'Cancelled' && o.status !== 'Cancelled') return false;

      if (q) {
        const hitHeader =
          o.orderNumber.toLowerCase().includes(q) ||
          o.clientName.toLowerCase().includes(q) ||
          o.clientPhone.includes(q);
        const hitLines = o.lines.some(
          (l) => l.designCode.toLowerCase().includes(q) || l.designName.toLowerCase().includes(q) || l.sku.toLowerCase().includes(q)
        );
        if (!hitHeader && !hitLines) return false;
      }
      return true;
    });
  }, [orders, activeTab, search]);

  const clientGroups = useMemo(() => {
    const map = new Map<string, { clientName: string; clientPhone: string; orders: OrderItem[] }>();
    for (const o of filtered) {
      const key = `${o.clientName}___${o.clientPhone}`;
      let group = map.get(key);
      if (!group) {
        group = { clientName: o.clientName, clientPhone: o.clientPhone, orders: [] };
        map.set(key, group);
      }
      group.orders.push(o);
    }
    return Array.from(map.values());
  }, [filtered]);

  async function submitReasonAction() {
    if (!reasonModal || !reasonText.trim()) return;
    try {
      if (reasonModal.mode === 'cancel') {
        await apiFetch(`/api/orders/${reasonModal.order.id}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: reasonText.trim() }),
        });
      } else {
        await apiFetch(`/api/orders/${reasonModal.order.id}/reopen`, {
          method: 'POST',
          body: JSON.stringify({ reason: reasonText.trim() }),
        });
      }
      setReasonModal(null);
      setReasonText('');
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  return (
    <div className="space-y-4">
      {/* Filter & View Mode Bar */}
      <div className="bg-white border border-neutral-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded">
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setActiveTab(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === t ? 'bg-white text-neutral-900 border border-neutral-200' : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1 whitespace-nowrap ${
                viewMode === 'list' ? 'bg-white text-neutral-900 shadow-sm border border-neutral-200' : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
              List
            </button>
            <button
              type="button"
              onClick={() => setViewMode('consolidated')}
              className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1 whitespace-nowrap ${
                viewMode === 'consolidated' ? 'bg-white text-neutral-900 shadow-sm border border-neutral-200' : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Consolidated by Client
            </button>
          </div>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ORD#, client, design..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
          />
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
      )}

      {viewMode === 'consolidated' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {clientGroups.length === 0 ? (
            <div className="col-span-full py-12 text-center text-sm text-neutral-500 bg-white border border-neutral-200 rounded">
              No clients found in this view.
            </div>
          ) : (
            clientGroups.map((group) => {
              const totalOrders = group.orders.length;
              const totalPieces = group.orders.reduce((sum, o) => sum + o.totalOrdered, 0);
              const totalWeight = group.orders.reduce((sum, o) => sum + (o.totalWeight || 0), 0);
              const totalDelivered = group.orders.reduce((sum, o) => sum + o.totalDelivered, 0);

              return (
                <div
                  key={group.clientPhone}
                  onClick={() => setSelectedClientGroup(group)}
                  className="bg-white border border-neutral-200 hover:border-neutral-400 rounded p-4 cursor-pointer transition-all space-y-3 shadow-sm hover:shadow"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 className="text-base font-bold text-neutral-900">{group.clientName}</h3>
                      <p className="text-xs font-mono text-neutral-500">{group.clientPhone}</p>
                    </div>
                    <span className="px-2 py-1 text-xs font-semibold bg-neutral-100 text-neutral-800 rounded">
                      {totalOrders} Order{totalOrders === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-neutral-100 text-center">
                    <div className="bg-neutral-50 p-2 rounded">
                      <div className="text-[11px] text-neutral-500">Ordered</div>
                      <div className="text-sm font-bold font-mono text-neutral-900">{totalPieces}</div>
                    </div>
                    <div className="bg-neutral-50 p-2 rounded">
                      <div className="text-[11px] text-neutral-500">Delivered</div>
                      <div className="text-sm font-bold font-mono text-emerald-700">{totalDelivered}</div>
                    </div>
                    {canViewWeight && (
                      <div className="bg-neutral-50 p-2 rounded">
                        <div className="text-[11px] text-neutral-500">Weight</div>
                        <div className="text-sm font-bold font-mono text-neutral-700">{totalWeight.toFixed(1)}g</div>
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end pt-1">
                    <span className="text-xs font-medium text-[#926314] hover:underline">
                      View Client Order Sheet →
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="bg-white border border-neutral-200 rounded overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-[#1F2937] text-white text-left">
                  <th className="py-2.5 px-3 w-8" />
                  <th className="py-2.5 px-3 font-medium">Order No</th>
                  <th className="py-2.5 px-3 font-medium">Client</th>
                  <th className="py-2.5 px-3 font-medium">Date Given</th>
                  <th className="py-2.5 px-3 font-medium">Delivery Date</th>
                  <th className="py-2.5 px-3 font-medium text-right">Pieces</th>
                  {canViewWeight && <th className="py-2.5 px-3 font-medium text-right">Wt (gm)</th>}
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">Taken By</th>
                  <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {loading ? (
                  <tr>
                    <td colSpan={canViewWeight ? 10 : 9} className="py-8 text-center text-neutral-500">
                      Loading orders...
                    </td>
                  </tr>
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={canViewWeight ? 10 : 9} className="py-8 text-center text-neutral-500">
                      No orders in this view.
                    </td>
                  </tr>
                ) : (
                  filtered.map((o) => {
                    const isExp = expandedId === o.id;
                    const canEditThis = o.status === 'Open' && ((canEditUnassigned && o.isFullyUnassigned) || isAdmin);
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
                              {canEditThis && o.isFullyUnassigned && (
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
                                  className="text-xs font-medium text-red-600 hover:underline"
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
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-200 pb-3">
              <div>
                <h2 className="text-lg font-bold text-neutral-900">Client Order Sheet — {selectedClientGroup.clientName}</h2>
                <p className="text-xs font-mono text-neutral-500">Phone: {selectedClientGroup.clientPhone} · {selectedClientGroup.orders.length} Total Orders</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => generateConsolidatedClientPdf(selectedClientGroup.clientName, selectedClientGroup.clientPhone, selectedClientGroup.orders)}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#1F2937] rounded hover:bg-neutral-800 flex items-center gap-1"
                >
                  <FileDown className="w-4 h-4" />
                  Download Client Order Sheet PDF
                </button>
                <button type="button" onClick={() => setSelectedClientGroup(null)} className="p-1 text-neutral-500 hover:text-neutral-900">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {selectedClientGroup.orders.map((o) => (
                <div key={o.id} className="border border-neutral-200 rounded p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-2">
                    <div className="flex items-center gap-3">
                      <span className="font-mono font-bold text-neutral-900">{o.orderNumber}</span>
                      <span className="text-xs text-neutral-500">Date Given: {o.orderDate}</span>
                      <span className="text-xs text-neutral-500">Delivery: {o.deliveryDate}</span>
                    </div>
                    <span className="text-xs font-semibold text-emerald-700">{o.stageBadge}</span>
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
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Reason Modal for Cancel / Reopen */}
      {reasonModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded max-w-md w-full p-5 space-y-4">
            <h3 className="text-base font-semibold text-neutral-900">
              {reasonModal.mode === 'cancel' ? 'Cancel Order' : 'Reopen Order'} — {reasonModal.order.orderNumber}
            </h3>
            <p className="text-xs text-neutral-500">
              Please enter a reason for {reasonModal.mode === 'cancel' ? 'cancelling' : 'reopening'} this order.
            </p>
            <textarea
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder="Enter reason..."
              className="w-full h-24 text-xs border border-neutral-300 rounded p-2 focus:outline-none focus:border-neutral-900"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReasonModal(null)}
                className="px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 rounded hover:bg-neutral-200"
              >
                Close
              </button>
              <button
                type="button"
                onClick={submitReasonAction}
                className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-900 rounded hover:bg-neutral-800"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
