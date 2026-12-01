import { useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, MotionConfig, Reorder, motion, useDragControls } from 'motion/react';
import { ChevronDown, GripVertical, RotateCcw, type LucideIcon } from 'lucide-react';
import type { PermissionsMap } from '../types';

export interface NavSubItem {
  id: string;
  label: string;
  icon: LucideIcon;
  isVisible: (isAdmin: boolean, permissions: PermissionsMap) => boolean;
}

export interface NavCategory {
  id: string;
  label: string;
  items: NavSubItem[];
}

export interface SidebarOrderPrefs {
  categoryOrder: string[];
  itemOrder: Record<string, string[]>;
}

interface SidebarNavProps {
  categories: NavCategory[];
  expandedCategories: Record<string, boolean>;
  activeTab: string;
  isCustomOrder: boolean;
  onToggleCategory: (categoryId: string) => void;
  onNavigate: (tabId: string) => void;
  onReorderCategories: (nextVisibleCategoryIds: string[]) => void;
  onReorderItems: (categoryId: string, nextVisibleItemIds: string[]) => void;
  onResetOrder: () => void;
}

interface SortableSubItemProps {
  item: NavSubItem;
  isActive: boolean;
  onNavigate: (tabId: string) => void;
  onKeyboardStep: (direction: -1 | 1) => void;
}

function SortableSubItem({ item, isActive, onNavigate, onKeyboardStep }: SortableSubItemProps) {
  const Icon = item.icon;
  const isDraggingRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      onKeyboardStep(e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onNavigate(item.id);
    }
  }

  return (
    <Reorder.Item
      value={item.id}
      as="div"
      layout="position"
      transition={{ layout: { duration: 0.16, ease: [0.16, 1, 0.3, 1] } }}
      whileDrag={{
        scale: 1.02,
        boxShadow: '0 8px 18px -4px rgba(15, 23, 42, 0.16)',
        zIndex: 30,
      }}
      onDragStart={() => {
        isDraggingRef.current = true;
        setIsDragging(true);
      }}
      onDragEnd={() => {
        setIsDragging(false);
        window.setTimeout(() => {
          isDraggingRef.current = false;
        }, 120);
      }}
      className={`relative select-none rounded-lg ${isDragging ? 'z-30' : ''}`}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          if (isDraggingRef.current) return;
          onNavigate(item.id);
        }}
        onKeyDown={handleKeyDown}
        title="Click to open · Drag up or down to reorder"
        className={`group relative w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-all duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 active:scale-[0.98] ${
          isDragging
            ? isActive
              ? 'bg-slate-900 text-white font-bold cursor-grabbing shadow-sm'
              : 'bg-white text-slate-900 font-semibold ring-1 ring-slate-300 cursor-grabbing'
            : isActive
              ? 'bg-slate-900 text-white font-bold shadow-xs cursor-pointer'
              : 'text-slate-600 font-medium hover:bg-slate-100 hover:text-slate-900 hover:translate-x-0.5 cursor-pointer'
        }`}
      >
        <Icon className={`w-4 h-4 shrink-0 transition-colors ${isActive ? 'text-amber-300' : 'text-slate-500 group-hover:text-slate-800'}`} />
        <span className="truncate flex-1 text-left">{item.label}</span>
        <span
          className={`shrink-0 touch-none transition-opacity ${
            isDragging
              ? 'opacity-100 cursor-grabbing'
              : isActive
                ? 'opacity-50 group-hover:opacity-100 text-slate-300 cursor-grab'
                : 'opacity-0 group-hover:opacity-80 group-focus-within:opacity-80 text-slate-400 cursor-grab'
          }`}
          aria-hidden="true"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>
      </div>
    </Reorder.Item>
  );
}

interface SortableCategoryBlockProps {
  category: NavCategory;
  isExpanded: boolean;
  activeTab: string;
  onToggleCategory: (categoryId: string) => void;
  onNavigate: (tabId: string) => void;
  onReorderItems: (categoryId: string, nextVisibleItemIds: string[]) => void;
}

