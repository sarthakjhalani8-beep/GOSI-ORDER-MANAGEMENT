import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, FileSpreadsheet, Pencil, Plus, Search, Upload, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { DesignItem, VariationItem } from '../types';
import { ExcelCatalogImportModal } from './ExcelCatalogImportModal';
import { ProductImage } from './ProductImage';

interface CatalogViewProps {
  isAdmin: boolean;
  canManageCatalog: boolean;
  canViewWeight: boolean;
  canCreateOrder: boolean;
  onAddToOrder: (design: DesignItem, variation?: VariationItem) => void;
}

const DEFAULT_CATEGORIES = ['Pendant', 'Necklace', 'Ring', 'Earring', 'Bangle', 'Bracelet', 'Chain', 'Other'];

export function CatalogView({
  isAdmin,
  canManageCatalog,
  canViewWeight,
  canCreateOrder,
  onAddToOrder,
}: CatalogViewProps) {
  const [designs, setDesigns] = useState<DesignItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [sizeFilter, setSizeFilter] = useState('All');
  const [finishFilter, setFinishFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState<'Active' | 'Inactive' | 'All'>('Active');
  const [banner, setBanner] = useState('');

  // Excel import modal
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [showExcelModal, setShowExcelModal] = useState(false);
  const [initialExcelFile, setInitialExcelFile] = useState<File | null>(null);

  // Edit Variation modal inside Design Detail
  const [editingVar, setEditingVar] = useState<VariationItem | null>(null);
  const [varFinish, setVarFinish] = useState('');
  const [varSize, setVarSize] = useState('');
  const [varKarat, setVarKarat] = useState('');
  const [varWeight, setVarWeight] = useState('');
  const [varPhotoUrl, setVarPhotoUrl] = useState('');
  const [savingVar, setSavingVar] = useState(false);

  const [selectedDesign, setSelectedDesign] = useState<DesignItem | null>(null);
  const [showDesignModal, setShowDesignModal] = useState(false);
  const [editingDesign, setEditingDesign] = useState<DesignItem | null>(null);

  // Add/Edit Design form state
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('Pendant');
  const [formDesc, setFormDesc] = useState('');
  const [formPhotos, setFormPhotos] = useState<string[]>([]);
  const [formStatus, setFormStatus] = useState<'Active' | 'Inactive'>('Active');
  const [formVars, setFormVars] = useState<Array<{ finish: string; size: string; karat: string; approxWeight: string; photoUrl: string }>>([
    { finish: 'Yellow', size: 'STD', karat: '', approxWeight: '', photoUrl: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  // Add Variation inside detail modal
  const [newVarFinish, setNewVarFinish] = useState('Yellow');
  const [newVarSize, setNewVarSize] = useState('STD');
  const [newVarKarat, setNewVarKarat] = useState('');
  const [newVarWeight, setNewVarWeight] = useState('');
  const [addingVar, setAddingVar] = useState(false);

  async function loadCatalog() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ designs: DesignItem[] }>('/api/catalog');
      setDesigns(res.designs);
      if (selectedDesign) {
        const updated = res.designs.find((d) => d.id === selectedDesign.id);
        setSelectedDesign(updated || null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load catalog');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadCatalog();
  }, []);

  const dynamicCategories = useMemo(() => {
    const set = new Set<string>();
    for (const d of designs) {
      if (d.category?.trim()) set.add(d.category.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [designs]);

  const editableCategorySuggestions = useMemo(() => {
    const set = new Set<string>([...DEFAULT_CATEGORIES, ...dynamicCategories]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [dynamicCategories]);

  const dynamicSizes = useMemo(() => {
    const set = new Set<string>();
    for (const d of designs) {
      for (const v of d.variations) {
        if (v.size?.trim()) set.add(v.size.trim().toUpperCase());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [designs]);

  const dynamicFinishes = useMemo(() => {
    const set = new Set<string>();
    for (const d of designs) {
      for (const v of d.variations) {
        if (v.finish?.trim()) set.add(v.finish.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [designs]);

  const filteredDesigns = useMemo(() => {
    const q = search.trim().toLowerCase();
    return designs.filter((d) => {
      if (isAdmin && statusFilter !== 'All' && d.status !== statusFilter) return false;
      if (category !== 'All' && d.category.trim() !== category) return false;
      if (sizeFilter !== 'All' && !d.variations.some((v) => v.size.trim().toUpperCase() === sizeFilter)) {
        return false;
      }
      if (finishFilter !== 'All' && !d.variations.some((v) => v.finish.toLowerCase() === finishFilter.toLowerCase())) {
        return false;
      }
      if (q) {
        const matchDesign =
          d.designCode.toLowerCase().includes(q) ||
          d.name.toLowerCase().includes(q) ||
          d.category.toLowerCase().includes(q);
        const matchSku = d.variations.some(
          (v) => v.sku.toLowerCase().includes(q) || v.size.toLowerCase().includes(q)
        );
        if (!matchDesign && !matchSku) return false;
      }
      return true;
    });
  }, [designs, isAdmin, statusFilter, category, sizeFilter, finishFilter, search]);

  function openNewDesign() {
    setEditingDesign(null);
    setFormCode('');
    setFormName('');
    setFormCategory('Pendant');
    setFormDesc('');
    setFormPhotos([]);
    setFormStatus('Active');
    setFormVars([{ finish: 'Yellow', size: 'STD', karat: '', approxWeight: '', photoUrl: '' }]);
    setFormError('');
    setShowDesignModal(true);
  }

  function openEditDesign(d: DesignItem) {
    setEditingDesign(d);
    setFormCode(d.designCode);
    setFormName(d.name);
    setFormCategory(d.category);
    setFormDesc(d.description);
    setFormPhotos(d.photos || []);
    setFormStatus(d.status);
    setFormError('');
    setShowDesignModal(true);
  }

  async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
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
        setFormPhotos((prev) => [...prev, res.url]);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : 'Photo upload failed');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function handleSaveDesign(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      if (editingDesign) {
        await apiFetch(`/api/catalog/designs/${editingDesign.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            designCode: formCode,
            name: formName,
            category: formCategory,
            description: formDesc,
            status: formStatus,
            photos: formPhotos,
          }),
        });
      } else {
        await apiFetch('/api/catalog/designs', {
          method: 'POST',
          body: JSON.stringify({
            designCode: formCode,
            name: formName,
            category: formCategory,
            description: formDesc,
            photos: formPhotos,
            variations: formVars.map((v) => ({
              finish: v.finish,
              size: v.size,
              karat: v.karat,
              approxWeight: Number(v.approxWeight) || 0,
              photoUrl: v.photoUrl,
            })),
          }),
        });
      }
      setShowDesignModal(false);
      await loadCatalog();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save design');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddVariation(e: FormEvent) {
    e.preventDefault();
    if (!selectedDesign) return;
    setAddingVar(true);
    try {
      await apiFetch(`/api/catalog/designs/${selectedDesign.id}/variations`, {
        method: 'POST',
        body: JSON.stringify({
          finish: newVarFinish,
          size: newVarSize,
          karat: newVarKarat,
          approxWeight: Number(newVarWeight) || 0,
        }),
      });
      setNewVarKarat('');
      setNewVarWeight('');
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add variation');
    } finally {
      setAddingVar(false);
    }
  }

  async function handleToggleStatus(d: DesignItem) {
    const next = d.status === 'Active' ? 'Inactive' : 'Active';
    await apiFetch(`/api/catalog/designs/${d.id}`, {
      method: 'PUT',
      body: JSON.stringify({ status: next }),
    });
    await loadCatalog();
  }

  function openEditVariation(v: VariationItem) {
    setEditingVar(v);
    setVarFinish(v.finish);
    setVarSize(v.size);
    setVarKarat(v.karat || '');
    setVarWeight(String(v.approxWeight || 0));
    setVarPhotoUrl(v.ownPhotoUrl || v.photoUrl || '');
  }

  async function handleVarPhotoUpload(e: ChangeEvent<HTMLInputElement>) {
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
        setVarPhotoUrl(res.url);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Variation photo upload failed');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function handleSaveVariation(e: FormEvent) {
    e.preventDefault();
    if (!editingVar) return;
    setSavingVar(true);
    setError('');
    try {
      await apiFetch(`/api/catalog/variations/${editingVar.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          finish: varFinish.trim(),
          size: varSize.trim().toUpperCase(),
          karat: varKarat.trim(),
          approxWeight: Number(varWeight) || 0,
          photoUrl: varPhotoUrl.trim(),
        }),
      });
      setEditingVar(null);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update variation');
    } finally {
      setSavingVar(false);
    }
  }

  const hasKaratInSelected = selectedDesign?.variations.some((v) => v.karat.trim() !== '') || false;

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="surface-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Design ID, name, or SKU..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900 bg-white"
            />
          </div>

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="px-3 py-2 text-sm font-medium border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
          >
            <option value="All">Category: All</option>
            {dynamicCategories.map((c) => (
              <option key={c} value={c}>
                Category: {c}
              </option>
            ))}
          </select>

          <select
            value={sizeFilter}
            onChange={(e) => setSizeFilter(e.target.value)}
            className="px-3 py-2 text-sm font-medium border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
          >
            <option value="All">Size: All</option>
            {dynamicSizes.map((sz) => (
              <option key={sz} value={sz}>
                Size: {sz}
              </option>
            ))}
          </select>

          <select
            value={finishFilter}
            onChange={(e) => setFinishFilter(e.target.value)}
            className="px-3 py-2 text-sm font-medium border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
          >
            <option value="All">Finish: All</option>
            {dynamicFinishes.map((f) => (
              <option key={f} value={f}>
                Finish: {f}
              </option>
            ))}
          </select>

          {isAdmin && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['Active', 'Inactive', 'All'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 text-xs rounded-md whitespace-nowrap shrink-0 active:scale-[0.98] ${
                    statusFilter === st ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs' : 'text-slate-600 font-medium'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          )}
        </div>

        {canManageCatalog && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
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
              className="px-3.5 py-2 text-sm font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98]"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Upload Excel
            </button>
            <button
              type="button"
              onClick={openNewDesign}
              className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0 active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" />
              Add Design
            </button>
          </div>
        )}
      </div>

      {banner && (
        <div className="px-4 py-2.5 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded flex items-center justify-between gap-2">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner('')}
            className="text-xs font-medium text-emerald-900 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      ) : filteredDesigns.length === 0 ? (
        <div className="surface-card p-10 text-center text-sm text-slate-500">
          No catalog designs match your current filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 animate-fade-up">
          {filteredDesigns.map((d) => (
            <div
              key={d.id}
              onClick={() => setSelectedDesign(d)}
              className="group surface-card overflow-hidden hover:border-slate-400 hover:shadow-md hover:-translate-y-0.5 transition-all duration-150 cursor-pointer flex flex-col"
            >
              <div className="aspect-square bg-slate-100 border-b border-slate-200 overflow-hidden relative">
                <ProductImage
                  src={d.primaryPhoto}
                  alt={`${d.designCode} ${d.name}`}
                  sizeClass="w-full h-full border-0 rounded-none"
                  zoomable
                />
              </div>

              <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#9A6B16]">{d.designCode}</span>
                    <span className="text-xs font-medium text-slate-500">{d.category}</span>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900 mt-0.5 truncate">{d.name}</h3>

                  {/* Clean unboxed metadata (Zero-Pill Discipline) */}
                  <div className="mt-1.5 text-xs text-slate-600 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                    <span>{d.variations.length} variations</span>
                    {d.inStockTotal > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-emerald-700 font-semibold">In stock: {d.inStockTotal}</span>
                      </>
                    )}
                    {d.status === 'Inactive' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-700 font-semibold">Inactive</span>
                      </>
                    )}
                  </div>

                  {/* Admin-only On Order & Pending Demand */}
                  {isAdmin && (
                    <div className="mt-1 text-xs text-slate-500 flex items-center gap-1.5 tabular-nums">
                      <span>On order: <strong className="text-slate-700">{d.onOrderTotal || 0}</strong></span>
                      <span aria-hidden="true">·</span>
                      <span>Pending: <strong className="text-slate-700">{d.pendingDemandTotal || 0}</strong></span>
                    </div>
                  )}
                </div>

                {canCreateOrder && d.status === 'Active' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddToOrder(d);
                    }}
                    className="mt-2 w-full py-1.5 px-3 text-xs font-semibold text-slate-900 bg-slate-100 hover:bg-slate-900 hover:text-white border border-slate-200 rounded-lg transition-colors active:scale-[0.98]"
                  >
                    Add to Order
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Design Detail & Variations Modal */}
      {selectedDesign && (
        <div className="fixed inset-0 z-40 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in" onClick={() => setSelectedDesign(null)}>
          <div
            className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white z-10">
              <div>
                <div className="text-xs font-mono font-bold text-[#9A6B16]">
                  {selectedDesign.designCode} · {selectedDesign.category}
                  {selectedDesign.status === 'Inactive' ? ' · Inactive' : ''}
                </div>
                <h2 className="text-lg font-bold text-slate-900">{selectedDesign.name}</h2>
              </div>
              <div className="flex items-center gap-2">
                {canManageCatalog && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditDesign(selectedDesign)}
                      className="px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50"
                    >
                      Edit Design
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleStatus(selectedDesign)}
                      className="px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50"
                    >
                      {selectedDesign.status === 'Active' ? 'Mark Inactive' : 'Mark Active'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedDesign(null)}
                  className="p-1.5 text-neutral-500 hover:text-neutral-900 rounded hover:bg-neutral-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-5">
              <div className="flex flex-col sm:flex-row gap-5">
                <div className="flex gap-2 overflow-x-auto">
                  {selectedDesign.photos.length > 0 ? (
                    selectedDesign.photos.map((p, idx) => (
                      <ProductImage
                        key={idx}
                        src={p}
                        alt={`${selectedDesign.designCode} photo ${idx + 1}`}
                        sizeClass="w-32 h-32"
                        zoomable
                      />
                    ))
                  ) : (
                    <ProductImage src="" alt={selectedDesign.name} sizeClass="w-32 h-32" />
                  )}
                </div>
                <div className="flex-1 text-sm text-neutral-600 space-y-2">
                  <p>{selectedDesign.description || 'No description added.'}</p>
                  <p className="text-xs text-neutral-500">Click any photo to zoom.</p>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-neutral-900 mb-2">Variations</h3>
                <div className="border border-neutral-200 rounded overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-[#1F2937] text-white text-left">
                        <th className="py-2 px-3 font-medium">SKU</th>
                        {hasKaratInSelected && <th className="py-2 px-3 font-medium">Karat</th>}
                        <th className="py-2 px-3 font-medium">Finish</th>
                        <th className="py-2 px-3 font-medium">Size</th>
                        {canViewWeight && <th className="py-2 px-3 font-medium text-right">Weight (gm)</th>}
                        <th className="py-2 px-3 font-medium text-right">In Stock</th>
                        {(canCreateOrder && selectedDesign.status === 'Active') || canManageCatalog ? (
                          <th className="py-2 px-3 font-medium text-right">Actions</th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {selectedDesign.variations.map((v) => (
                        <tr key={v.id} className="hover:bg-neutral-50">
                          <td className="py-2 px-3 font-mono text-xs text-neutral-900">{v.sku}</td>
                          {hasKaratInSelected && <td className="py-2 px-3 text-neutral-700">{v.karat || '-'}</td>}
                          <td className="py-2 px-3 text-neutral-800">{v.finish}</td>
                          <td className="py-2 px-3 text-neutral-800">{v.size}</td>
                          {canViewWeight && (
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-700">
                              {(v.approxWeight || 0).toFixed(2)}
                            </td>
                          )}
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                            {v.available}
                          </td>
                          {((canCreateOrder && selectedDesign.status === 'Active') || canManageCatalog) && (
                            <td className="py-2 px-3 text-right whitespace-nowrap space-x-2.5">
                              {canManageCatalog && (
                                <button
                                  type="button"
                                  onClick={() => openEditVariation(v)}
                                  className="text-xs font-medium text-neutral-700 hover:underline inline-flex items-center gap-1"
                                >
                                  <Pencil className="w-3 h-3" />
                                  Edit
                                </button>
                              )}
                              {canCreateOrder && selectedDesign.status === 'Active' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const d = selectedDesign;
                                    setSelectedDesign(null);
                                    onAddToOrder(d, v);
                                  }}
                                  className="text-xs font-medium text-[#926314] hover:underline"
                                >
                                  Add
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {canManageCatalog && (
                <form onSubmit={handleAddVariation} className="border-t border-neutral-200 pt-4">
                  <h4 className="text-xs font-semibold text-neutral-700 mb-2">Add Variation</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <input
                      type="text"
                      required
                      value={newVarFinish}
                      onChange={(e) => setNewVarFinish(e.target.value)}
                      placeholder="Finish (Yellow/Rose/White)"
                      className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                    />
                    <input
                      type="text"
                      required
                      value={newVarSize}
                      onChange={(e) => setNewVarSize(e.target.value)}
                      placeholder="Size (STD, 16, 2.4)"
                      className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                    />
                    <input
                      type="text"
                      value={newVarKarat}
                      onChange={(e) => setNewVarKarat(e.target.value)}
                      placeholder="Karat (optional)"
                      className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                    />
                    {canViewWeight && (
                      <input
                        type="number"
                        step="0.01"
                        value={newVarWeight}
                        onChange={(e) => setNewVarWeight(e.target.value)}
                        placeholder="Weight gm"
                        className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                      />
                    )}
                    <button
                      type="submit"
                      disabled={addingVar}
                      className="px-3 py-1.5 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
                    >
                      {addingVar ? 'Adding...' : 'Add SKU'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Design Modal */}
      {showDesignModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-4">
              <h2 className="text-base font-bold text-slate-900">
                {editingDesign ? `Edit Design ${editingDesign.designCode}` : 'New Catalog Design'}
              </h2>
              <button type="button" onClick={() => setShowDesignModal(false)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div className="mb-3 px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{formError}</div>
            )}

            <form onSubmit={handleSaveDesign} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Design ID</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingDesign?.hasOrders)}
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value.toUpperCase())}
                    placeholder="e.g. LP101"
                    className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded disabled:bg-neutral-100"
                  />
                  {editingDesign?.hasOrders && (
                    <span className="text-xs text-neutral-500">Locked after first order</span>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Design Name</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Laxmi Pendant"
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
                    list="catalog-category-datalist"
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value)}
                    placeholder="e.g. Pendant, Choker"
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white"
                  />
                  <datalist id="catalog-category-datalist">
                    {editableCategorySuggestions.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Photos (first is primary)</label>
                <div className="flex flex-wrap items-center gap-2">
                  {formPhotos.map((p, i) => (
                    <div key={i} className="relative">
                      <ProductImage src={p} alt={`Photo ${i + 1}`} sizeClass="w-16 h-16" />
                      <button
                        type="button"
                        onClick={() => setFormPhotos((prev) => prev.filter((_, idx) => idx !== i))}
                        className="absolute -top-1.5 -right-1.5 bg-neutral-900 text-white rounded-full p-0.5"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  <label className="cursor-pointer px-3 py-2 text-xs font-medium border border-dashed border-neutral-300 rounded hover:bg-neutral-50 flex items-center gap-1.5">
                    <Upload className="w-3.5 h-3.5" />
                    Upload Photo
                    <input type="file" accept="image/*" onChange={handleFileUpload} className="hidden" />
                  </label>
                  <label className="cursor-pointer px-3 py-2 text-xs font-medium border border-dashed border-neutral-300 rounded hover:bg-neutral-50 flex items-center gap-1.5">
                    <Camera className="w-3.5 h-3.5" />
                    Camera
                    <input type="file" accept="image/*" capture="environment" onChange={handleFileUpload} className="hidden" />
                  </label>
                </div>
              </div>

              {!editingDesign && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-medium text-neutral-700">Initial Variations</label>
                    <button
                      type="button"
                      onClick={() =>
                        setFormVars((prev) => [...prev, { finish: 'Rose', size: 'STD', karat: '', approxWeight: '', photoUrl: '' }])
                      }
                      className="text-xs font-medium text-[#926314] hover:underline"
                    >
                      + Add Row
                    </button>
                  </div>
                  <div className="space-y-2">
                    {formVars.map((v, idx) => (
                      <div key={idx} className="grid grid-cols-5 gap-2">
                        <input
                          type="text"
                          required
                          value={v.finish}
                          onChange={(e) =>
                            setFormVars((prev) => prev.map((x, i) => (i === idx ? { ...x, finish: e.target.value } : x)))
                          }
                          placeholder="Finish"
                          className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                        />
                        <input
                          type="text"
                          required
                          value={v.size}
                          onChange={(e) =>
                            setFormVars((prev) => prev.map((x, i) => (i === idx ? { ...x, size: e.target.value } : x)))
                          }
                          placeholder="Size"
                          className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                        />
                        <input
                          type="text"
                          value={v.karat}
                          onChange={(e) =>
                            setFormVars((prev) => prev.map((x, i) => (i === idx ? { ...x, karat: e.target.value } : x)))
                          }
                          placeholder="Karat (opt)"
                          className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                        />
                        <input
                          type="number"
                          step="0.01"
                          value={v.approxWeight}
                          onChange={(e) =>
                            setFormVars((prev) => prev.map((x, i) => (i === idx ? { ...x, approxWeight: e.target.value } : x)))
                          }
                          placeholder="Weight gm"
                          className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                        />
                        <button
                          type="button"
                          disabled={formVars.length === 1}
                          onClick={() => setFormVars((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-xs text-red-600 hover:underline disabled:opacity-30"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-neutral-200">
                <button
                  type="button"
                  onClick={() => setShowDesignModal(false)}
                  className="px-4 py-2 text-sm border border-neutral-300 rounded hover:bg-neutral-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Design'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Single Variation Modal */}
      {editingVar && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">Edit Variation — {editingVar.sku}</h3>
              <button type="button" onClick={() => setEditingVar(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveVariation} className="space-y-3.5">
              <div className="flex items-center gap-3">
                <ProductImage src={varPhotoUrl} alt={editingVar.sku} sizeClass="w-16 h-16" zoomable />
                <label className="cursor-pointer px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50 inline-flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" />
                  Change Variation Photo
                  <input type="file" accept="image/*" onChange={handleVarPhotoUpload} className="hidden" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Finish</label>
                  <input
                    type="text"
                    required
                    value={varFinish}
                    onChange={(e) => setVarFinish(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Size</label>
                  <input
                    type="text"
                    required
                    value={varSize}
                    onChange={(e) => setVarSize(e.target.value.toUpperCase())}
                    className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Karat</label>
                  <input
                    type="text"
                    value={varKarat}
                    onChange={(e) => setVarKarat(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                </div>
                {canViewWeight && (
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Weight (gm)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={varWeight}
                      onChange={(e) => setVarWeight(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded"
                    />
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-neutral-200">
                <button
                  type="button"
                  onClick={() => setEditingVar(null)}
                  className="px-4 py-2 text-sm border border-neutral-300 rounded"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingVar}
                  className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 rounded disabled:opacity-50"
                >
                  {savingVar ? 'Saving...' : 'Save Variation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showExcelModal && (
        <ExcelCatalogImportModal
          initialFile={initialExcelFile}
          existingCategories={editableCategorySuggestions}
          existingSizes={dynamicSizes}
          sourceLabel="Catalog"
          onClose={() => {
            setShowExcelModal(false);
            setInitialExcelFile(null);
          }}
          onImported={({ createdCount, updatedCount, photosUpdatedCount, fileName }) => {
            setShowExcelModal(false);
            setInitialExcelFile(null);
            setBanner(
              `Imported ${fileName}: ${updatedCount} updated, ${createdCount} new designs added, ${photosUpdatedCount} photos saved across Catalog & Inventory.`
            );
            loadCatalog();
          }}
        />
      )}
    </div>
  );
}
