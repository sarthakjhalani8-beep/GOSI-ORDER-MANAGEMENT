import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Calendar, Filter, RefreshCw } from 'lucide-react';
import { apiFetch } from '../api';
import type { DashboardData } from '../types';
import { DateRangePickerPopover, formatRangeLabel, type QuickDatePreset } from './DatePickers';

interface DashboardViewProps {
  onNavigate: (tab: string, filter?: string) => void;
}

export function DashboardView({ onNavigate }: DashboardViewProps) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [datePreset, setDatePreset] = useState<QuickDatePreset>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const dateBtnRef = useRef<HTMLButtonElement | null>(null);

  async function load(preset = datePreset, from = dateFrom, to = dateTo, cat = selectedCategory) {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (from && to) {
        qs.set('from', from);
        qs.set('to', to);
      }
      if (cat !== 'all') {
        qs.set('category', cat);
      }
      const res = await apiFetch<DashboardData & { categories?: string[] }>(`/api/dashboard?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [selectedCategory]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-56 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm font-medium text-red-700">
        {error || 'Dashboard unavailable.'}
      </div>
    );
  }

  const kpiCards = [
    {
      label: 'Today Orders',
      value: String(data.cards.todayOrders ?? 0),
      subtext:
        typeof data.cards.unassignedWeight === 'number'
          ? `Unassigned wt: ${data.cards.unassignedWeight.toFixed(2)} gm`
          : 'Orders recorded today',
      accentClass: 'text-slate-900',
    },
    {
      label: 'Total Pending',
      value: `${data.cards.totalPending ?? 0} pcs`,
      subtext: 'Unassigned + vendor pending balance',
      accentClass: (data.cards.totalPending ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900',
    },
    {
      label: 'Total In WIP',
      value: `${data.cards.totalWip ?? 0} pcs`,
      subtext: 'Currently active on factory workbench',
      accentClass: 'text-[#9A6B16]',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Date Range & Category Filter Bar */}
      <div className="surface-card p-3.5 flex flex-wrap items-center justify-between gap-3 animate-fade-up">
        <div className="flex flex-wrap items-center gap-2.5">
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
            preferredAlign="left"
            onApply={(from, to, nextPreset) => {
              setDatePreset(nextPreset);
              setDateFrom(from);
              setDateTo(to);
              load(nextPreset, from, to, selectedCategory);
            }}
          />

          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={selectedCategory}
              onChange={(e) => {
                const cat = e.target.value;
                setSelectedCategory(cat);
              }}
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
            >
              <option value="all">All Categories</option>
              {data.categories &&
                data.categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={() => load()}
          className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Stats
        </button>
      </div>

      {/* Top 3 KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {kpiCards.map((card, idx) => (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: idx * 0.04, ease: [0.16, 1, 0.3, 1] }}
            className="surface-card px-5 py-4 hover:-translate-y-0.5 hover:border-slate-300 transition-all duration-150"
          >
            <div className="text-xs font-bold text-slate-500">{card.label}</div>
            <div className={`mt-1.5 text-3xl font-extrabold font-mono tabular-nums tracking-tight ${card.accentClass}`}>
              {card.value}
            </div>
            <div className="mt-1 text-xs font-medium text-slate-500 font-mono tabular-nums">{card.subtext}</div>
          </motion.div>
        ))}
      </div>

      {/* Table 1: Where is the material */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
        className="table-shell"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">Where is the material</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-5 font-semibold">Stage</th>
                <th className="py-2.5 px-5 font-semibold text-right w-32">Pieces</th>
                <th className="py-2.5 px-5 font-semibold text-right w-28">List</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {data.materialBreakdown.map((row) => (
                <tr key={row.stage} className="hover:bg-slate-50/90 transition-colors">
                  <td className="py-3 px-5 font-medium text-slate-800">{row.stage}</td>
                  <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-900 font-bold">
                    {row.pieces}
                  </td>
                  <td className="py-3 px-5 text-right">
                    <button
                      type="button"
                      onClick={() => onNavigate(row.targetTab, row.targetFilter)}
                      className="group inline-flex items-center gap-1 text-xs font-bold text-[#9A6B16] hover:text-[#7a5210] whitespace-nowrap"
                    >
                      View
                      <ArrowRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
                    </button>
                  </td>
                </tr>
              ))}
              <tr className="bg-amber-50/60 font-bold">
                <td className="py-3 px-5 text-slate-900">Total open</td>
                <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-900 text-base">
                  {data.totalOpen}
                </td>
                <td className="py-3 px-5" />
              </tr>
            </tbody>
          </table>
        </div>
      </motion.div>

      {/* Table 2: Needs attention */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, delay: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="table-shell"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70">
          <h2 className="text-sm font-bold text-slate-900">Needs attention</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-5 font-semibold w-48">Needs attention</th>
                <th className="py-2.5 px-5 font-semibold">Detail</th>
                <th className="py-2.5 px-5 font-semibold text-right w-24">Days</th>
                <th className="py-2.5 px-5 font-semibold text-right w-24">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {data.needsAttention.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-7 px-5 text-center font-medium text-slate-500">
                    All work orders, unassigned orders, and QC items are on track.
                  </td>
                </tr>
              ) : (
                data.needsAttention.map((item, idx) => (
                  <tr key={`${item.type}-${idx}`} className="hover:bg-slate-50/90 transition-colors">
                    <td className="py-3 px-5 font-bold text-red-700">{item.label}</td>
                    <td className="py-3 px-5 font-medium text-slate-800">{item.detail}</td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums font-bold text-slate-700">
                      {item.days > 0 ? item.days : '-'}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => onNavigate(item.targetTab, item.targetFilter)}
                        className="group inline-flex items-center gap-1 text-xs font-bold text-[#9A6B16] hover:text-[#7a5210] whitespace-nowrap"
                      >
                        View
                        <ArrowRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </motion.div>
    </div>
  );
}
