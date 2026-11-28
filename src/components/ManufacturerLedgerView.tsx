import { useEffect, useMemo, useState } from 'react';
import { FileDown, Factory, Search } from 'lucide-react';
import { apiFetch } from '../api';
import { generateManufacturerLedgerPdf } from '../utils/pdfGenerator';
import { ProductImage } from './ProductImage';

interface LedgerRow {
  wo_id: number;
  wo_number: string;
  sent_date: string;
  wo_status: string;
  manufacturer_id: number;
  manufacturer_name: string;
  wo_line_id: number;
  qty_to_vendor: number;
  qty_received: number;
  qty_accepted: number;
  qty_wip: number;
  variation_id: number;
  design_code: string;
  design_name: string;
  category: string;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  approx_weight: number;
  photo_url: string;
}

export function ManufacturerLedgerView() {
  const [manufacturers, setManufacturers] = useState<Array<{ id: number; name: string }>>([]);
  const [selectedMfgId, setSelectedMfgId] = useState<number>(0);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [category, setCategory] = useState('');
  const [size, setSize] = useState('');
  const [finish, setFinish] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadLedger() {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (selectedMfgId > 0) params.set('manufacturerId', String(selectedMfgId));
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      if (category) params.set('category', category);
      if (size) params.set('size', size);
      if (finish) params.set('finish', finish);
      if (search.trim()) params.set('search', search.trim());

      const res = await apiFetch<{ manufacturers: Array<{ id: number; name: string }>; rows: LedgerRow[] }>(
        `/api/manufacturers/ledger?${params.toString()}`
      );
      setManufacturers(res.manufacturers);
      setRows(res.rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load manufacturer ledger');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLedger();
  }, [selectedMfgId, dateFrom, dateTo, category, size, finish]);

  const categories = useMemo(() => Array.from(new Set(rows.map((r) => r.category).filter(Boolean))), [rows]);
  const sizes = useMemo(() => Array.from(new Set(rows.map((r) => r.size).filter(Boolean))), [rows]);
  const finishes = useMemo(() => Array.from(new Set(rows.map((r) => r.finish).filter(Boolean))), [rows]);

  const totals = useMemo(() => {
    return rows.reduce(
      (acc, r) => {
        acc.ordered += r.qty_to_vendor || 0;
        acc.wip += r.qty_wip || 0;
        acc.received += r.qty_accepted || 0;
        return acc;
      },
      { ordered: 0, wip: 0, received: 0 }
    );
  }, [rows]);

  const activeMfgName = manufacturers.find((m) => m.id === selectedMfgId)?.name || 'All Manufacturers';

  return (
    <div className="space-y-4">
      {/* Filter Header */}
      <div className="bg-white border border-neutral-200 rounded p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Factory className="w-5 h-5 text-neutral-700" />
            <h2 className="text-base font-semibold text-neutral-900">Manufacturer Order Ledger</h2>
          </div>
          <button
            type="button"
            onClick={() => generateManufacturerLedgerPdf(activeMfgName, `${dateFrom || 'All'} to ${dateTo || 'Today'}`, rows)}
            className="px-3 py-1.5 text-xs font-medium text-white bg-[#1F2937] rounded hover:bg-neutral-800 flex items-center gap-1.5"
          >
            <FileDown className="w-4 h-4" />
            Download Manufacturer PDF
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3 pt-2 border-t border-neutral-200">
          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">Manufacturer</label>
            <select
              value={selectedMfgId}
              onChange={(e) => setSelectedMfgId(Number(e.target.value))}
              className="w-full text-xs border border-neutral-300 rounded p-1.5 bg-white"
            >
              <option value={0}>All Manufacturers (3)</option>
              {manufacturers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">From Date (Given)</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full text-xs border border-neutral-300 rounded p-1.5"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">To Date (Given)</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full text-xs border border-neutral-300 rounded p-1.5"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full text-xs border border-neutral-300 rounded p-1.5 bg-white"
            >
              <option value="">All Categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">Size</label>
            <select
              value={size}
              onChange={(e) => setSize(e.target.value)}
              className="w-full text-xs border border-neutral-300 rounded p-1.5 bg-white"
            >
              <option value="">All Sizes</option>
              {sizes.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">Finish</label>
            <select
              value={finish}
              onChange={(e) => setFinish(e.target.value)}
              className="w-full text-xs border border-neutral-300 rounded p-1.5 bg-white"
            >
              <option value="">All Finishes</option>
              {finishes.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-neutral-500 mb-1">Search Design/WO</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadLedger()}
                placeholder="WO#, design..."
                className="w-full pl-7 pr-2 py-1.5 text-xs border border-neutral-300 rounded"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-white border border-neutral-200 rounded p-3">
          <div className="text-xs text-neutral-500">Total Work Orders</div>
          <div className="text-xl font-bold font-mono text-neutral-900 mt-0.5">
            {new Set(rows.map((r) => r.wo_number)).size}
          </div>
        </div>
        <div className="bg-white border border-neutral-200 rounded p-3">
          <div className="text-xs text-neutral-500">Total Ordered Pieces</div>
          <div className="text-xl font-bold font-mono text-neutral-900 mt-0.5">{totals.ordered}</div>
        </div>
        <div className="bg-white border border-neutral-200 rounded p-3">
          <div className="text-xs text-neutral-500">Currently in WIP</div>
          <div className="text-xl font-bold font-mono text-amber-700 mt-0.5">{totals.wip}</div>
        </div>
        <div className="bg-white border border-neutral-200 rounded p-3">
          <div className="text-xs text-neutral-500">Total Received / Accepted</div>
          <div className="text-xl font-bold font-mono text-emerald-700 mt-0.5">{totals.received}</div>
        </div>
      </div>

      {error && <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>}

      {/* Ledger Table */}
      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                <th className="py-2.5 px-3 font-medium">WO No</th>
                <th className="py-2.5 px-3 font-medium">Manufacturer</th>
                <th className="py-2.5 px-3 font-medium">Date Given</th>
                <th className="py-2.5 px-3 font-medium">Photo</th>
                <th className="py-2.5 px-3 font-medium">Design / SKU</th>
                <th className="py-2.5 px-3 font-medium">Specs (Size / Finish / KT)</th>
                <th className="py-2.5 px-3 font-medium text-right">Ordered</th>
                <th className="py-2.5 px-3 font-medium text-right">In WIP</th>
                <th className="py-2.5 px-3 font-medium text-right">Received</th>
                <th className="py-2.5 px-3 font-medium">WO Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {loading ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-neutral-500">
                    Loading ledger...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-neutral-500">
                    No work order ledger entries found for selected filters.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.wo_line_id} className="hover:bg-neutral-50">
                    <td className="py-2.5 px-3 font-mono font-semibold text-neutral-900 whitespace-nowrap">{r.wo_number}</td>
                    <td className="py-2.5 px-3 font-medium text-neutral-800">{r.manufacturer_name}</td>
                    <td className="py-2.5 px-3 font-mono text-xs text-neutral-600 whitespace-nowrap">{r.sent_date || '-'}</td>
                    <td className="py-2.5 px-3 w-12">
                      <ProductImage src={r.photo_url} alt={r.design_code} sizeClass="w-9 h-9" />
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-neutral-900">
                        <span className="font-mono text-[#926314] mr-1.5">{r.design_code}</span>
                        {r.design_name}
                      </div>
                      <div className="text-xs font-mono text-neutral-500">{r.sku}</div>
                    </td>
                    <td className="py-2.5 px-3 text-xs text-neutral-700">
                      <div>{r.category} · {r.size}</div>
                      <div className="text-neutral-500">{r.finish} {r.karat ? `· ${r.karat}` : ''}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                      {r.qty_to_vendor}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                      {r.qty_wip}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {r.qty_accepted}
                    </td>
                    <td className="py-2.5 px-3 text-xs">
                      <span className="font-medium text-neutral-800">{r.wo_status}</span>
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
