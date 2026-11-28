import { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import type { DashboardData } from '../types';

interface DashboardViewProps {
  onNavigate: (tab: string, filter?: string) => void;
}

export function DashboardView({ onNavigate }: DashboardViewProps) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<DashboardData>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-20 bg-white border border-neutral-200 rounded animate-pulse" />
          ))}
        </div>
        <div className="h-48 bg-white border border-neutral-200 rounded animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-red-200 rounded p-6 text-sm text-red-700">
        {error || 'Dashboard unavailable.'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top 3 KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-neutral-200 rounded px-5 py-4">
          <div className="text-xs font-medium text-neutral-500">Today Orders</div>
          <div className="mt-1 text-2xl font-semibold text-neutral-900 font-mono tabular-nums">
            {data.cards.todayOrders}
          </div>
          {typeof data.cards.unassignedWeight === 'number' && (
            <div className="mt-1 text-xs text-neutral-500 font-mono tabular-nums">
              Unassigned wt: {data.cards.unassignedWeight.toFixed(2)} gm
            </div>
          )}
        </div>

        <div className="bg-white border border-neutral-200 rounded px-5 py-4">
          <div className="text-xs font-medium text-neutral-500">Late Orders</div>
          <div
            className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${
              data.cards.lateOrders > 0 ? 'text-red-700' : 'text-neutral-900'
            }`}
          >
            {data.cards.lateOrders}
          </div>
          <div className="mt-1 text-xs text-neutral-500">Past client delivery date</div>
        </div>

        <div className="bg-white border border-neutral-200 rounded px-5 py-4">
          <div className="text-xs font-medium text-neutral-500">Stock Available</div>
          <div className="mt-1 text-2xl font-semibold text-neutral-900 font-mono tabular-nums">
            {data.cards.stockAvailable} pcs
          </div>
          <div className="mt-1 text-xs text-neutral-500">Free stock ready for new orders</div>
        </div>
      </div>

      {/* Excel-like Table 1: Where is the material */}
      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-900">Where is the material</h2>
          <button
            type="button"
            onClick={load}
            className="text-xs font-medium text-neutral-600 hover:text-neutral-900 underline"
          >
            Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                <th className="py-2.5 px-4 font-medium">Stage</th>
                <th className="py-2.5 px-4 font-medium text-right w-32">Pieces</th>
                <th className="py-2.5 px-4 font-medium text-right w-28">List</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {data.materialBreakdown.map((row) => (
                <tr key={row.stage} className="hover:bg-neutral-50">
                  <td className="py-2.5 px-4 text-neutral-800">{row.stage}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-neutral-900 font-medium">
                    {row.pieces}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => onNavigate(row.targetTab, row.targetFilter)}
                      className="text-xs font-medium text-[#926314] hover:underline whitespace-nowrap"
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
              <tr className="bg-amber-50/60 font-semibold">
                <td className="py-2.5 px-4 text-neutral-900">Total open</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums text-neutral-900">
                  {data.totalOpen}
                </td>
                <td className="py-2.5 px-4" />
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Excel-like Table 2: Needs attention */}
      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50">
          <h2 className="text-sm font-semibold text-neutral-900">Needs attention</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                <th className="py-2.5 px-4 font-medium w-48">Needs attention</th>
                <th className="py-2.5 px-4 font-medium">Detail</th>
                <th className="py-2.5 px-4 font-medium text-right w-24">Days</th>
                <th className="py-2.5 px-4 font-medium text-right w-24">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {data.needsAttention.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 px-4 text-center text-neutral-500">
                    All work orders, unassigned orders, and QC items are on track.
                  </td>
                </tr>
              ) : (
                data.needsAttention.map((item, idx) => (
                  <tr key={`${item.type}-${idx}`} className="hover:bg-neutral-50">
                    <td className="py-2.5 px-4 font-medium text-red-700">{item.label}</td>
                    <td className="py-2.5 px-4 text-neutral-800">{item.detail}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-neutral-700">
                      {item.days > 0 ? item.days : '-'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onNavigate(item.targetTab, item.targetFilter)}
                        className="text-xs font-medium text-[#926314] hover:underline whitespace-nowrap"
                      >
                        View
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
