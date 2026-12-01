import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, FileSpreadsheet, Pencil, Search, SlidersHorizontal, Upload, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { InventoryItem } from '../types';
import { ExcelCatalogImportModal } from './ExcelCatalogImportModal';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';
import { DistributeModal } from './ReceiveAndDistributeModal';

interface InventoryViewProps {
  isAdmin: boolean;
  canViewWeight: boolean;
  canAdjustStock: boolean;
  canManageCatalog: boolean;
  canDistribute: boolean;
}

interface AwaitingQcRow {
  id: number;
  wo_id: number;
  wo_number: string;
  variation_id: number;
  sku: string;
  design_code: string;
  design_name: string;
  receipt_date: string;
  challan_no: string;
  qty_received: number;
}

const REJECT_REASONS = ['Casting defect', 'Finish issue', 'Wrong size', 'Other'];
const DEFAULT_CATEGORIES = ['Pendant', 'Necklace', 'Ring', 'Earring', 'Bangle', 'Bracelet', 'Chain', 'Other'];

export function InventoryView({
  isAdmin,
  canViewWeight,
  canAdjustStock,
  canManageCatalog,
  canDistribute,
}: InventoryViewProps) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [awaitingQc, setAwaitingQc] = useState<AwaitingQcRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [sizeFilter, setSizeFilter] = useState('All');
  const [finishFilter, setFinishFilter] = useState('All');
  const [stockFilter, setStockFilter] = useState<'all' | 'in_stock' | 'zero'>('all');

  // Excel Upload Modal
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [showExcelModal, setShowExcelModal] = useState(false);
  const [initialExcelFile, setInitialExcelFile] = useState<File | null>(null);

  // Unified Edit Item (Inventory + Catalog) Modal
  const [editItem, setEditItem] = useState<InventoryItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editStatus, setEditStatus] = useState<'Active' | 'Inactive'>('Active');
  const [editFinish, setEditFinish] = useState('');
  const [editSize, setEditSize] = useState('');
  const [editKarat, setEditKarat] = useState('');
  const [editWeight, setEditWeight] = useState('');
  const [editPhotoUrl, setEditPhotoUrl] = useState('');
  const [editOnHand, setEditOnHand] = useState(0);
  const [editStockReason, setEditStockReason] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  // Adjust Stock Modal
  const [adjustItem, setAdjustItem] = useState<InventoryItem | null>(null);
  const [newOnHand, setNewOnHand] = useState(0);
  const [adjustReason, setAdjustReason] = useState('');

  // Complete QC Modal
  const [qcRow, setQcRow] = useState<AwaitingQcRow | null>(null);
  const [qcAcc, setQcAcc] = useState(0);
  const [qcRej, setQcRej] = useState(0);
  const [qcReason, setQcReason] = useState('');

  // Distribute Modal
  const [distVarId, setDistVarId] = useState<number | null>(null);

  const canEditCatalogAndStock = isAdmin || canManageCatalog || canAdjustStock;

  async function loadInventory() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ items: InventoryItem[]; awaitingQc: AwaitingQcRow[] }>('/api/inventory');
      setItems(res.items);
      setAwaitingQc(res.awaitingQc);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadInventory();
  }, []);

  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.category?.trim()) set.add(it.category.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const editableCategorySuggestions = useMemo(() => {
    const set = new Set<string>([...DEFAULT_CATEGORIES, ...categoryOptions]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [categoryOptions]);

  const sizeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.size?.trim()) set.add(it.size.trim().toUpperCase());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [items]);

  const finishOptions = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.finish?.trim()) set.add(it.finish.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (categoryFilter !== 'All' && it.category.trim() !== categoryFilter) return false;
      if (sizeFilter !== 'All' && it.size.trim().toUpperCase() !== sizeFilter) return false;
      if (finishFilter !== 'All' && it.finish.trim().toLowerCase() !== finishFilter.toLowerCase()) return false;
      if (stockFilter === 'in_stock' && it.onHand <= 0) return false;
      if (stockFilter === 'zero' && it.onHand > 0) return false;
      if (q) {
        const hit =
          it.sku.toLowerCase().includes(q) ||
          it.designCode.toLowerCase().includes(q) ||
          it.designName.toLowerCase().includes(q) ||
          it.category.toLowerCase().includes(q) ||
          it.size.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [items, search, categoryFilter, sizeFilter, finishFilter, stockFilter]);

  function openEditModal(it: InventoryItem) {
    setEditItem(it);
    setEditName(it.designName);
    setEditCategory(it.category);
    setEditStatus(it.designStatus === 'Inactive' ? 'Inactive' : 'Active');
    setEditFinish(it.finish);
    setEditSize(it.size);
    setEditKarat(it.karat || '');
    setEditWeight(String(it.approxWeight || 0));
    setEditPhotoUrl(it.photoUrl || '');
    setEditOnHand(it.onHand);
    setEditStockReason('');
    setEditError('');
  }

  async function handleEditPhotoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const res = await apiFetch<{ url: string }>('/api/catalog/upload', {
          method: 'POST',
          body: JSON.stringify({ dataUrl }),
        });
        setEditPhotoUrl(res.url);
      } catch (err) {
        setEditError(err instanceof Error ? err.message : 'Photo upload failed');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function submitEditItem(e: FormEvent) {
    e.preventDefault();
    if (!editItem) return;
    setEditError('');
    setSavingEdit(true);
    try {
      await apiFetch(`/api/inventory/items/${editItem.variationId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editName.trim(),
          category: editCategory.trim(),
          status: editStatus,
          finish: editFinish.trim(),
          size: editSize.trim().toUpperCase(),
          karat: editKarat.trim(),
          approxWeight: Number(editWeight) || 0,
          photoUrl: editPhotoUrl.trim(),
          onHand: editOnHand,
          stockReason: editStockReason.trim(),
        }),
      });
      const code = editItem.designCode;
      setEditItem(null);
      setBanner(`Updated ${code} in both Inventory and Catalog.`);
      await loadInventory();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update item');
    } finally {
      setSavingEdit(false);
    }
  }

  async function submitAdjustment() {
    if (!adjustItem || !adjustReason.trim()) return;
    setError('');
    try {
      await apiFetch('/api/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          variationId: adjustItem.variationId,
          newOnHand,
          reason: adjustReason.trim(),
        }),
      });
      setAdjustItem(null);
      await loadInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Adjustment failed');
    }
  }

  async function submitQc() {
    if (!qcRow) return;
    setError('');
    try {
      const res = await apiFetch<{ variationId: number; qtyAccepted: number }>(
        `/api/work-orders/receipts/${qcRow.id}/complete-qc`,
        {
          method: 'POST',
          body: JSON.stringify({
            qtyAccepted: qcAcc,
            qtyRejected: qcRej,
            rejectReason: qcReason,
          }),
        }
      );
      setQcRow(null);
      await loadInventory();
      if (res.qtyAccepted > 0) {
        setDistVarId(res.variationId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QC update failed');
    }
  }

  const hasActiveFilters =
    Boolean(search.trim()) ||
    categoryFilter !== 'All' ||
    sizeFilter !== 'All' ||
    finishFilter !== 'All' ||
    stockFilter !== 'all';

  return (
    <div className="space-y-5">
      {/* Awaiting QC Section if any */}
      {awaitingQc.length > 0 && (
        <div className="bg-amber-50/90 border border-amber-200 rounded-xl shadow-xs overflow-hidden animate-fade-up">
          <div className="px-4 py-2.5 border-b border-amber-200 flex items-center justify-between">
            <h3 className="text-sm font-bold text-amber-950">QC Pending ({awaitingQc.length} receipt batch)</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse bg-white">
              <thead>
                <tr className="bg-neutral-100 text-neutral-700 text-left">
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">WO</th>
                  <th className="py-2 px-3">SKU</th>
                  <th className="py-2 px-3">Design</th>
                  <th className="py-2 px-3">Challan</th>
                  <th className="py-2 px-3 text-right">Qty Received</th>
                  {canDistribute && <th className="py-2 px-3 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {awaitingQc.map((q) => (
                  <tr key={q.id}>
                    <td className="py-2 px-3 font-mono">{q.receipt_date}</td>
                    <td className="py-2 px-3 font-mono font-semibold">{q.wo_number}</td>
                    <td className="py-2 px-3 font-mono">{q.sku}</td>
                    <td className="py-2 px-3">
                      {q.design_code} {q.design_name}
                    </td>
                    <td className="py-2 px-3">{q.challan_no || '-'}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{q.qty_received}</td>
                    {canDistribute && (
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setQcRow(q);
                            setQcAcc(q.qty_received);
                            setQcRej(0);
                            setQcReason('');
                          }}
                          className="text-xs font-medium text-[#926314] hover:underline"
                        >
                          Complete QC
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Search, Dynamic Category/Size Filters, and Excel Import */}
      <div className="surface-card p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search SKU, Design ID, name..."
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-1.5 text-sm font-medium border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
            >
              <option value="All">Category: All ({items.length})</option>
              {categoryOptions.map((cat) => (
                <option key={cat} value={cat}>
                  Category: {cat}
                </option>
              ))}
            </select>

            <select
              value={sizeFilter}
              onChange={(e) => setSizeFilter(e.target.value)}
              className="px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
            >
              <option value="All">Size: All</option>
              {sizeOptions.map((sz) => (
                <option key={sz} value={sz}>
                  Size: {sz}
                </option>
              ))}
            </select>

            <select
              value={finishFilter}
              onChange={(e) => setFinishFilter(e.target.value)}
              className="px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
            >
              <option value="All">Finish: All</option>
              {finishOptions.map((fn) => (
                <option key={fn} value={fn}>
                  Finish: {fn}
                </option>
              ))}
            </select>

            <select
              value={stockFilter}
              onChange={(e) => setStockFilter(e.target.value as 'all' | 'in_stock' | 'zero')}
              className="px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
            >
              <option value="all">Stock: All</option>
              <option value="in_stock">In Stock (&gt; 0)</option>
              <option value="zero">Zero Stock (0)</option>
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setCategoryFilter('All');
                  setSizeFilter('All');
                  setFinishFilter('All');
                  setStockFilter('all');
                }}
                className="text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:underline whitespace-nowrap"
              >
                Reset filters
              </button>
            )}
          </div>

          {canEditCatalogAndStock && (
            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={excelInputRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    setInitialExcelFile(f);
                    setShowExcelModal(true);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => excelInputRef.current?.click()}
                className="px-3.5 py-2 text-sm font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg shadow-xs active:scale-[0.98] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Upload Excel (Photos &amp; Stock)
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            Showing <strong className="font-mono font-bold text-slate-900">{filtered.length}</strong> of {items.length} variations
          </span>
          <span>
            On Hand = Physical stock · Reserved = Allocated to clients · Available = Free for new orders
          </span>
        </div>
      </div>

      {banner && (
        <div className="px-4 py-2.5 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2 animate-fade-up">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner('')}
            className="text-xs font-semibold text-emerald-900 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl">{error}</div>}

      {/* Inventory Table */}
      <div className="table-shell animate-fade-up">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">SKU</th>
                <th className="py-2.5 px-3 font-semibold">Design</th>
                <th className="py-2.5 px-3 font-medium">Category</th>
                <th className="py-2.5 px-3 font-medium">Finish / Size</th>
                {canViewWeight && <th className="py-2.5 px-3 font-medium text-right">Wt (gm)</th>}
                <th className="py-2.5 px-3 font-medium text-right">On Hand</th>
                <th className="py-2.5 px-3 font-medium text-right">Reserved</th>
                <th className="py-2.5 px-3 font-medium text-right">Available</th>
                {isAdmin && (
                  <>
                    <th className="py-2.5 px-3 font-medium text-right">On Order</th>
                    <th className="py-2.5 px-3 font-medium text-right">Open Demand</th>
                  </>
                )}
                <th className="py-2.5 px-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {loading ? (
                <tr>
                  <td colSpan={11} className="py-8 text-center text-neutral-500">
                    Loading inventory...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-8 text-center text-neutral-500">
                    No inventory items match the selected filters.
                  </td>
                </tr>
              ) : (
                filtered.map((it) => (
                  <tr key={it.variationId} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-mono text-xs font-bold text-[#9A6B16] whitespace-nowrap">
                      {it.sku}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2.5">
                        <ProductImage src={it.photoUrl} alt={it.sku} sizeClass="w-8 h-8" zoomable />
                        <span className="font-semibold text-slate-900">
                          {it.designCode} {it.designName}
                        </span>
                      </div>
                    </td>
                    <td className="py-2 px-3 text-neutral-700 whitespace-nowrap">{it.category}</td>
                    <td className="py-2 px-3 text-neutral-700 whitespace-nowrap">
                      {it.karat ? `${it.karat} · ` : ''}
                      {it.finish}, {it.size}
                    </td>
                    {canViewWeight && (
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">
                        {(it.approxWeight || 0).toFixed(2)}
                      </td>
                    )}
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">{it.onHand}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-700">{it.reserved}</td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                        it.available > 0 ? 'text-emerald-700' : 'text-neutral-500'
                      }`}
                    >
                      {it.available}
                    </td>
                    {isAdmin && (
                      <>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">{it.onOrder || 0}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">
                          {it.pendingDemand || 0}
                        </td>
                      </>
                    )}
                    <td className="py-2 px-3 text-right whitespace-nowrap space-x-2.5">
                      {canDistribute && (it.available > 0 || it.reserved > 0) && (
                        <button
                          type="button"
                          onClick={() => setDistVarId(it.variationId)}
                          className="text-xs font-medium text-[#926314] hover:underline"
                        >
                          Distribution
                        </button>
                      )}
                      {canEditCatalogAndStock && (
                        <button
                          type="button"
                          onClick={() => openEditModal(it)}
                          className="text-xs font-medium text-neutral-800 hover:underline inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                      )}
                      {canAdjustStock && (
                        <button
                          type="button"
                          onClick={() => {
                            setAdjustItem(it);
                            setNewOnHand(it.onHand);
                            setAdjustReason('');
                          }}
                          className="text-xs font-medium text-neutral-600 hover:underline inline-flex items-center gap-1"
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                          Stock
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Unified Edit Modal (Updates Both Inventory & Catalog) */}
      {editItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Edit Item — {editItem.designCode}
                </h3>
                <p className="text-xs text-slate-500">
                  Changes to name, category, photo, or size update both Inventory and Catalog together.
                </p>
              </div>
              <button type="button" onClick={() => setEditItem(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>

            {editError && (
              <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{editError}</div>
            )}

            <form onSubmit={submitEditItem} className="space-y-4">
              {/* Photo Editor */}
              <div className="flex items-center gap-4">
                <ProductImage src={editPhotoUrl} alt={editItem.sku} sizeClass="w-20 h-20" zoomable />
                <div className="space-y-2">
                  <div className="text-xs font-medium text-neutral-700">Design &amp; SKU Photo</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="cursor-pointer px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50 inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      Upload Photo
                      <input type="file" accept="image/*" onChange={handleEditPhotoUpload} className="hidden" />
                    </label>
                    <label className="cursor-pointer px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50 inline-flex items-center gap-1.5">
                      <Camera className="w-3.5 h-3.5" />
                      Camera
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={handleEditPhotoUpload}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Design Name</label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    Category (pick or type custom)
                  </label>
                  <input
                    type="text"
                    required
                    list="inv-edit-categories"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    placeholder="e.g. Pendant, Choker, Earring"
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                  <datalist id="inv-edit-categories">
                    {editableCategorySuggestions.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Finish</label>
                  <input
                    type="text"
                    required
                    value={editFinish}
                    onChange={(e) => setEditFinish(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Size</label>
                  <input
                    type="text"
                    required
                    value={editSize}
                    onChange={(e) => setEditSize(e.target.value.toUpperCase())}
                    className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Karat</label>
                  <input
                    type="text"
                    value={editKarat}
                    onChange={(e) => setEditKarat(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Status</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as 'Active' | 'Inactive')}
                    className="w-full px-2.5 py-1.5 text-sm border border-neutral-300 rounded bg-white"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {canViewWeight && (
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Approx Weight (gm)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editWeight}
                      onChange={(e) => setEditWeight(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    On Hand Stock (Min {editItem.reserved} reserved)
                  </label>
                  <NumericInput
                    min={editItem.reserved}
                    allowZeroDisplay
                    value={editOnHand}
                    onChange={(val) => setEditOnHand(val)}
                    className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                  />
                </div>
                {editOnHand !== editItem.onHand && (
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Stock Change Note</label>
                    <input
                      type="text"
                      value={editStockReason}
                      onChange={(e) => setEditStockReason(e.target.value)}
                      placeholder="Optional note"
                      className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-neutral-200">
                <button
                  type="button"
                  onClick={() => setEditItem(null)}
                  className="px-4 py-2 text-sm border border-neutral-300 rounded hover:bg-neutral-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Adjust Stock Modal */}
      {adjustItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">Adjust Stock — {adjustItem.sku}</h3>
              <button type="button" onClick={() => setAdjustItem(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-neutral-600">
              Current On Hand: <strong className="font-mono">{adjustItem.onHand}</strong> · Reserved for clients:{' '}
              <strong className="font-mono">{adjustItem.reserved}</strong> (New On Hand cannot be lower than Reserved).
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">New On Hand Count</label>
              <NumericInput
                min={adjustItem.reserved}
                allowZeroDisplay
                value={newOnHand}
                onChange={(val) => setNewOnHand(val)}
                className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">Reason (required)</label>
              <input
                type="text"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="e.g. Physical shelf count correction"
                className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdjustItem(null)}
                className="px-4 py-2 text-sm border border-neutral-300 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!adjustReason.trim()}
                onClick={submitAdjustment}
                className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 rounded disabled:opacity-40"
              >
                Save Adjustment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Complete Awaiting QC Modal */}
      {qcRow && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">Complete QC — {qcRow.sku}</h3>
              <button type="button" onClick={() => setQcRow(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-neutral-600">
              WO: <span className="font-mono font-semibold">{qcRow.wo_number}</span> · Received:{' '}
              <span className="font-mono font-semibold">{qcRow.qty_received} pcs</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Accepted</label>
                <NumericInput
                  min={0}
                  max={qcRow.qty_received}
                  value={qcAcc}
                  onChange={(a) => {
                    setQcAcc(a);
                    setQcRej(qcRow.qty_received - a);
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Rejected</label>
                <NumericInput
                  min={0}
                  max={qcRow.qty_received}
                  value={qcRej}
                  onChange={(r) => {
                    setQcRej(r);
                    setQcAcc(qcRow.qty_received - r);
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                />
              </div>
            </div>
            {qcRej > 0 && (
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Rejection Reason</label>
                <select
                  value={qcReason}
                  onChange={(e) => setQcReason(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white"
                >
                  <option value="">Select reason</option>
                  {REJECT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setQcRow(null)}
                className="px-4 py-2 text-sm border border-neutral-300 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={qcRej > 0 && !qcReason}
                onClick={submitQc}
                className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 rounded disabled:opacity-40"
              >
                Save QC Result
              </button>
            </div>
          </div>
        </div>
      )}

      {distVarId !== null && (
        <DistributeModal
          variationId={distVarId}
          onClose={() => {
            setDistVarId(null);
            loadInventory();
          }}
          onSaved={() => {
            setDistVarId(null);
            loadInventory();
          }}
        />
      )}

      {showExcelModal && (
        <ExcelCatalogImportModal
          initialFile={initialExcelFile}
          existingCategories={editableCategorySuggestions}
          existingSizes={sizeOptions}
          sourceLabel="Inventory"
          onClose={() => {
            setShowExcelModal(false);
            setInitialExcelFile(null);
          }}
          onImported={({ createdCount, updatedCount, photosUpdatedCount, fileName }) => {
            setShowExcelModal(false);
            setInitialExcelFile(null);
            setBanner(
              `Imported ${fileName}: ${updatedCount} updated, ${createdCount} new designs added, ${photosUpdatedCount} photos saved across Inventory & Catalog.`
            );
            loadInventory();
          }}
        />
      )}
    </div>
  );
}
