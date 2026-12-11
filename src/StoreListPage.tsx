import { useEffect, useMemo, useRef, useState } from 'react';
import type { TouchEvent } from 'react';
import {
  ArrowLeft,
  Check,
  FolderOpen,
  History,
  Minus,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';

export type StoreItemMode = 'size' | 'total';

export interface StoreItemConfig {
  id: string;
  name: string;
  mode: StoreItemMode;
  defaultUnit: string;
  qtyLabel?: string;
}

export const PACKING_STORE_ITEMS: StoreItemConfig[] = [
  // A) SIZE-WISE ITEMS (S, M, L, XL, XXL + TOTAL Auto)
  { id: 'carton', name: 'CARTON', mode: 'size', defaultUnit: 'PCS' },
  { id: 'poly_bag', name: 'POLY BAG', mode: 'size', defaultUnit: 'PCS' },
  {
    id: 'sticker',
    name: 'STICKER / CARTON STICKER',
    mode: 'size',
    defaultUnit: 'PCS',
  },
  {
    id: 'hang_tag',
    name: 'HANG TAG / PRICE TAG',
    mode: 'size',
    defaultUnit: 'PCS',
  },
  { id: 'tissue_paper', name: 'TISSUE PAPER', mode: 'size', defaultUnit: 'PCS' },
  { id: 'pocket_flasher', name: 'POCKET FLASHER', mode: 'size', defaultUnit: 'PCS' },
  { id: 'waist_tag', name: 'WAIST TAG', mode: 'size', defaultUnit: 'PCS' },

  // B) TOTAL-ONLY ITEMS (Only 1 input: TOTAL QTY + UNIT)
  {
    id: 'gum_tape',
    name: 'GUM TAPE',
    mode: 'total',
    defaultUnit: 'Roll',
    qtyLabel: 'Total Roll',
  },
  {
    id: 'pp_belt',
    name: 'PP BELT / STRAP',
    mode: 'total',
    defaultUnit: 'Pcs',
    qtyLabel: 'Total Pcs',
  },
  {
    id: 'silica_gel',
    name: 'SILICA GEL',
    mode: 'total',
    defaultUnit: 'Packet',
    qtyLabel: 'Total Packet',
  },
  {
    id: 'marker',
    name: 'MARKER / CHALK',
    mode: 'total',
    defaultUnit: 'Pcs',
    qtyLabel: 'Total Pcs',
  },
  {
    id: 'hangtag_lock',
    name: 'HANGTAG LOCK',
    mode: 'total',
    defaultUnit: 'Pcs',
    qtyLabel: 'Total Pcs',
  },
  {
    id: 'rope_lock',
    name: 'ROPE LOCK / STRING LOCK',
    mode: 'total',
    defaultUnit: 'Pcs',
    qtyLabel: 'Total Pcs',
  },
];

export const SIZE_KEYS = ['s', 'm', 'l', 'xl', 'xxl'] as const;

export interface StoreSizeRow {
  spec: string;
  s: string;
  m: string;
  l: string;
  xl: string;
  xxl: string;
  unit: string;
}

export interface StoreItemEntryState {
  itemId: string;
  notNeeded: boolean;
  sizeRows: StoreSizeRow[];
  totalQty: string;
  unit: string;
}

export interface StoreHeader {
  buyer: string;
  style: string;
  po: string;
  color: string;
  date: string;
  storeIncharge: string;
}

export interface StoreSheetState {
  activeRecordId: string;
  zoom: number;
  header: StoreHeader;
  items: Record<string, StoreItemEntryState>;
}

export interface SavedStoreRecord {
  id: string;
  fileName: string;
  style: string;
  po: string;
  header: StoreHeader;
  items: Record<string, StoreItemEntryState>;
  totalQty: number;
  updatedAtMs: number;
}

const STORE_DRAFT_KEY = 'a4-packing-store-draft-v3';
const STORE_HISTORY_KEY = 'a4-packing-store-history-v2';

export function parseCleanNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (cleaned === '') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function formatNum(val: number): string {
  if (Number.isInteger(val)) return String(val);
  return val.toFixed(2).replace(/\.?0+$/, '');
}

const createEmptySizeRow = (defaultUnit: string): StoreSizeRow => ({
  spec: '',
  s: '',
  m: '',
  l: '',
  xl: '',
  xxl: '',
  unit: defaultUnit,
});

const createDefaultItemsMap = (): Record<string, StoreItemEntryState> => {
  const map: Record<string, StoreItemEntryState> = {};
  for (const cfg of PACKING_STORE_ITEMS) {
    map[cfg.id] = {
      itemId: cfg.id,
      notNeeded: false,
      sizeRows: [createEmptySizeRow(cfg.defaultUnit)],
      totalQty: '',
      unit: cfg.defaultUnit,
    };
  }
  return map;
};

const createInitialStoreState = (): StoreSheetState => ({
  activeRecordId: '',
  zoom: 100,
  header: {
    buyer: '',
    style: '',
    po: '',
    color: '',
    date: '',
    storeIncharge: '',
  },
  items: createDefaultItemsMap(),
});

export function getSizeRowTotal(row: StoreSizeRow): number | null {
  let hasAny = false;
  let sum = 0;
  for (const k of SIZE_KEYS) {
    const n = parseCleanNumber(row[k] ?? '');
    if (n !== null) {
      hasAny = true;
      sum += n;
    }
  }
  return hasAny ? sum : null;
}

export function getItemEntryTotal(
  cfg: StoreItemConfig,
  entry: StoreItemEntryState | undefined
): number {
  if (!entry || entry.notNeeded) return 0;
  if (cfg.mode === 'size') {
    let sum = 0;
    for (const row of entry.sizeRows) {
      const rowTotal = getSizeRowTotal(row);
      if (rowTotal !== null) sum += rowTotal;
    }
    return sum;
  }
  return parseCleanNumber(entry.totalQty ?? '') ?? 0;
}

export function getStoreRecordTotalQty(record: SavedStoreRecord): number {
  let total = 0;
  for (const cfg of PACKING_STORE_ITEMS) {
    total += getItemEntryTotal(cfg, record.items?.[cfg.id]);
  }
  return total;
}

export function formatStoreFileName(
  buyerOrFallback: string,
  style: string,
  po: string,
  date?: string
): string {
  const b = buyerOrFallback.trim();
  const s = style.trim();
  const p = po.trim();
  const d = (date ?? '').trim();
  const parts = [b, s && `Style: ${s}`, p && `PO: ${p}`, d].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Store Entry · Untitled';
}

function normalizeItemsMap(
  rawItems: Record<string, Partial<StoreItemEntryState>> | undefined
): Record<string, StoreItemEntryState> {
  const base = createDefaultItemsMap();
  if (!rawItems) return base;
  for (const cfg of PACKING_STORE_ITEMS) {
    const incoming = rawItems[cfg.id];
    if (!incoming) continue;
    base[cfg.id] = {
      itemId: cfg.id,
      notNeeded: Boolean(incoming.notNeeded),
      sizeRows:
        Array.isArray(incoming.sizeRows) && incoming.sizeRows.length > 0
          ? incoming.sizeRows.map((r) => ({
              spec: String(r?.spec ?? ''),
              s: String(r?.s ?? ''),
              m: String(r?.m ?? ''),
              l: String(r?.l ?? ''),
              xl: String(r?.xl ?? ''),
              xxl: String(r?.xxl ?? ''),
              unit: String(r?.unit ?? cfg.defaultUnit),
            }))
          : [createEmptySizeRow(cfg.defaultUnit)],
      totalQty: String(incoming.totalQty ?? ''),
      unit: String(incoming.unit ?? cfg.defaultUnit),
    };
  }
  return base;
}

// Migrates legacy single-item v2 records cleanly into unified one-file shape
function normalizeSavedRecord(raw: unknown): SavedStoreRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawHeader = (obj.header as Record<string, unknown>) ?? {};
  const header: StoreHeader = {
    buyer: String(rawHeader.buyer ?? ''),
    style: String(rawHeader.style ?? obj.style ?? ''),
    po: String(rawHeader.po ?? obj.po ?? ''),
    color: String(rawHeader.color ?? ''),
    date: String(rawHeader.date ?? ''),
    storeIncharge: String(rawHeader.storeIncharge ?? ''),
  };

  let items: Record<string, StoreItemEntryState>;
  if (obj.items && typeof obj.items === 'object' && !Array.isArray(obj.items)) {
    items = normalizeItemsMap(obj.items as Record<string, Partial<StoreItemEntryState>>);
  } else {
    // Legacy single-item record migration
    items = createDefaultItemsMap();
    const legacyItemId = String(obj.itemId ?? 'carton');
    const cfg =
      PACKING_STORE_ITEMS.find((i) => i.id === legacyItemId) ??
      PACKING_STORE_ITEMS[0];
    const legacyRows = Array.isArray(obj.rows)
      ? (obj.rows as Array<Record<string, string>>)
      : [];
    const nonEmptyRows = legacyRows.filter((r) =>
      ['color', 's', 'm', 'l', 'xl', 'xxl', 'totalQty'].some(
        (k) => String(r?.[k] ?? '').trim() !== ''
      )
    );
    if (cfg.mode === 'size') {
      items[cfg.id] = {
        itemId: cfg.id,
        notNeeded: false,
        sizeRows:
          nonEmptyRows.length > 0
            ? nonEmptyRows.map((r) => ({
                spec: String(r.color ?? r.item ?? ''),
                s: String(r.s ?? ''),
                m: String(r.m ?? ''),
                l: String(r.l ?? ''),
                xl: String(r.xl ?? ''),
                xxl: String(r.xxl ?? ''),
                unit: String(r.unit ?? cfg.defaultUnit) || cfg.defaultUnit,
              }))
            : [createEmptySizeRow(cfg.defaultUnit)],
        totalQty: '',
        unit: cfg.defaultUnit,
      };
    } else {
      let sum = 0;
      for (const r of nonEmptyRows) {
        const n = parseCleanNumber(String(r.totalQty ?? ''));
        if (n !== null) sum += n;
      }
      items[cfg.id] = {
        itemId: cfg.id,
        notNeeded: false,
        sizeRows: [createEmptySizeRow(cfg.defaultUnit)],
        totalQty: sum > 0 ? formatNum(sum) : '',
        unit: cfg.defaultUnit,
      };
    }
  }

  const record: SavedStoreRecord = {
    id: String(obj.id ?? `st_${Date.now()}`),
    fileName:
      String(obj.fileName ?? '') ||
      formatStoreFileName(header.buyer, header.style, header.po, header.date),
    style: header.style,
    po: header.po,
    header,
    items,
    totalQty: 0,
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' ? obj.updatedAtMs : Date.now(),
  };
  record.totalQty = getStoreRecordTotalQty(record);
  return record;
}

