import { useEffect, useState } from 'react';
import { apiFetch } from '../api';

interface AnalyticsPayload {
  demand: {
    topDesigns: Array<{ design_code: string; name: string; category: string; total_pieces: number; order_count: number }>;
    dailyTrend: Array<{ date: string; pieces: number; orders: number }>;
  };
  clients: Array<{ name: string; phone: string; total_orders: number; total_pieces: number; last_order_date: string | null }>;
  manufacturers: Array<{
    name: string;
    total_wos: number;
    ordered_pcs: number;
    accepted_pcs: number;
    rejected_pcs: number;
    late_wos: number;
  }>;
  stockHealth: Array<{
    sku: string;
    design_code: string;
    design_name: string;
    finish: string;
    size: string;
    on_hand: number;
    reserved: number;
    available: number;
    open_demand: number;
  }>;
}

export function AnalyticsView() {
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<AnalyticsPayload>('/api/analytics')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load analytics'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="surface-card p-8 text-center text-sm text-slate-500">Loading analytics...</div>;
  }
  if (error || !data) {
    return <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">{error || 'Analytics unavailable.'}</div>;
  }

  const maxDaily = Math.max(1, ...data.demand.dailyTrend.map((d) => d.pieces));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 animate-fade-up">
      {/* 1. Demand */}
      <div className="table-shell">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80">
          <h2 className="text-sm font-bold text-slate-900">1. Demand — Top Designs & Daily Trend</h2>
        </div>
        <div className="p-4 space-y-4">
          {data.demand.dailyTrend.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-500">Daily Order Pieces</div>
              <div className="flex items-end gap-2.5 h-28 pt-2 border-b border-slate-200 overflow-x-auto">
                {data.demand.dailyTrend.map((d) => (
                  <div key={d.date} className="flex-1 flex flex-col items-center gap-1 min-w-[42px]">
                    <span className="text-[13px] font-mono font-semibold tabular-nums text-slate-800">{d.pieces}</span>
                    <div
                      className="w-full max-w-[32px] bg-slate-900 rounded-t transition-all duration-300"
                      style={{ height: `${Math.max(4, Math.round((d.pieces / maxDaily) * 56))}px` }}
                    />
                    <span className="text-[13px] text-slate-600 whitespace-nowrap">{d.date.slice(5)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">Design</th>
                <th className="py-2.5 px-3 font-semibold">Category</th>
                <th className="py-2.5 px-3 font-semibold text-right">Orders</th>
                <th className="py-2.5 px-3 font-semibold text-right">Pieces</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {data.demand.topDesigns.map((d) => (
                <tr key={d.design_code} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-2.5 px-3 font-semibold text-slate-900">
                    <span className="font-mono font-bold text-[#9A6B16] mr-1.5">{d.design_code}</span>
                    {d.name}
                  </td>
                  <td className="py-2.5 px-3 text-slate-600">{d.category}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{d.order_count}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{d.total_pieces}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Clients */}
      <div className="table-shell">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80">
          <h2 className="text-sm font-bold text-slate-900">2. Clients — Order Volume & Last Order</h2>
        </div>
        <div className="p-4 overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">Client</th>
                <th className="py-2.5 px-3 font-semibold">Last Order</th>
                <th className="py-2.5 px-3 font-semibold text-right">Orders</th>
                <th className="py-2.5 px-3 font-semibold text-right">Pieces</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {data.clients.map((c, i) => (
                <tr key={i} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-2.5 px-3">
                    <div className="font-semibold text-slate-900">{c.name}</div>
                    <div className="text-xs font-mono text-slate-500">{c.phone}</div>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-xs text-slate-700">{c.last_order_date || '-'}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{c.total_orders}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{c.total_pieces}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. Manufacturer Performance */}
      <div className="table-shell">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80">
          <h2 className="text-sm font-bold text-slate-900">3. Manufacturer Performance — Rejects & Delays</h2>
        </div>
        <div className="p-4 overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">Manufacturer</th>
                <th className="py-2.5 px-3 font-semibold text-right">WOs</th>
                <th className="py-2.5 px-3 font-semibold text-right">Ordered</th>
                <th className="py-2.5 px-3 font-semibold text-right">Accepted</th>
                <th className="py-2.5 px-3 font-semibold text-right">Rejected</th>
                <th className="py-2.5 px-3 font-semibold text-right">Reject %</th>
                <th className="py-2.5 px-3 font-semibold text-right">Late WOs</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {data.manufacturers.map((m) => {
                const inspected = m.accepted_pcs + m.rejected_pcs;
                const rejRate = inspected > 0 ? ((m.rejected_pcs / inspected) * 100).toFixed(1) : '0.0';
                return (
                  <tr key={m.name} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-semibold text-slate-900">{m.name}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.total_wos}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.ordered_pcs}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">{m.accepted_pcs}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-red-700">{m.rejected_pcs}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{rejRate}%</td>
                    <td className={`py-2.5 px-3 text-right font-mono tabular-nums ${m.late_wos > 0 ? 'text-red-700 font-bold' : ''}`}>
                      {m.late_wos}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. Stock Health */}
      <div className="table-shell">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80">
          <h2 className="text-sm font-bold text-slate-900">4. Stock Health — Low Stock vs Idle Stock</h2>
        </div>
        <div className="p-4 overflow-x-auto max-h-80">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">SKU</th>
                <th className="py-2.5 px-3 font-semibold">Design</th>
                <th className="py-2.5 px-3 font-semibold text-right">Available</th>
                <th className="py-2.5 px-3 font-semibold text-right">Open Demand</th>
                <th className="py-2.5 px-3 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {data.stockHealth.map((s) => {
                const status =
                  s.available === 0 && s.open_demand > 0
                    ? 'Stockout Risk'
                    : s.available > 0 && s.open_demand === 0
                    ? 'Free / Slow Moving'
                    : s.available > 0
                    ? 'Healthy'
                    : 'Zero Stock';
                return (
                  <tr key={s.sku}>
                    <td className="py-2 px-3 font-mono text-xs font-semibold text-neutral-900">{s.sku}</td>
                    <td className="py-2 px-3 text-neutral-700">
                      {s.design_code} {s.design_name}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{s.available}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{s.open_demand}</td>
                    <td
                      className={`py-2 px-3 text-xs font-medium ${
                        status === 'Stockout Risk' ? 'text-red-700' : status === 'Healthy' ? 'text-emerald-700' : 'text-neutral-600'
                      }`}
                    >
                      {status}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
