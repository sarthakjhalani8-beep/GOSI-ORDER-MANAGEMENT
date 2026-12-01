import { useEffect, useState } from 'react';
import { Check, FileDown, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { ReadyClientGroup } from '../types';
import { generateDeliveryNotePdf } from '../utils/pdfGenerator';
import { SingleDateInput } from './DatePickers';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';

interface DeliveryViewProps {
  canMarkDelivery: boolean;
}

interface RecentDelivery {
  id: number;
  delivery_note_no: string;
  order_number: string;
  client_name: string;
  sku: string;
  design_code: string;
  design_name: string;
  finish: string;
  size: string;
  qty: number;
  delivery_date: string;
  courier_note: string;
  delivered_by: string;
}

export function DeliveryView({ canMarkDelivery }: DeliveryViewProps) {
  const [deliveryMode, setDeliveryMode] = useState<'simple' | 'detailed'>('simple');
  const [clientsReady, setClientsReady] = useState<ReadyClientGroup[]>([]);
  const [recentDeliveries, setRecentDeliveries] = useState<RecentDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Delivery Modal state
  const [activeClient, setActiveClient] = useState<ReadyClientGroup | null>(null);
  const [qtyMap, setQtyMap] = useState<Record<number, number>>({});
  const [deliveryDate, setDeliveryDate] = useState(new Date().toISOString().slice(0, 10));
  const [courierNote, setCourierNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [lastDeliveryNote, setLastDeliveryNote] = useState<{
    deliveryNoteNo: string;
    clientName: string;
    clientPhone: string;
    deliveryDate: string;
    courierNote: string;
    totalPieces: number;
    items: Array<{ designCode: string; designName: string; sku: string; finish: string; size: string; karat: string; qty: number }>;
    completedOrders: string[];
  } | null>(null);

  async function loadReady() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{
        deliveryMode: 'simple' | 'detailed';
        clientsReady: ReadyClientGroup[];
        recentDeliveries: RecentDelivery[];
      }>('/api/deliveries/ready');
      setDeliveryMode(res.deliveryMode);
      setClientsReady(res.clientsReady);
      setRecentDeliveries(res.recentDeliveries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ready deliveries');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadReady();
  }, []);

  function openDeliverModal(client: ReadyClientGroup) {
    setActiveClient(client);
    const map: Record<number, number> = {};
    for (const l of client.lines) {
      map[l.orderLineId] = l.qtyReady;
    }
    setQtyMap(map);
    setDeliveryDate(new Date().toISOString().slice(0, 10));
    setCourierNote('');
  }

  async function submitDelivery() {
    if (!activeClient) return;
    const items = activeClient.lines
      .map((l) => ({ orderLineId: l.orderLineId, qty: qtyMap[l.orderLineId] || 0 }))
      .filter((x) => x.qty > 0);
    if (items.length === 0) {
      setError('Select at least one piece to deliver.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        deliveryNoteNo: string;
        clientName: string;
        clientPhone: string;
        deliveryDate: string;
        courierNote: string;
        totalPieces: number;
        items: Array<{ designCode: string; designName: string; sku: string; finish: string; size: string; karat: string; qty: number }>;
        completedOrders: string[];
      }>('/api/deliveries', {
        method: 'POST',
        body: JSON.stringify({
          clientId: activeClient.clientId,
          deliveryDate,
          courierNote,
          items,
        }),
      });
      setActiveClient(null);
      setLastDeliveryNote(res);
      await loadReady();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delivery failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {lastDeliveryNote && (
        <div className="bg-emerald-50 border border-emerald-200 rounded px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-emerald-900">
            Delivered <span className="font-mono font-semibold">{lastDeliveryNote.totalPieces} pcs</span> to{' '}
            <span className="font-semibold">{lastDeliveryNote.clientName}</span>.
            {lastDeliveryNote.completedOrders.length > 0 && (
              <span className="ml-2">
                Order(s) auto-completed: <span className="font-mono font-semibold">{lastDeliveryNote.completedOrders.join(', ')}</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {deliveryMode === 'detailed' && (
              <button
                type="button"
                onClick={() => generateDeliveryNotePdf(lastDeliveryNote)}
                className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-800 hover:bg-emerald-900 rounded flex items-center gap-1.5"
              >
                <FileDown className="w-3.5 h-3.5" />
                Download Delivery Note PDF
              </button>
            )}
            <button
              type="button"
              onClick={() => setLastDeliveryNote(null)}
              className="text-xs text-emerald-800 underline px-2"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {error && <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>}

      {/* Client-wise Ready to Deliver */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 tracking-tight">Ready to Deliver (Client-wise)</h2>
          <span className="text-xs font-medium text-slate-500">
            Mode: <span className="font-semibold text-slate-700">{deliveryMode === 'detailed' ? 'Detailed (Delivery Note PDF)' : 'Simple (Quick Mark Delivered)'}</span>
          </span>
        </div>

        {loading ? (
          <div className="surface-card p-8 text-center text-sm text-slate-500">
            Loading ready stock...
          </div>
        ) : clientsReady.length === 0 ? (
          <div className="surface-card p-8 text-center text-sm text-slate-500">
            No items are currently ready for client delivery.
          </div>
        ) : (
          clientsReady.map((client) => (
            <div key={client.clientId} className="table-shell animate-fade-up">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-slate-900">{client.clientName}</span>
                  <span className="text-xs font-mono text-slate-500">{client.clientPhone}</span>
                  <span className="text-xs font-mono font-bold text-emerald-700 tabular-nums">
                    · {client.totalReady} pcs ready
                  </span>
                </div>
                {canMarkDelivery && (
                  <button
                    type="button"
                    onClick={() => openDeliverModal(client)}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-xs active:scale-[0.98] flex items-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {deliveryMode === 'detailed' ? 'Create Delivery Note' : 'Mark Delivered'}
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-900 text-white text-left">
                      <th className="py-2.5 px-3 font-semibold">Order No</th>
                      <th className="py-2.5 px-3 font-semibold">Design</th>
                      <th className="py-2.5 px-3 font-semibold">Variation</th>
                      <th className="py-2.5 px-3 font-semibold">Client Delivery</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Ordered</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Already Delivered</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Ready Now</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80">
                    {client.lines.map((l) => (
                      <tr key={l.orderLineId} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 px-3 font-mono text-xs font-bold text-[#9A6B16]">{l.orderNumber}</td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2.5">
                            <ProductImage src={l.photoUrl} alt={l.sku} sizeClass="w-8 h-8" zoomable />
                            <span className="font-semibold text-slate-900">
                              {l.designCode} {l.designName}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {l.karat ? `${l.karat} · ` : ''}
                          {l.finish}, {l.size}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs text-slate-700">{l.deliveryDate}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">{l.qtyOrdered}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">{l.qtyDelivered}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                          {l.qtyReady}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Recent Deliveries Log */}
      {recentDeliveries.length > 0 && (
        <div className="table-shell animate-fade-up">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80">
            <h3 className="text-sm font-bold text-slate-900">Recent Deliveries</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-neutral-100 text-neutral-700 text-left">
                  <th className="py-2 px-3 font-medium">Date</th>
                  <th className="py-2 px-3 font-medium">Note #</th>
                  <th className="py-2 px-3 font-medium">Client</th>
                  <th className="py-2 px-3 font-medium">Order</th>
                  <th className="py-2 px-3 font-medium">Design / Variation</th>
                  <th className="py-2 px-3 font-medium text-right">Qty</th>
                  <th className="py-2 px-3 font-medium">Courier / Vehicle</th>
                  <th className="py-2 px-3 font-medium">By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {recentDeliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 px-3 font-mono">{d.delivery_date}</td>
                    <td className="py-2 px-3 font-mono text-neutral-600">{d.delivery_note_no || '-'}</td>
                    <td className="py-2 px-3 font-medium text-neutral-900">{d.client_name}</td>
                    <td className="py-2 px-3 font-mono">{d.order_number}</td>
                    <td className="py-2 px-3">
                      {d.design_code} {d.design_name} ({d.finish}, {d.size})
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{d.qty}</td>
                    <td className="py-2 px-3 text-neutral-600">{d.courier_note || '-'}</td>
                    <td className="py-2 px-3 text-neutral-600">{d.delivered_by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Delivery Confirmation Modal */}
      {activeClient && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-2xl w-full p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {deliveryMode === 'detailed' ? 'Create Delivery Note' : 'Mark Delivered'} — {activeClient.clientName}
              </h3>
              <button type="button" onClick={() => setActiveClient(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Delivery Date</label>
                <SingleDateInput
                  value={deliveryDate}
                  onChange={setDeliveryDate}
                  ariaLabel="Delivery Date"
                />
              </div>
              {deliveryMode === 'detailed' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Courier / Vehicle Note</label>
                  <input
                    type="text"
                    value={courierNote}
                    onChange={(e) => setCourierNote(e.target.value)}
                    placeholder="e.g. Hand delivery by Ramesh / Angadia"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                  />
                </div>
              )}
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-72">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-white text-left">
                    <th className="py-2 px-3 font-semibold">Order</th>
                    <th className="py-2 px-3 font-semibold">Design / Variation</th>
                    <th className="py-2 px-3 font-semibold text-right">Ready</th>
                    <th className="py-2 px-3 font-semibold text-right w-28">Deliver Qty</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {activeClient.lines.map((l) => (
                    <tr key={l.orderLineId} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 font-mono text-xs font-bold text-[#9A6B16]">{l.orderNumber}</td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">{l.designCode} {l.designName}</div>
                        <div className="text-xs text-slate-500">{l.finish}, {l.size}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{l.qtyReady}</td>
                      <td className="py-2 px-3 text-right">
                        <NumericInput
                          min={0}
                          max={l.qtyReady}
                          value={qtyMap[l.orderLineId] ?? 0}
                          onChange={(val) =>
                            setQtyMap((prev) => ({
                              ...prev,
                              [l.orderLineId]: val,
                            }))
                          }
                          className="w-20 px-2 py-1 text-right font-mono font-semibold border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setActiveClient(null)} className="px-4 py-2 text-sm font-medium border border-slate-300 rounded-lg hover:bg-slate-50">
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={submitDelivery}
                className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-xs active:scale-[0.98] disabled:opacity-50"
              >
                {submitting ? 'Saving...' : deliveryMode === 'detailed' ? 'Confirm & Generate Note' : 'Confirm Delivery'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