function loadStoreDraft(): StoreSheetState {
  try {
    const raw = localStorage.getItem(STORE_DRAFT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoreSheetState>;
      if (parsed && parsed.header) {
        return {
          activeRecordId: String(parsed.activeRecordId ?? ''),
          zoom:
            typeof parsed.zoom === 'number'
              ? Math.min(300, Math.max(50, parsed.zoom))
              : 100,
          header: {
            buyer: String(parsed.header.buyer ?? ''),
            style: String(parsed.header.style ?? ''),
            po: String(parsed.header.po ?? ''),
            color: String(parsed.header.color ?? ''),
            date: String(parsed.header.date ?? ''),
            storeIncharge: String(parsed.header.storeIncharge ?? ''),
          },
          items: normalizeItemsMap(parsed.items),
        };
      }
    }
  } catch {
    // Ignore storage read error
  }
  return createInitialStoreState();
}

export function loadStoreHistory(): SavedStoreRecord[] {
  try {
    const raw = localStorage.getItem(STORE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeSavedRecord)
      .filter((r): r is SavedStoreRecord => r !== null);
  } catch {
    return [];
  }
}

export function saveStoreHistory(records: SavedStoreRecord[]) {
  try {
    localStorage.setItem(STORE_HISTORY_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage write error
  }
}

export default function StoreListPage({
  onBackHome,
  initialRecordToOpen,
  onConsumedInitialRecord,
}: {
  onBackHome: () => void;
  initialRecordToOpen?: SavedStoreRecord | null;
  onConsumedInitialRecord?: () => void;
}) {
  const [state, setState] = useState<StoreSheetState>(loadStoreDraft);
  const [historyItems, setHistoryItems] = useState<SavedStoreRecord[]>(loadStoreHistory);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [sheetSize, setSheetSize] = useState({ width: 794, height: 1123 });
  const zoomRef = useRef(state.zoom);
  zoomRef.current = state.zoom;
  const pinchRef = useRef<{ initialDist: number; initialZoom: number } | null>(null);

  useEffect(() => {
    if (!initialRecordToOpen) return;
    const normalized = normalizeSavedRecord(initialRecordToOpen);
    if (normalized) {
      setState((prev) => ({
        ...prev,
        activeRecordId: normalized.id,
        header: normalized.header,
        items: normalized.items,
      }));
    }
    onConsumedInitialRecord?.();
  }, [initialRecordToOpen, onConsumedInitialRecord]);

  // Auto-save draft locally on every edit
  useEffect(() => {
    try {
      localStorage.setItem(STORE_DRAFT_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota error
    }
  }, [state]);

  // Track A4 sheet dimensions for zoom wrapper
  useEffect(() => {
    const el = sheetRef.current;
    if (!el) return;
    const update = () => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) {
        setSheetSize({ width: el.offsetWidth, height: el.offsetHeight });
      }
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(update);
      obs.observe(el);
      return () => obs.disconnect();
    }
    return undefined;
  }, [state.items]);

  const sizeWiseItems = useMemo(
    () => PACKING_STORE_ITEMS.filter((i) => i.mode === 'size'),
    []
  );
  const totalOnlyItems = useMemo(
    () => PACKING_STORE_ITEMS.filter((i) => i.mode === 'total'),
    []
  );

  const summary = useMemo(() => {
    let activeCount = 0;
    let grandTotal = 0;
    for (const cfg of PACKING_STORE_ITEMS) {
      const entry = state.items[cfg.id];
      if (!entry?.notNeeded) {
        activeCount += 1;
        grandTotal += getItemEntryTotal(cfg, entry);
      }
    }
    return { activeCount, grandTotal };
  }, [state.items]);

  const updateHeader = (field: keyof StoreHeader, value: string) => {
    setState((prev) => ({
      ...prev,
      header: { ...prev.header, [field]: value },
    }));
  };

  const toggleNotNeeded = (itemId: string) => {
    setState((prev) => {
      const current = prev.items[itemId];
      if (!current) return prev;
      return {
        ...prev,
        items: {
          ...prev.items,
          [itemId]: { ...current, notNeeded: !current.notNeeded },
        },
      };
    });
  };

  const updateSizeCell = (
    itemId: string,
    rowIndex: number,
    field: keyof StoreSizeRow,
    value: string
  ) => {
    setState((prev) => {
      const current = prev.items[itemId];
      if (!current) return prev;
      const nextRows = [...current.sizeRows];
      nextRows[rowIndex] = { ...nextRows[rowIndex], [field]: value };
      return {
        ...prev,
        items: {
          ...prev.items,
          [itemId]: { ...current, sizeRows: nextRows },
        },
      };
    });
  };

  const addSizeRow = (itemId: string, defaultUnit: string) => {
    setState((prev) => {
      const current = prev.items[itemId];
      if (!current || current.sizeRows.length >= 10) return prev;
      return {
        ...prev,
        items: {
          ...prev.items,
          [itemId]: {
            ...current,
            sizeRows: [...current.sizeRows, createEmptySizeRow(defaultUnit)],
          },
        },
      };
    });
  };

  const removeSizeRow = (itemId: string, rowIndex: number) => {
    setState((prev) => {
      const current = prev.items[itemId];
      if (!current || current.sizeRows.length <= 1) return prev;
      return {
        ...prev,
        items: {
          ...prev.items,
          [itemId]: {
            ...current,
            sizeRows: current.sizeRows.filter((_, idx) => idx !== rowIndex),
          },
        },
      };
    });
  };

  const updateTotalItemField = (
    itemId: string,
    field: 'totalQty' | 'unit',
    value: string
  ) => {
    setState((prev) => {
      const current = prev.items[itemId];
      if (!current) return prev;
      return {
        ...prev,
        items: {
          ...prev.items,
          [itemId]: { ...current, [field]: value },
        },
      };
    });
  };

  const handleZoomDelta = (delta: number) => {
    setState((prev) => ({
      ...prev,
      zoom: Math.min(300, Math.max(50, prev.zoom + delta)),
    }));
  };

  const handlePinchStart = (e: TouchEvent<HTMLElement>) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = {
        initialDist: Math.hypot(dx, dy),
        initialZoom: zoomRef.current,
      };
    }
  };

  const handlePinchMove = (e: TouchEvent<HTMLElement>) => {
    if (
      e.touches.length === 2 &&
      pinchRef.current &&
      pinchRef.current.initialDist > 0
    ) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const ratio = dist / pinchRef.current.initialDist;
      const nextZoom = Math.round(
        Math.min(300, Math.max(50, pinchRef.current.initialZoom * ratio))
      );
      setState((prev) =>
        prev.zoom === nextZoom ? prev : { ...prev, zoom: nextZoom }
      );
    }
  };

  const handlePinchEnd = () => {
    pinchRef.current = null;
  };

  const handleDeleteSheet = () => {
    setState((prev) => ({
      ...createInitialStoreState(),
      zoom: prev.zoom,
    }));
    setSaveFeedback(null);
    try {
      localStorage.removeItem(STORE_DRAFT_KEY);
    } catch {
      // Ignore
    }
  };

  const handleSaveStoreEntry = () => {
    const recordId =
      state.activeRecordId ||
      `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const fileName = formatStoreFileName(
      state.header.buyer,
      state.header.style,
      state.header.po,
      state.header.date
    );
    const record: SavedStoreRecord = {
      id: recordId,
      fileName,
      style: state.header.style.trim(),
      po: state.header.po.trim(),
      header: { ...state.header },
      items: state.items,
      totalQty: summary.grandTotal,
      updatedAtMs: Date.now(),
    };

    setHistoryItems((prev) => {
      const without = prev.filter((r) => r.id !== record.id);
      const next = [record, ...without].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      saveStoreHistory(next);
      return next;
    });

    setState((prev) => ({ ...prev, activeRecordId: record.id }));
    setSaveFeedback(`Saved: ${fileName}`);
    window.setTimeout(() => setSaveFeedback(null), 2600);
  };

  const handleOpenHistoryRecord = (record: SavedStoreRecord) => {
    const normalized = normalizeSavedRecord(record);
    if (!normalized) return;
    setState((prev) => ({
      ...prev,
      activeRecordId: normalized.id,
      header: normalized.header,
      items: normalized.items,
    }));
    setHistoryOpen(false);
  };

  const handleDeleteHistoryRecord = (id: string) => {
    setHistoryItems((prev) => {
      const next = prev.filter((r) => r.id !== id);
      saveStoreHistory(next);
      return next;
    });
    if (state.activeRecordId === id) {
      setState((prev) => ({ ...prev, activeRecordId: '' }));
    }
  };

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return historyItems;
    return historyItems.filter(
      (r) =>
        r.style.toLowerCase().includes(q) ||
        r.po.toLowerCase().includes(q) ||
        r.header.buyer.toLowerCase().includes(q) ||
        r.header.date.toLowerCase().includes(q) ||
        r.fileName.toLowerCase().includes(q)
    );
  }, [historyItems, searchQuery]);

  const scale = state.zoom / 100;

  return (
    <div className="min-h-screen bg-sky-100/70 text-slate-900">
      {/* Green Header Bar with White Text */}
      <header className="no-print sticky top-0 z-20 bg-green-700 text-white border-b-2 border-green-900 px-3 sm:px-5 py-2.5 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-green-800 hover:bg-green-900 border border-green-500 rounded-md transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>
            <h1 className="text-sm sm:text-base font-extrabold tracking-wide text-white">
              STORE LIST — ONE FILE ENTRY
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-green-800 hover:bg-green-900 border border-green-500 rounded-md transition-colors whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5" />
              History ({historyItems.length})
            </button>

            <button
              type="button"
              onClick={handleDeleteSheet}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 border border-red-400 rounded-md transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-green-900 bg-white hover:bg-green-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / PDF
            </button>
          </div>
        </div>

        {saveFeedback && (
          <div className="max-w-6xl mx-auto mt-2">
            <div className="flex items-center gap-1.5 px-3 py-1.5 bg-green-900/70 border border-green-400 rounded text-xs font-bold text-white">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{saveFeedback}</span>
            </div>
          </div>
        )}
      </header>

      <main
        className="print-container w-full overflow-auto pb-24 py-4 sm:py-6 px-2 sm:px-4"
        style={{ touchAction: 'pan-x pan-y pinch-zoom' }}
        onTouchStart={handlePinchStart}
        onTouchMove={handlePinchMove}
        onTouchEnd={handlePinchEnd}
      >
        {/* Top-Right + / - Zoom Controls Above Sheet */}
        <div className="no-print max-w-[210mm] mx-auto flex items-center justify-between gap-2 mb-2">
          <div className="text-xs font-bold text-green-900">
            Active Items: {summary.activeCount} / {PACKING_STORE_ITEMS.length}
          </div>

          <div className="inline-flex items-center gap-1 bg-white border-2 border-green-600 rounded-md px-2 py-1 shadow-xs">
            <span className="text-[11px] font-extrabold text-green-800 mr-1 whitespace-nowrap">
              ZOOM
            </span>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => handleZoomDelta(-10)}
              disabled={state.zoom <= 50}
              className="w-7 h-7 inline-flex items-center justify-center rounded bg-green-50 border border-green-300 text-green-900 hover:bg-green-100 disabled:opacity-40"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setState((p) => ({ ...p, zoom: 100 }))}
              className="min-w-[44px] text-center text-xs font-extrabold font-mono-tabular text-green-950 px-1"
            >
              {state.zoom}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => handleZoomDelta(10)}
              disabled={state.zoom >= 300}
              className="w-7 h-7 inline-flex items-center justify-center rounded bg-green-50 border border-green-300 text-green-900 hover:bg-green-100 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          className="zoom-wrapper mx-auto relative"
          style={{
            width: `${sheetSize.width * scale}px`,
            height: `${sheetSize.height * scale}px`,
            touchAction: 'pan-x pan-y pinch-zoom',
          }}
        >
          <div
            ref={sheetRef}
            style={{
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            className="a4-sheet shadow-md border border-slate-300"
          >
            {/* Top Centered Green Title */}
            <div className="flex justify-center mb-[3mm]">
              <div className="bg-[#15803D] text-white border border-black px-8 py-[1.4mm] text-center">
                <span className="text-[13px] font-extrabold tracking-[0.12em] leading-none block">
                  PACKING STORE LIST
                </span>
              </div>
            </div>

            {/* ONE-TIME TOP HEADER: BUYER, STYLE, PO, COLOR, DATE, STORE INCHARGE */}
            <table className="ruler-table mb-[3.5mm]">
              <colgroup>
                <col className="w-1/2" />
                <col className="w-1/2" />
              </colgroup>
              <tbody>
                <tr className="bg-[#ECFDF5]" style={{ height: '6.6mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">BUYER :</span>
                      <input
                        type="text"
                        aria-label="Buyer"
                        value={state.header.buyer}
                        onChange={(e) => updateHeader('buyer', e.target.value)}
                        className={`w-full border-b border-black/75 outline-none text-[10px] font-semibold text-black px-1 py-[1px] transition-colors ${
                          state.header.buyer.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                        }`}
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">DATE :</span>
                      <input
                        type="text"
                        aria-label="Date"
                        value={state.header.date}
                        onChange={(e) => updateHeader('date', e.target.value)}
                        className={`w-full border-b border-black/75 outline-none text-[10px] font-semibold text-black px-1 py-[1px] transition-colors ${
                          state.header.date.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                        }`}
                      />
                    </div>
                  </td>
                </tr>

                <tr className="bg-[#ECFDF5]" style={{ height: '6.6mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">STYLE :</span>
                      <input
                        type="text"
                        aria-label="Style"
                        value={state.header.style}
                        onChange={(e) => updateHeader('style', e.target.value)}
                        className={`w-full border-b border-black/75 outline-none text-[10px] font-semibold text-black px-1 py-[1px] transition-colors ${
                          state.header.style.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                        }`}
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">PO :</span>
                      <input
                        type="text"
                        aria-label="PO"
                        value={state.header.po}
                        onChange={(e) => updateHeader('po', e.target.value)}
                        className={`w-full border-b border-black/75 outline-none text-[10px] font-semibold text-black px-1 py-[1px] transition-colors ${
                          state.header.po.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                        }`}
                      />
                    </div>
                  </td>
                </tr>

                <tr className="bg-[#ECFDF5]" style={{ height: '6.6mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">COLOR :</span>
                      <input
                        type="text"
                        aria-label="Color"
                        value={state.header.color}
                        onChange={(e) => updateHeader('color', e.target.value)}
                        className={`w-full border-b border-black/75 outline-none text-[10px] font-semibold text-black px-1 py-[1px] transition-colors ${
                          state.header.color.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                        }`}
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">
                        INCHARGE :
                      </span>
                      <input
                        type="text"
                        aria-label="Store Incharge"
                        value={state.header.storeIncharge}
                        onChange={(e) =>
                          updateHeader('storeIncharge', e.target.value)
                        }
                        className={`w-full border-b border-black/75 outline-none text-[10px] font-semibold text-black px-1 py-[1px] transition-colors ${
                          state.header.storeIncharge.trim() === ''
                            ? 'bg-[#FEF9C3]'
                            : 'bg-white'
                        }`}
                      />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* SECTION A: SIZE-WISE ITEMS (7 ITEMS) */}
            <div className="bg-[#15803D] text-white border border-black px-2.5 py-[1mm] mb-[2mm] text-[10px] font-extrabold tracking-wider">
              A. SIZE-WISE ITEMS (S / M / L / XL / XXL + AUTO TOTAL)
            </div>

            <div className="space-y-[2.2mm] mb-[3.5mm]">
              {sizeWiseItems.map((cfg, itemIdx) => {
                const entry = state.items[cfg.id];
                const notNeeded = Boolean(entry?.notNeeded);
                const rows = entry?.sizeRows ?? [createEmptySizeRow(cfg.defaultUnit)];
                const itemTotal = getItemEntryTotal(cfg, entry);

                if (notNeeded) {
                  return (
                    <div
                      key={cfg.id}
                      className="no-print flex items-center justify-between gap-2 px-2.5 py-1.5 bg-slate-100 border border-dashed border-slate-400 text-slate-500"
                    >
                      <span className="text-[10px] font-bold line-through">
                        {itemIdx + 1}. {cfg.name}
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-[10px] font-bold text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={true}
                          onChange={() => toggleNotNeeded(cfg.id)}
                          className="w-3.5 h-3.5 accent-red-600 cursor-pointer"
                        />
                        LAGBE NA / NOT NEEDED
                      </label>
                    </div>
                  );
                }

                return (
                  <div key={cfg.id} className="print-item-block">
                    {/* Item Header Bar */}
                    <div className="flex items-center justify-between gap-2 bg-[#DCFCE7] border border-b-0 border-black px-2 py-[0.8mm]">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-extrabold text-black">
                          {itemIdx + 1}. {cfg.name}
                        </span>
                        <div className="no-print inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => addSizeRow(cfg.id, cfg.defaultUnit)}
                            disabled={rows.length >= 10}
                            className="px-1.5 py-[1px] text-[9px] font-bold bg-white border border-green-700 text-green-900 rounded hover:bg-green-50 disabled:opacity-40"
                          >
                            + Row
                          </button>
                          {rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeSizeRow(cfg.id, rows.length - 1)}
                              className="px-1.5 py-[1px] text-[9px] font-bold bg-white border border-red-400 text-red-700 rounded hover:bg-red-50"
                            >
                              - Row
                            </button>
                          )}
                        </div>
                      </div>

                      <label className="no-print inline-flex items-center gap-1.5 text-[9.5px] font-bold text-red-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={false}
                          onChange={() => toggleNotNeeded(cfg.id)}
                          className="w-3.5 h-3.5 accent-red-600 cursor-pointer"
                        />
                        LAGBE NA / NOT NEEDED
                      </label>
                    </div>

                    <table className="ruler-table font-mono-tabular">
                      <colgroup>
                        <col style={{ width: '20%' }} />
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '14%' }} />
                        <col style={{ width: '11%' }} />
                      </colgroup>
                      <thead>
                        <tr style={{ height: '5.5mm' }}>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            COLOR / SPEC
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            S
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            M
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            L
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            XL
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            XXL
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            TOTAL
                          </th>
                          <th className="bg-[#15803D] text-white text-center text-[8.5px] font-extrabold px-0.5">
                            UNIT
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row, rIdx) => {
                          const rowTotal = getSizeRowTotal(row);
                          const fields: Array<{
                            key: keyof StoreSizeRow;
                            val: string;
                          }> = [
                            { key: 'spec', val: row.spec },
                            { key: 's', val: row.s },
                            { key: 'm', val: row.m },
                            { key: 'l', val: row.l },
                            { key: 'xl', val: row.xl },
                            { key: 'xxl', val: row.xxl },
                          ];
                          return (
                            <tr key={rIdx} style={{ height: '6.2mm' }}>
                              {fields.map((f) => {
                                const empty = f.val.trim() === '';
                                return (
                                  <td key={f.key} className="p-0 align-middle">
                                    <input
                                      type="text"
                                      aria-label={`${cfg.name} row ${rIdx + 1} ${f.key}`}
                                      value={f.val}
                                      onChange={(e) =>
                                        updateSizeCell(
                                          cfg.id,
                                          rIdx,
                                          f.key,
                                          e.target.value
                                        )
                                      }
                                      style={{ height: '6.2mm' }}
                                      className={`w-full block text-center text-[9.5px] font-medium text-black outline-none px-0.5 ${
                                        empty ? 'bg-[#FEF9C3]' : 'bg-white'
                                      }`}
                                    />
                                  </td>
                                );
                              })}
                              <td className="p-0 align-middle bg-white">
                                <div className="text-center text-[9.5px] font-extrabold text-black px-0.5 leading-[6.2mm]">
                                  {rowTotal !== null ? formatNum(rowTotal) : ''}
                                </div>
                              </td>
                              <td className="p-0 align-middle">
                                <input
                                  type="text"
                                  aria-label={`${cfg.name} row ${rIdx + 1} unit`}
                                  value={row.unit}
                                  onChange={(e) =>
                                    updateSizeCell(
                                      cfg.id,
                                      rIdx,
                                      'unit',
                                      e.target.value
                                    )
                                  }
                                  style={{ height: '6.2mm' }}
                                  className={`w-full block text-center text-[9px] font-semibold text-black outline-none px-0.5 ${
                                    row.unit.trim() === ''
                                      ? 'bg-[#FEF9C3]'
                                      : 'bg-white'
                                  }`}
                                />
                              </td>
                            </tr>
                          );
                        })}

                        {rows.length > 1 && (
                          <tr className="bg-[#FEF08A]" style={{ height: '6mm' }}>
                            <td className="text-center text-[9.5px] font-extrabold text-black">
                              SUBTOTAL
                            </td>
                            {SIZE_KEYS.map((sk) => {
                              let sSum = 0;
                              let has = false;
                              for (const r of rows) {
                                const n = parseCleanNumber(r[sk]);
                                if (n !== null) {
                                  has = true;
                                  sSum += n;
                                }
                              }
                              return (
                                <td
                                  key={sk}
                                  className="text-center text-[9.5px] font-extrabold text-black"
                                >
                                  {has ? formatNum(sSum) : ''}
                                </td>
                              );
                            })}
                            <td className="text-center text-[10px] font-extrabold text-black">
                              {itemTotal > 0 ? formatNum(itemTotal) : ''}
                            </td>
                            <td className="text-center text-[9px] font-bold text-black">
                              {rows[0]?.unit ?? cfg.defaultUnit}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </div>

            {/* SECTION B: TOTAL-ONLY ITEMS (6 ITEMS — NO SIZES, ONLY TOTAL QTY + UNIT) */}
            <div className="bg-[#1D4ED8] text-white border border-black px-2.5 py-[1mm] mb-[2mm] text-[10px] font-extrabold tracking-wider print-item-block">
              B. TOTAL-ONLY ITEMS (NO SIZE TABLE — TOTAL QTY + UNIT)
            </div>

            <table className="ruler-table font-mono-tabular mb-[3.5mm] print-item-block">
              <colgroup>
                <col style={{ width: '40%' }} />
                <col style={{ width: '24%' }} />
                <col style={{ width: '16%' }} />
                <col className="no-print" style={{ width: '20%' }} />
              </colgroup>
              <thead>
                <tr style={{ height: '6mm' }}>
                  <th className="bg-[#15803D] text-white text-left px-2 text-[9px] font-extrabold">
                    ITEM NAME
                  </th>
                  <th className="bg-[#15803D] text-white text-center px-1 text-[9px] font-extrabold">
                    TOTAL QTY
                  </th>
                  <th className="bg-[#15803D] text-white text-center px-1 text-[9px] font-extrabold">
                    UNIT
                  </th>
                  <th className="no-print bg-[#15803D] text-white text-center px-1 text-[8.5px] font-extrabold">
                    NOT NEEDED
                  </th>
                </tr>
              </thead>
              <tbody>
                {totalOnlyItems.map((cfg, idx) => {
                  const entry = state.items[cfg.id];
                  const notNeeded = Boolean(entry?.notNeeded);
                  const qtyVal = entry?.totalQty ?? '';
                  const unitVal = entry?.unit ?? cfg.defaultUnit;

                  if (notNeeded) {
                    return (
                      <tr
                        key={cfg.id}
                        className="no-print bg-slate-100 text-slate-500"
                        style={{ height: '6.4mm' }}
                      >
                        <td
                          colSpan={3}
                          className="px-2 text-[9.5px] font-bold line-through"
                        >
                          {sizeWiseItems.length + idx + 1}. {cfg.name} (NOT NEEDED)
                        </td>
                        <td className="text-center px-1">
                          <label className="inline-flex items-center gap-1 text-[9px] font-bold text-slate-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={true}
                              onChange={() => toggleNotNeeded(cfg.id)}
                              className="w-3.5 h-3.5 accent-red-600 cursor-pointer"
                            />
                            LAGBE NA
                          </label>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={cfg.id} className="bg-white" style={{ height: '6.8mm' }}>
                      <td className="px-2 align-middle text-[9.5px] font-extrabold text-black">
                        <div>
                          {sizeWiseItems.length + idx + 1}. {cfg.name}
                        </div>
                        {cfg.qtyLabel && (
                          <div className="text-[8px] font-semibold text-slate-500 leading-tight">
                            {cfg.qtyLabel}
                          </div>
                        )}
                      </td>
                      <td className="p-0 align-middle">
                        <input
                          type="text"
                          aria-label={`${cfg.name} total quantity`}
                          placeholder={cfg.qtyLabel ?? 'Total Qty'}
                          value={qtyVal}
                          onChange={(e) =>
                            updateTotalItemField(cfg.id, 'totalQty', e.target.value)
                          }
                          style={{ height: '6.8mm' }}
                          className={`w-full block text-center text-[10px] font-bold text-black outline-none px-1 ${
                            qtyVal.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                          }`}
                        />
                      </td>
                      <td className="p-0 align-middle">
                        <input
                          type="text"
                          aria-label={`${cfg.name} unit`}
                          value={unitVal}
                          onChange={(e) =>
                            updateTotalItemField(cfg.id, 'unit', e.target.value)
                          }
                          style={{ height: '6.8mm' }}
                          className={`w-full block text-center text-[9.5px] font-semibold text-black outline-none px-1 ${
                            unitVal.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                          }`}
                        />
                      </td>
                      <td className="no-print text-center align-middle px-1">
                        <label className="inline-flex items-center gap-1 text-[8.5px] font-bold text-red-700 cursor-pointer select-none whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={false}
                            onChange={() => toggleNotNeeded(cfg.id)}
                            className="w-3.5 h-3.5 accent-red-600 cursor-pointer"
                          />
                          LAGBE NA
                        </label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* GRAND TOTAL SUMMARY ROW (YELLOW, BLACK BOLD, BIG FONT) */}
            <table className="ruler-table font-mono-tabular print-item-block">
              <tbody>
                <tr className="bg-[#FDE047]" style={{ height: '8.8mm' }}>
                  <td className="px-3 text-[11px] font-extrabold text-black w-1/2">
                    ACTIVE ITEMS: {summary.activeCount} / {PACKING_STORE_ITEMS.length}
                  </td>
                  <td className="px-3 text-right text-[11.5px] font-extrabold text-black w-1/2">
                    GRAND TOTAL QTY: {formatNum(summary.grandTotal)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Always-Visible Big Orange Bottom SAVE Bar (Screen Only) */}
      <div className="no-print fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-xs border-t-2 border-green-200 px-4 py-2.5 shadow-lg">
        <div className="max-w-6xl mx-auto flex items-center justify-center">
          <button
            type="button"
            onClick={handleSaveStoreEntry}
            className="w-full sm:w-auto min-w-[220px] inline-flex items-center justify-center gap-2 px-8 py-3 text-sm sm:text-base font-extrabold tracking-wider text-white bg-orange-500 hover:bg-orange-600 rounded-lg shadow-md transition-colors cursor-pointer"
          >
            {saveFeedback ? (
              <Check className="w-5 h-5" />
            ) : (
              <Save className="w-5 h-5" />
            )}
            {saveFeedback ? 'SAVED!' : 'SAVE STORE ENTRY'}
          </button>
        </div>
      </div>

      {historyOpen && (
        <StoreHistoryModal
          items={filteredHistory}
          totalCount={historyItems.length}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onOpen={handleOpenHistoryRecord}
          onDelete={handleDeleteHistoryRecord}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}

function StoreHistoryModal({
  items,
  totalCount,
  searchQuery,
  onSearchChange,
  onOpen,
  onDelete,
  onClose,
}: {
  items: SavedStoreRecord[];
  totalCount: number;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onOpen: (record: SavedStoreRecord) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      className="no-print fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Packing Store History (One File / Entry)
            </h2>
            <p className="text-xs text-slate-500">
              {totalCount} saved {totalCount === 1 ? 'file' : 'files'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close history"
            onClick={onClose}
            className="w-8 h-8 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search by Buyer, Style, PO, or Date..."
              className="w-full pl-9 pr-8 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md outline-none focus:border-green-600"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => onSearchChange('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {items.length === 0 ? (
            <div className="text-center py-10 text-xs text-slate-500">
              {totalCount === 0
                ? 'No saved store files yet.'
                : `No files match "${searchQuery}".`}
            </div>
          ) : (
            items.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between gap-3 p-3 rounded-md border border-slate-200 bg-white hover:border-slate-300"
              >
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">
                    {rec.fileName}
                  </div>
                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                    <span>Buyer: {rec.header.buyer || '-'}</span>
                    <span aria-hidden="true">·</span>
                    <span>Total Qty: {formatNum(getStoreRecordTotalQty(rec))}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {rec.header.date ||
                        new Date(rec.updatedAtMs).toLocaleDateString()}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpen(rec)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-green-600 hover:bg-green-700 rounded transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Open
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${rec.fileName}`}
                    onClick={() => onDelete(rec.id)}
                    className="inline-flex items-center justify-center w-8 h-8 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded border border-slate-200"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