function SortableCategoryBlock({
  category,
  isExpanded,
  activeTab,
  onToggleCategory,
  onNavigate,
  onReorderItems,
}: SortableCategoryBlockProps) {
  const dragControls = useDragControls();
  const [isDraggingCategory, setIsDraggingCategory] = useState(false);
  const hasActiveChild = category.items.some((item) => item.id === activeTab);
  const visibleItemIds = category.items.map((item) => item.id);

  function handleKeyboardItemStep(itemId: string, direction: -1 | 1) {
    const idx = visibleItemIds.indexOf(itemId);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= visibleItemIds.length) return;
    const copy = [...visibleItemIds];
    [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
    onReorderItems(category.id, copy);
  }

  return (
    <Reorder.Item
      value={category.id}
      as="div"
      dragListener={false}
      dragControls={dragControls}
      layout="position"
      transition={{ layout: { duration: 0.18, ease: [0.16, 1, 0.3, 1] } }}
      whileDrag={{
        scale: 1.01,
        boxShadow: '0 10px 22px -6px rgba(15, 23, 42, 0.14)',
        zIndex: 30,
      }}
      onDragStart={() => setIsDraggingCategory(true)}
      onDragEnd={() => setIsDraggingCategory(false)}
      className={`space-y-1 rounded-lg ${isDraggingCategory ? 'bg-white ring-1 ring-slate-200 p-1 -m-1 z-30' : ''}`}
    >
      <div className="group flex items-center gap-1">
        <button
          type="button"
          onClick={() => onToggleCategory(category.id)}
          aria-expanded={isExpanded}
          className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 text-xs font-bold rounded-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
            hasActiveChild && !isExpanded
              ? 'bg-slate-100 text-slate-900'
              : 'text-slate-700 hover:bg-slate-100/80 hover:text-slate-900'
          }`}
        >
          <span className="truncate font-display">{category.label}</span>
          <motion.span
            animate={{ rotate: isExpanded ? 0 : -90 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="shrink-0 text-slate-400"
          >
            <ChevronDown className="w-4 h-4" />
          </motion.span>
        </button>
        <button
          type="button"
          onPointerDown={(e) => {
            e.stopPropagation();
            dragControls.start(e);
          }}
          aria-label={`Drag to reorder ${category.label}`}
          title={`Drag to reorder ${category.label}`}
          className={`p-1.5 rounded-lg touch-none shrink-0 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
            isDraggingCategory
              ? 'opacity-100 text-slate-700 cursor-grabbing'
              : 'opacity-0 group-hover:opacity-70 hover:!opacity-100 focus-visible:opacity-100 text-slate-400 hover:bg-slate-100 cursor-grab'
          }`}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>
      </div>

      <AnimatePresence initial={false}>
        {isExpanded && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
          >
            <Reorder.Group
              axis="y"
              values={visibleItemIds}
              onReorder={(nextVisibleIds) => onReorderItems(category.id, nextVisibleIds)}
              as="div"
              className="ml-2.5 pl-2.5 border-l border-slate-200 space-y-0.5"
            >
              {category.items.map((item) => (
                <SortableSubItem
                  key={item.id}
                  item={item}
                  isActive={activeTab === item.id}
                  onNavigate={onNavigate}
                  onKeyboardStep={(dir) => handleKeyboardItemStep(item.id, dir)}
                />
              ))}
            </Reorder.Group>
          </motion.div>
        )}
      </AnimatePresence>
    </Reorder.Item>
  );
}

export function SidebarNav({
  categories,
  expandedCategories,
  activeTab,
  isCustomOrder,
  onToggleCategory,
  onNavigate,
  onReorderCategories,
  onReorderItems,
  onResetOrder,
}: SidebarNavProps) {
  const visibleCategoryIds = categories.map((c) => c.id);

  return (
    <MotionConfig reducedMotion="user">
      <motion.nav
        layoutScroll
        className="flex-1 min-h-0 p-3 space-y-2.5 overflow-y-auto overflow-x-hidden"
        aria-label="Primary Navigation"
      >
        <Reorder.Group
          axis="y"
          values={visibleCategoryIds}
          onReorder={onReorderCategories}
          as="div"
          className="space-y-2.5"
        >
          {categories.map((category) => (
            <SortableCategoryBlock
              key={category.id}
              category={category}
              isExpanded={Boolean(expandedCategories[category.id])}
              activeTab={activeTab}
              onToggleCategory={onToggleCategory}
              onNavigate={onNavigate}
              onReorderItems={onReorderItems}
            />
          ))}
        </Reorder.Group>

        {isCustomOrder && (
          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onResetOrder}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 text-xs font-semibold text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>Reset menu order</span>
            </button>
          </div>
        )}
      </motion.nav>
    </MotionConfig>
  );
}
