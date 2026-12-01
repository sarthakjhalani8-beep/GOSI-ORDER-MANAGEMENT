import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';

export type QuickDatePreset =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'last7'
  | 'last30'
  | 'last90'
  | 'month'
  | 'lastMonth'
  | 'custom';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDaysIso(baseIso: string, delta: number): string {
  const d = new Date(`${baseIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function computePresetDates(preset: QuickDatePreset): { from: string; to: string } {
  const today = getTodayIso();
  if (preset === 'all') {
    return { from: '', to: '' };
  }
  if (preset === 'today') {
    return { from: today, to: today };
  }
  if (preset === 'yesterday') {
    const y = addDaysIso(today, -1);
    return { from: y, to: y };
  }
  if (preset === 'last7') {
    return { from: addDaysIso(today, -6), to: today };
  }
  if (preset === 'last30') {
    return { from: addDaysIso(today, -29), to: today };
  }
  if (preset === 'last90') {
    return { from: addDaysIso(today, -89), to: today };
  }
  if (preset === 'month') {
    return { from: `${today.slice(0, 7)}-01`, to: today };
  }
  if (preset === 'lastMonth') {
    const [yStr, mStr] = today.split('-');
    let year = Number(yStr);
    let month = Number(mStr) - 1; // 1-12 -> prev month 1-12
    if (month <= 0) {
      month = 12;
      year -= 1;
    }
    const mm = String(month).padStart(2, '0');
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
      from: `${year}-${mm}-01`,
      to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  return { from: '', to: '' };
}

export function formatDateShort(iso: string, includeYear = false): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
  const [y, m, d] = iso.split('-').map(Number);
  const mon = MONTH_SHORT[m - 1] || '';
  return includeYear ? `${String(d).padStart(2, '0')} ${mon} ${y}` : `${String(d).padStart(2, '0')} ${mon}`;
}

export function formatRangeLabel(from: string, to: string, fallback = 'Custom'): string {
  if (from && to) {
    if (from === to) return formatDateShort(from, true);
    const sameYear = from.slice(0, 4) === to.slice(0, 4);
    return `${formatDateShort(from, !sameYear)} – ${formatDateShort(to, true)}`;
  }
  if (from) return `From ${formatDateShort(from, true)}`;
  if (to) return `Until ${formatDateShort(to, true)}`;
  return fallback;
}

interface CalendarCell {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
}

function buildCalendarGrid(year: number, monthIndex: number): CalendarCell[] {
  const firstDow = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay(); // 0=SU..6=SA
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const prevMonthDays = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();

  const cells: CalendarCell[] = [];

  for (let i = firstDow - 1; i >= 0; i--) {
    const day = prevMonthDays - i;
    const d = new Date(Date.UTC(year, monthIndex - 1, day));
    cells.push({
      iso: d.toISOString().slice(0, 10),
      day,
      inCurrentMonth: false,
    });
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(Date.UTC(year, monthIndex, day));
    cells.push({
      iso: d.toISOString().slice(0, 10),
      day,
      inCurrentMonth: true,
    });
  }

  let nextDay = 1;
  while (cells.length < 42) {
    const d = new Date(Date.UTC(year, monthIndex + 1, nextDay));
    cells.push({
      iso: d.toISOString().slice(0, 10),
      day: nextDay,
      inCurrentMonth: false,
    });
    nextDay += 1;
  }

  return cells;
}

function useFloatingPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLDivElement | null>,
  preferredAlign: 'left' | 'right' = 'left'
) {
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: 0,
    left: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    if (!open) {
      setCoords((c) => (c.ready ? { ...c, ready: false } : c));
      return;
    }

    function updatePosition() {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor) return;

      const aRect = anchor.getBoundingClientRect();
      const pWidth = panel?.offsetWidth || 480;
      const pHeight = panel?.offsetHeight || 390;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;

      let left = preferredAlign === 'right' ? aRect.right - pWidth : aRect.left;
      if (left + pWidth > vw - margin) {
        left = vw - margin - pWidth;
      }
      if (left < margin) {
        left = margin;
      }

      let top = aRect.bottom + 8;
      if (top + pHeight > vh - margin && aRect.top - pHeight - 8 >= margin) {
        top = aRect.top - pHeight - 8;
      } else if (top + pHeight > vh - margin) {
        top = Math.max(margin, vh - margin - pHeight);
      }

      setCoords({ top, left, ready: true });
    }

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, anchorRef, panelRef, preferredAlign]);

  return coords;
}

const QUICK_SELECT_OPTIONS: Array<{ id: QuickDatePreset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7', label: 'Last 7 Days' },
  { id: 'last30', label: 'Last 30 Days' },
  { id: 'last90', label: 'Last 90 Days' },
  { id: 'month', label: 'This Month' },
  { id: 'lastMonth', label: 'Last Month' },
];

export interface DateRangePickerPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  fromDate: string;
  toDate: string;
  activePreset?: QuickDatePreset;
  allowAllTime?: boolean;
  preferredAlign?: 'left' | 'right';
  onApply: (from: string, to: string, preset: QuickDatePreset) => void;
}

export function DateRangePickerPopover({
  open,
  onClose,
  anchorRef,
  fromDate,
  toDate,
  activePreset,
  allowAllTime = true,
  preferredAlign = 'right',
  onApply,
}: DateRangePickerPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const todayIso = useMemo(() => getTodayIso(), []);
  const currentYear = Number(todayIso.slice(0, 4));

  const initialAnchorDate = fromDate || toDate || todayIso;
  const [viewYear, setViewYear] = useState<number>(() => Number(initialAnchorDate.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState<number>(() => Number(initialAnchorDate.slice(5, 7)) - 1);
  const [draftStart, setDraftStart] = useState<string | null>(null);
  const [hoverIso, setHoverIso] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const base = fromDate || toDate || getTodayIso();
    const y = Number(base.slice(0, 4));
    const m = Number(base.slice(5, 7)) - 1;
    if (!Number.isNaN(y) && !Number.isNaN(m)) {
      setViewYear(y);
      setViewMonth(m);
    }
    setDraftStart(null);
    setHoverIso(null);
  }, [open, fromDate, toDate]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose, anchorRef]);

  const coords = useFloatingPosition(open, anchorRef, panelRef, preferredAlign);
  const cells = useMemo(() => buildCalendarGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const yearOptions = useMemo(() => {
    const minY = Math.min(currentYear - 4, viewYear - 1);
    const maxY = Math.max(currentYear + 4, viewYear + 1);
    const arr: number[] = [];
    for (let y = minY; y <= maxY; y++) arr.push(y);
    return arr;
  }, [currentYear, viewYear]);

  function stepMonth(delta: number) {
    let m = viewMonth + delta;
    let y = viewYear;
    if (m < 0) {
      m = 11;
      y -= 1;
    } else if (m > 11) {
      m = 0;
      y += 1;
    }
    setViewMonth(m);
    setViewYear(y);
  }

  function handleDayClick(iso: string) {
    if (!draftStart) {
      setDraftStart(iso);
      setHoverIso(iso);
      return;
    }
    const start = draftStart <= iso ? draftStart : iso;
    const end = draftStart <= iso ? iso : draftStart;
    setDraftStart(null);
    setHoverIso(null);
    onApply(start, end, 'custom');
    onClose();
  }

  function handleQuickSelect(presetId: QuickDatePreset) {
    const { from, to } = computePresetDates(presetId);
    setDraftStart(null);
    setHoverIso(null);
    onApply(from, to, presetId);
    onClose();
  }

  // Highlight range computation (either active picking preview or currently committed range)
  let rangeStart = fromDate;
  let rangeEnd = toDate;
  if (draftStart) {
    const targetEnd = hoverIso || draftStart;
    rangeStart = draftStart <= targetEnd ? draftStart : targetEnd;
    rangeEnd = draftStart <= targetEnd ? targetEnd : draftStart;
  }

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={panelRef}
          initial={{ opacity: 0, y: -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, scale: 0.98 }}
          transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
          style={{
            position: 'fixed',
            top: coords.top,
            left: coords.left,
            visibility: coords.ready ? 'visible' : 'hidden',
          }}
          className="z-[75] bg-white border border-slate-200 rounded-2xl shadow-[0_22px_55px_-12px_rgba(15,23,42,0.22)] overflow-hidden flex flex-col sm:flex-row max-w-[calc(100vw-16px)] select-none"
        >
          {/* Left Quick Select Sidebar */}
          <div className="w-full sm:w-44 bg-slate-50/90 border-b sm:border-b-0 sm:border-r border-slate-200 p-3 flex flex-col justify-between">
            <div>
              <div className="text-[11px] font-bold tracking-wider uppercase text-slate-400 px-2.5 mb-2">
                Quick Select
              </div>
              <div className="grid grid-cols-2 sm:flex sm:flex-col gap-0.5">
                {QUICK_SELECT_OPTIONS.map((opt) => {
                  const isActive = activePreset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleQuickSelect(opt.id)}
                      className={`text-left px-2.5 py-2 rounded-lg text-[13px] transition-colors ${
                        isActive
                          ? 'bg-blue-50 text-blue-700 font-bold'
                          : 'text-slate-600 font-medium hover:bg-slate-200/60 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {allowAllTime && (
              <div className="pt-2 mt-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => handleQuickSelect('all')}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                    activePreset === 'all'
                      ? 'bg-slate-900 text-white font-bold'
                      : 'text-slate-600 font-semibold hover:bg-slate-200/70 hover:text-slate-900'
                  }`}
                >
                  All Time (Clear Range)
                </button>
              </div>
            )}
          </div>

          {/* Right Calendar Picker */}
          <div className="p-4 w-full sm:w-[320px]">
            {/* Month & Year Navigation Header */}
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <button
                type="button"
                onClick={() => stepMonth(-1)}
                aria-label="Previous month"
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-1.5">
                <select
                  value={viewMonth}
                  onChange={(e) => setViewMonth(Number(e.target.value))}
                  aria-label="Select month"
                  className="px-2 py-1 text-sm font-bold text-slate-800 bg-transparent hover:bg-slate-100 rounded-lg cursor-pointer focus:outline-none"
                >
                  {MONTH_NAMES.map((mName, idx) => (
                    <option key={mName} value={idx}>
                      {mName}
                    </option>
                  ))}
                </select>

                <select
                  value={viewYear}
                  onChange={(e) => setViewYear(Number(e.target.value))}
                  aria-label="Select year"
                  className="px-2 py-1 text-sm font-bold text-slate-800 bg-transparent hover:bg-slate-100 rounded-lg cursor-pointer focus:outline-none tabular-nums"
                >
                  {yearOptions.map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => stepMonth(1)}
                aria-label="Next month"
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Prompt Status + CANCEL */}
            <div className="flex items-center justify-between gap-2 px-1 pb-3 border-b border-slate-100">
              <div className="text-xs font-medium text-slate-500">
                {draftStart ? (
                  <span>
                    Start: <strong className="text-slate-900 font-semibold">{formatDateShort(draftStart)}</strong> · Select an end date.
                  </span>
                ) : (
                  'Select a start date.'
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setDraftStart(null);
                  setHoverIso(null);
                  onClose();
                }}
                className="text-xs font-bold tracking-wide text-blue-600 hover:text-blue-800 uppercase px-2 py-1 rounded-md hover:bg-blue-50 transition-colors shrink-0"
              >
                Cancel
              </button>
            </div>

            {/* Weekday Headers */}
            <div className="grid grid-cols-7 gap-1.5 pt-3 pb-1.5 text-center">
              {WEEKDAYS.map((wd) => (
                <div key={wd} className="text-[11px] font-bold tracking-wider text-slate-500">
                  {wd}
                </div>
              ))}
            </div>

            {/* Calendar Day Tiles */}
            <div className="grid grid-cols-7 gap-1.5">
              {cells.map((cell) => {
                const isStart = Boolean(rangeStart && cell.iso === rangeStart);
                const isEnd = Boolean(rangeEnd && cell.iso === rangeEnd);
                const isEndpoint = isStart || isEnd;
                const isBetween = Boolean(rangeStart && rangeEnd && cell.iso > rangeStart && cell.iso < rangeEnd);
                const isToday = cell.iso === todayIso;

                let cellCls = '';
                if (isEndpoint) {
                  cellCls = 'bg-blue-600 text-white font-bold shadow-xs hover:bg-blue-700';
                } else if (isBetween) {
                  cellCls = cell.inCurrentMonth
                    ? 'bg-blue-50 text-blue-700 font-semibold hover:bg-blue-100'
                    : 'bg-blue-50/50 text-blue-400 font-medium hover:bg-blue-100';
                } else if (cell.inCurrentMonth) {
                  cellCls =
                    'bg-slate-100/70 text-slate-800 font-medium hover:bg-blue-50 hover:text-blue-700';
                } else {
                  cellCls = 'text-slate-300 font-normal hover:bg-slate-50 hover:text-slate-500';
                }

                return (
                  <button
                    key={cell.iso}
                    type="button"
                    onClick={() => handleDayClick(cell.iso)}
                    onMouseEnter={() => {
                      if (draftStart) setHoverIso(cell.iso);
                    }}
                    className={`h-9 w-full rounded-lg text-[13px] tabular-nums flex items-center justify-center transition-colors ${cellCls} ${
                      isToday && !isEndpoint ? 'ring-1 ring-inset ring-blue-300' : ''
                    }`}
                  >
                    {cell.day}
                  </button>
                );
              })}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

export interface SingleDateInputProps {
  value: string;
  onChange: (iso: string) => void;
  placeholder?: string;
  allowClear?: boolean;
  disabled?: boolean;
  className?: string;
  compact?: boolean;
  ariaLabel?: string;
  title?: string;
}

export function SingleDateInput({
  value,
  onChange,
  placeholder = 'Select date',
  allowClear = false,
  disabled = false,
  className = '',
  compact = false,
  ariaLabel,
  title,
}: SingleDateInputProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const todayIso = useMemo(() => getTodayIso(), []);
  const currentYear = Number(todayIso.slice(0, 4));

  const [viewYear, setViewYear] = useState<number>(() => Number((value || todayIso).slice(0, 4)));
  const [viewMonth, setViewMonth] = useState<number>(() => Number((value || todayIso).slice(5, 7)) - 1);

  useEffect(() => {
    if (!open) return;
    const base = value || getTodayIso();
    const y = Number(base.slice(0, 4));
    const m = Number(base.slice(5, 7)) - 1;
    if (!Number.isNaN(y) && !Number.isNaN(m)) {
      setViewYear(y);
      setViewMonth(m);
    }
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const coords = useFloatingPosition(open, triggerRef, panelRef, 'left');
  const cells = useMemo(() => buildCalendarGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const yearOptions = useMemo(() => {
    const minY = Math.min(currentYear - 4, viewYear - 1);
    const maxY = Math.max(currentYear + 4, viewYear + 1);
    const arr: number[] = [];
    for (let y = minY; y <= maxY; y++) arr.push(y);
    return arr;
  }, [currentYear, viewYear]);

  function stepMonth(delta: number) {
    let m = viewMonth + delta;
    let y = viewYear;
    if (m < 0) {
      m = 11;
      y -= 1;
    } else if (m > 11) {
      m = 0;
      y += 1;
    }
    setViewMonth(m);
    setViewYear(y);
  }

  return (
    <>
      <div
        ref={triggerRef}
        className={`relative flex items-center bg-white border border-slate-300 rounded-lg transition-colors ${
          open ? 'border-slate-900 ring-2 ring-slate-900/10' : 'hover:border-slate-400'
        } ${disabled ? 'opacity-60 pointer-events-none bg-slate-50' : ''} ${className}`}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel || placeholder}
          title={title}
          onClick={() => setOpen((o) => !o)}
          className={`w-full flex items-center justify-between gap-1.5 text-left focus:outline-none ${
            compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'
          }`}
        >
          <span className={`font-mono tabular-nums truncate ${value ? 'text-slate-900 font-medium' : 'text-slate-400'}`}>
            {value || placeholder}
          </span>
          <span className="flex items-center gap-1 shrink-0">
            {allowClear && value && (
              <span
                role="button"
                tabIndex={-1}
                aria-label="Clear date"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange('');
                }}
                className="p-0.5 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100"
              >
                <X className="w-3 h-3" />
              </span>
            )}
            <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          </span>
        </button>
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={panelRef}
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  position: 'fixed',
                  top: coords.top,
                  left: coords.left,
                  visibility: coords.ready ? 'visible' : 'hidden',
                }}
                className="z-[80] w-[300px] max-w-[calc(100vw-16px)] bg-white border border-slate-200 rounded-2xl shadow-[0_22px_55px_-12px_rgba(15,23,42,0.22)] p-3.5 select-none"
              >
                <div className="flex items-center justify-between gap-1 pb-2.5 border-b border-slate-100">
                  <button
                    type="button"
                    onClick={() => stepMonth(-1)}
                    aria-label="Previous month"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>

                  <div className="flex items-center gap-1">
                    <select
                      value={viewMonth}
                      onChange={(e) => setViewMonth(Number(e.target.value))}
                      aria-label="Select month"
                      className="px-1.5 py-1 text-sm font-bold text-slate-800 bg-transparent hover:bg-slate-100 rounded-lg cursor-pointer focus:outline-none"
                    >
                      {MONTH_NAMES.map((mName, idx) => (
                        <option key={mName} value={idx}>
                          {mName}
                        </option>
                      ))}
                    </select>
                    <select
                      value={viewYear}
                      onChange={(e) => setViewYear(Number(e.target.value))}
                      aria-label="Select year"
                      className="px-1.5 py-1 text-sm font-bold text-slate-800 bg-transparent hover:bg-slate-100 rounded-lg cursor-pointer focus:outline-none tabular-nums"
                    >
                      {yearOptions.map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => stepMonth(1)}
                    aria-label="Next month"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-7 gap-1.5 pt-2.5 pb-1 text-center">
                  {WEEKDAYS.map((wd) => (
                    <div key={wd} className="text-[11px] font-bold tracking-wider text-slate-500">
                      {wd}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1.5">
                  {cells.map((cell) => {
                    const isSelected = cell.iso === value;
                    const isToday = cell.iso === todayIso;
                    let cls = '';
                    if (isSelected) {
                      cls = 'bg-blue-600 text-white font-bold shadow-xs hover:bg-blue-700';
                    } else if (cell.inCurrentMonth) {
                      cls = 'bg-slate-100/70 text-slate-800 font-medium hover:bg-blue-50 hover:text-blue-700';
                    } else {
                      cls = 'text-slate-300 font-normal hover:bg-slate-50 hover:text-slate-500';
                    }
                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        onClick={() => {
                          onChange(cell.iso);
                          setOpen(false);
                        }}
                        className={`h-8 w-full rounded-lg text-xs tabular-nums flex items-center justify-center transition-colors ${cls} ${
                          isToday && !isSelected ? 'ring-1 ring-inset ring-blue-300' : ''
                        }`}
                      >
                        {cell.day}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between pt-2.5 mt-2.5 border-t border-slate-100 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      onChange(todayIso);
                      setOpen(false);
                    }}
                    className="font-bold text-blue-600 hover:text-blue-800 px-2 py-1 rounded-md hover:bg-blue-50 transition-colors"
                  >
                    Today
                  </button>
                  <div className="flex items-center gap-2">
                    {allowClear && (
                      <button
                        type="button"
                        onClick={() => {
                          onChange('');
                          setOpen(false);
                        }}
                        className="font-semibold text-slate-500 hover:text-slate-900 px-2 py-1 rounded-md hover:bg-slate-100 transition-colors"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setOpen(false)}
                      className="font-bold text-slate-600 hover:text-slate-900 px-2 py-1 rounded-md hover:bg-slate-100 transition-colors uppercase"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}
