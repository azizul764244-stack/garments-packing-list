import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, TouchEvent } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Ban,
  Camera,
  Check,
  ClipboardList,
  Cloud,
  Crown,
  ExternalLink,
  FileText,
  FolderOpen,
  Gift,
  History,
  Image as ImageIcon,
  Loader2,
  LogIn,
  LogOut,
  Minus,
  Plus,
  Printer,
  Save,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wallet,
  Warehouse,
  X,
} from 'lucide-react';
import StoreListPage from './StoreListPage';
import type { SavedStoreRecord } from './StoreListPage';
import HiddenAdminPanel, { SecretPasswordModal } from './HiddenAdminPanel';
import SubscriptionPage from './SubscriptionPage';
import { usePWAInstall } from './usePWAInstall';
import {
  auth,
  claimReferralCode,
  deleteDraftFromCloud,
  deleteHistoryRecordFromCloud,
  ensureUserProfile,
  formatRecordFileName,
  getRemainingDays,
  isUserAccessActive,
  loadCachedAppSettings,
  loadCachedUserProfile,
  loadDraftFromCloud,
  loadUserHistoryFromCloud,
  saveDraftToCloud,
  savePackingListToCloud,
  signInWithGoogle,
  signOutUser,
  subscribeAppSettings,
  subscribeMyPaymentRequests,
  subscribeMyUserProfile,
} from './firebase';
import type {
  AppSettingsConfig,
  ColumnDefRecord,
  PackingListDataPayload,
  PaymentRequestRecord,
  SavedPackingList,
  UserProfileRecord,
} from './firebase';

const DEFAULT_SIZES = ['S', 'M', 'L', 'XL', 'XXL'];

const SIZE_HEADER_COLORS = [
  '#86EFAC',
  '#2DD4BF',
  '#60A5FA',
  '#A78BFA',
  '#F472B6',
  '#FBBF24',
  '#34D399',
  '#38BDF8',
  '#FB7185',
  '#A3E635',
];

const EXTRA_COLUMN_COLORS = [
  '#FBBF24',
  '#34D399',
  '#38BDF8',
  '#F472B6',
  '#A3E635',
  '#FB7185',
  '#818CF8',
  '#2DD4BF',
  '#FDBA74',
];

function buildColumnsForSizes(sizes: string[]): ColumnDefRecord[] {
  const prefix: ColumnDefRecord[] = [
    { id: 'color', label: 'COLOR', headerBg: '#FB923C' },
    { id: 'gw', label: 'G.W', headerBg: '#4ADE80' },
    { id: 'nw', label: 'N.W', headerBg: '#C084FC' },
    { id: 'ctnNo', label: 'CTN NO', headerBg: '#EAB308' },
    { id: 'ctn', label: 'CTN', headerBg: '#FEF08A' },
  ];

  const sizeCols: ColumnDefRecord[] = sizes.map((sz, idx) => ({
    id: `size_${idx}`,
    label: sz,
    headerBg: SIZE_HEADER_COLORS[idx % SIZE_HEADER_COLORS.length],
    isSize: true,
    editableHeader: true,
  }));

  const suffix: ColumnDefRecord[] = [
    { id: 'total', label: 'TOTAL', headerBg: '#F87171' },
  ];

  return [...prefix, ...sizeCols, ...suffix];
}

const NON_SUM_COLUMN_IDS = new Set(['color', 'ctnNo']);
const MIN_ZOOM = 50;
const MAX_ZOOM = 300;
const ZOOM_STEP = 10;
const MIN_ROWS = 1;
const MAX_ROWS = 50;
const MIN_COLS = 2;
const MAX_COLS = 20;

type PackingRow = Record<string, string>;

interface HeaderInfo {
  buyer: string;
  order: string;
  style: string;
  shipQty: string;
  po: string;
  color: string;
}

interface SizeQtyBoxData {
  qty: string[];
  ctn: string[];
}

interface SheetState {
  activeRecordId: string;
  zoom: number;
  sizes: string[];
  columns: ColumnDefRecord[];
  rowCount: number;
  header: HeaderInfo;
  sizeQty: SizeQtyBoxData;
  rows: PackingRow[];
  totalRow: PackingRow;
  totalDashRow: PackingRow;
  localUpdatedAtMs: number;
}

interface UploadedItem {
  id: string;
  name: string;
  mimeType: string;
  base64Data: string;
  isPdf: boolean;
  previewUrl: string | null;
}

interface ParsedPackingListResponse {
  header?: {
    buyer?: string;
    style?: string;
    po?: string;
    order?: string;
    shipQty?: string;
    color?: string;
  };
  sizes?: string[];
  sizeSummary?: {
    qtyBySize?: string[];
    ctnBySize?: string[];
  };
  rows?: Array<{
    color?: string;
    gw?: string;
    nw?: string;
    ctnNo?: string;
    ctn?: string;
    sizeQuantities?: string[];
    total?: string;
  }>;
  totalRow?: {
    gw?: string;
    nw?: string;
    ctn?: string;
    sizeQuantities?: string[];
    total?: string;
  };
  error?: string;
}

const DRAFT_STORAGE_KEY = 'a4-packing-list-draft-v4';
const HISTORY_STORAGE_KEY = 'a4-packing-list-history-v4';
const PENDING_REF_CODE_KEY = 'gsw_pending_refer_code_v1';

const createEmptyRow = (columns: ColumnDefRecord[]): PackingRow => {
  const row: PackingRow = {};
  for (const col of columns) {
    row[col.id] = '';
  }
  return row;
};

const createInitialState = (rowCount = 15, blankSizeSummary = false): SheetState => {
  const sizes = [...DEFAULT_SIZES];
  const columns = buildColumnsForSizes(sizes);
  return {
    activeRecordId: '',
    zoom: 100,
    sizes,
    columns,
    rowCount,
    header: {
      buyer: '',
      order: '',
      style: '',
      shipQty: '',
      po: '',
      color: '',
    },
    sizeQty: {
      qty: blankSizeSummary ? ['', '', '', '', ''] : ['100', '200', '300', '400', '500'],
      ctn: blankSizeSummary ? ['', '', '', '', ''] : ['10', '20', '30', '40', '50'],
    },
    rows: Array.from({ length: rowCount }, () => createEmptyRow(columns)),
    totalRow: createEmptyRow(columns),
    totalDashRow: createEmptyRow(columns),
    localUpdatedAtMs: 0,
  };
};

function formatSum(val: number): string {
  if (Number.isInteger(val)) return String(val);
  return val.toFixed(2).replace(/\.?0+$/, '');
}

function readFileAsBase64(file: File): Promise<{ mimeType: string; base64Data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      const base64Data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      const inferredMime = file.name.toLowerCase().endsWith('.pdf')
        ? 'application/pdf'
        : file.type || 'image/jpeg';
      resolve({ mimeType: inferredMime, base64Data });
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function buildPayloadFromState(s: SheetState): PackingListDataPayload {
  return {
    style: s.header.style,
    po: s.header.po,
    buyer: s.header.buyer,
    order: s.header.order,
    shipQty: s.header.shipQty,
    color: s.header.color,
    rowCount: s.rowCount,
    sizes: s.sizes,
    sizeQtyValues: s.sizeQty.qty,
    sizeCtnValues: s.sizeQty.ctn,
    columns: s.columns,
    rows: s.rows,
    totalRow: s.totalRow,
    totalDashRow: s.totalDashRow,
  };
}

function loadLocalHistory(): SavedPackingList[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedPackingList[]) : [];
  } catch {
    return [];
  }
}

function saveLocalHistory(list: SavedPackingList[]) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore quota errors
  }
}

function hasUserEdits(s: SheetState): boolean {
  if (
    s.header.buyer ||
    s.header.style ||
    s.header.po ||
    s.header.order ||
    s.header.shipQty ||
    s.header.color
  ) {
    return true;
  }
  return s.rows.some((row) =>
    Object.values(row).some((val) => val.trim() !== '')
  );
}

export default function App() {
  const [state, setState] = useState<SheetState>(() => {
    try {
      const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<SheetState>;
        if (
          parsed &&
          Array.isArray(parsed.rows) &&
          Array.isArray(parsed.columns) &&
          Array.isArray(parsed.sizes) &&
          parsed.columns.length >= MIN_COLS &&
          parsed.header &&
          parsed.sizeQty
        ) {
          return {
            ...createInitialState(parsed.rows.length || 15),
            ...parsed,
            zoom:
              typeof parsed.zoom === 'number'
                ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, parsed.zoom))
                : 100,
          };
        }
      }
    } catch {
      // Ignore invalid local storage
    }
    return createInitialState(15);
  });

  const [activePage, setActivePage] = useState<
    'home' | 'packing-list' | 'store-list' | 'admin-panel' | 'subscription'
  >('home');
  const [subTab, setSubTab] = useState<'payment' | 'refer'>('payment');
  const [showSecretLogin, setShowSecretLogin] = useState(false);
  const [adminUnlocked, setAdminUnlocked] = useState(false);
  const [storeRecordToOpen, setStoreRecordToOpen] =
    useState<SavedStoreRecord | null>(null);
  const secretTapTimesRef = useRef<number[]>([]);
  const {
    isInstalled,
    isInIframe,
    isIOS,
    isPrompting,
    standaloneInstallUrl,
    showFirstTimePopup,
    showInstallFallbackModal,
    dismissPopup,
    closeFallbackModal,
    triggerInstall,
  } = usePWAInstall();

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileRecord | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettingsConfig>(loadCachedAppSettings);
  const [myPayments, setMyPayments] = useState<PaymentRequestRecord[]>([]);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const [historyItems, setHistoryItems] = useState<SavedPackingList[]>(loadLocalHistory);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [sheetSize, setSheetSize] = useState<{ width: number; height: number }>({
    width: 794,
    height: 1123,
  });

  const [uploads, setUploads] = useState<UploadedItem[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<UploadedItem | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const uploadsRef = useRef<UploadedItem[]>([]);
  uploadsRef.current = uploads;
  const stateRef = useRef<SheetState>(state);
  stateRef.current = state;
  const pinchRef = useRef<{ initialDist: number; initialZoom: number } | null>(null);

  useEffect(() => {
    return () => {
      for (const item of uploadsRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  // Capture ?ref=CODE from URL if user opened a referral link
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const refParam = params.get('ref')?.trim().toUpperCase();
    if (refParam && /^[A-Z0-9]{6,16}$/.test(refParam)) {
      try {
        localStorage.setItem(PENDING_REF_CODE_KEY, refParam);
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  // Auth listener + User Profile + Cloud Sync for History & Draft
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthUser(user);
      setAuthReady(true);

      if (!user) {
        setUserProfile(null);
        setMyPayments([]);
        setAdminUnlocked(false);
        return;
      }

      // Immediately hydrate cached profile for offline readiness
      const cachedProfile = loadCachedUserProfile(user.uid);
      if (cachedProfile) {
        setUserProfile(cachedProfile);
      }

      try {
        const profile = await ensureUserProfile(user);
        setUserProfile(profile);

        // Apply pending ?ref=CODE once on first login if not yet referred
        try {
          const pendingRef = localStorage.getItem(PENDING_REF_CODE_KEY);
          if (pendingRef && !profile.referredByUid) {
            localStorage.removeItem(PENDING_REF_CODE_KEY);
            await claimReferralCode(user.uid, pendingRef).catch(() => {});
          } else if (pendingRef && profile.referredByUid) {
            localStorage.removeItem(PENDING_REF_CODE_KEY);
          }
        } catch {
          // Ignore referral error
        }
      } catch (err) {
        console.warn('Profile sync warning:', err);
      }

      try {
        // 1. Load cloud history and merge any unsynced local records
        const cloudList = await loadUserHistoryFromCloud(user.uid);
        const localList = loadLocalHistory();
        const cloudIds = new Set(cloudList.map((r) => r.id));
        const unsyncedLocals = localList.filter((r) => !cloudIds.has(r.id));

        const syncedExtras: SavedPackingList[] = [];
        for (const item of unsyncedLocals) {
          const saved = await savePackingListToCloud(user.uid, item.id, item, false);
          syncedExtras.push(saved);
        }

        const merged = [...syncedExtras, ...cloudList].sort(
          (a, b) => b.updatedAtMs - a.updatedAtMs
        );
        setHistoryItems(merged);
        saveLocalHistory(merged);

        // 2. Restore cloud draft only if local sheet has no newer edits
        const cloudDraft = await loadDraftFromCloud(user.uid);
        const currentLocal = stateRef.current;
        if (
          cloudDraft &&
          (!hasUserEdits(currentLocal) ||
            cloudDraft.updatedAtMs > currentLocal.localUpdatedAtMs)
        ) {
          setState({
            activeRecordId: cloudDraft.activeRecordId,
            zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cloudDraft.zoom || 100)),
            sizes: cloudDraft.sizes,
            columns:
              cloudDraft.columns.length >= MIN_COLS
                ? cloudDraft.columns
                : buildColumnsForSizes(cloudDraft.sizes),
            rowCount: cloudDraft.rowCount,
            header: {
              buyer: cloudDraft.buyer,
              style: cloudDraft.style,
              po: cloudDraft.po,
              order: cloudDraft.order,
              shipQty: cloudDraft.shipQty,
              color: cloudDraft.color,
            },
            sizeQty: {
              qty: cloudDraft.sizeQtyValues,
              ctn: cloudDraft.sizeCtnValues,
            },
            rows: cloudDraft.rows,
            totalRow: cloudDraft.totalRow,
            totalDashRow: cloudDraft.totalDashRow,
            localUpdatedAtMs: cloudDraft.updatedAtMs,
          });
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Could not sync cloud history.';
        setHistoryError(msg);
      }
    });

    return unsub;
  }, []);

  // Live subscriptions for user profile, app settings, and user payment requests
  useEffect(() => {
    if (!authReady || !authUser) return;
    const unsubProfile = subscribeMyUserProfile(authUser.uid, (prof) => {
      if (prof) setUserProfile(prof);
    });
    const unsubSettings = subscribeAppSettings((cfg) => {
      setAppSettings(cfg);
    });
    const unsubPayments = subscribeMyPaymentRequests(authUser.uid, (reqs) => {
      setMyPayments(reqs);
    });
    return () => {
      unsubProfile();
      unsubSettings();
      unsubPayments();
    };
  }, [authReady, authUser]);

  // Instant local auto-save on every edit
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }, [state]);

  // Debounced cloud draft auto-save when signed in (never writes on every keystroke)
  useEffect(() => {
    if (!authReady || !authUser || state.localUpdatedAtMs === 0) return;

    const timer = window.setTimeout(() => {
      const payload = buildPayloadFromState(stateRef.current);
      saveDraftToCloud(
        authUser.uid,
        stateRef.current.activeRecordId,
        stateRef.current.zoom,
        payload
      ).catch((err) => {
        console.error('Draft auto-save error:', err);
      });
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [state, authReady, authUser]);

  // Track A4 sheet pixel dimensions for Zoom wrapper
  useEffect(() => {
    const el = sheetRef.current;
    if (!el) return;

    const updateDimensions = () => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) {
        setSheetSize({
          width: el.offsetWidth,
          height: el.offsetHeight,
        });
      }
    };

    updateDimensions();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateDimensions);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, [
    state.rowCount,
    state.columns.length,
    state.sizes.length,
    uploads.length,
    isParsing,
    parseError,
  ]);

  // ALWAYS AUTO-CALCULATE row TOTAL from size columns
  const computedRows = useMemo(() => {
    const hasTotalCol = state.columns.some((c) => c.id === 'total');
    if (!hasTotalCol) return state.rows;

    const activeSizeCols = state.columns.filter((c) => c.isSize);
    if (activeSizeCols.length === 0) return state.rows;

    return state.rows.map((row) => {
      let hasAnySize = false;
      let sum = 0;
      for (const col of activeSizeCols) {
        const raw = (row[col.id] ?? '').trim();
        if (raw !== '') {
          const num = Number(raw);
          if (!Number.isNaN(num)) {
            hasAnySize = true;
            sum += num;
          }
        }
      }
      if (!hasAnySize) return row;
      return {
        ...row,
        total: formatSum(sum),
      };
    });
  }, [state.rows, state.columns]);

  // ALWAYS AUTO-CALCULATE bottom TOTAL row from column values
  const computedTotalRow = useMemo(() => {
    const next = { ...state.totalRow };
    for (const col of state.columns) {
      if (NON_SUM_COLUMN_IDS.has(col.id)) continue;
      let hasVal = false;
      let sum = 0;
      for (const row of computedRows) {
        const raw = (row[col.id] ?? '').trim();
        if (raw !== '') {
          const num = Number(raw);
          if (!Number.isNaN(num)) {
            hasVal = true;
            sum += num;
          }
        }
      }
      if (hasVal) {
        next[col.id] = formatSum(sum);
      }
    }
    return next;
  }, [computedRows, state.columns, state.totalRow]);

  const applyParsedPackingList = (data: ParsedPackingListResponse) => {
    const extractedSizes = Array.isArray(data.sizes)
      ? data.sizes.map((s) => String(s ?? '').trim()).filter(Boolean)
      : [];

    const nextSizes =
      extractedSizes.length > 0 ? extractedSizes : [...DEFAULT_SIZES];
    const nextColumns = buildColumnsForSizes(nextSizes);

    const extractedRows = Array.isArray(data.rows) ? data.rows : [];

    // Populate SIZE - QTY box using explicit summary, totalRow, or summed extracted rows
    const qtyBySize = nextSizes.map((_, sIdx) => {
      const explicit = String(
        data.sizeSummary?.qtyBySize?.[sIdx] ?? ''
      ).trim();
      if (explicit) return explicit;

      const fromTotalRow = String(
        data.totalRow?.sizeQuantities?.[sIdx] ?? ''
      ).trim();
      if (fromTotalRow) return fromTotalRow;

      let sum = 0;
      let hasAny = false;
      for (const r of extractedRows) {
        const v = String(r.sizeQuantities?.[sIdx] ?? '').trim();
        if (v !== '' && !Number.isNaN(Number(v))) {
          hasAny = true;
          sum += Number(v);
        }
      }
      return hasAny ? formatSum(sum) : '';
    });

    const ctnBySize = nextSizes.map((_, sIdx) =>
      String(data.sizeSummary?.ctnBySize?.[sIdx] ?? '').trim()
    );

    const sumQtyValues = (): string => {
      let sum = 0;
      let hasAny = false;
      for (const v of qtyBySize) {
        if (v !== '' && !Number.isNaN(Number(v))) {
          hasAny = true;
          sum += Number(v);
        }
      }
      return hasAny ? formatSum(sum) : '';
    };

    const nextHeader: HeaderInfo = {
      buyer: String(data.header?.buyer ?? '').trim(),
      style: String(data.header?.style ?? '').trim(),
      po: String(data.header?.po ?? '').trim(),
      order: String(data.header?.order ?? '').trim(),
      shipQty:
        String(data.header?.shipQty ?? '').trim() ||
        String(data.totalRow?.total ?? '').trim() ||
        sumQtyValues(),
      color: String(data.header?.color ?? '').trim(),
    };

    setState((prev) => {
      const keepRowCount = Math.min(MAX_ROWS, Math.max(MIN_ROWS, prev.rowCount || 15));
      return {
        ...prev,
        sizes: nextSizes,
        columns: nextColumns,
        rowCount: keepRowCount,
        header: nextHeader,
        sizeQty: {
          qty: qtyBySize,
          ctn: ctnBySize,
        },
        // Keep bottom big working table completely BLANK / EMPTY for manual entry
        rows: Array.from({ length: keepRowCount }, () =>
          createEmptyRow(nextColumns)
        ),
        totalRow: createEmptyRow(nextColumns),
        totalDashRow: createEmptyRow(nextColumns),
        localUpdatedAtMs: Date.now(),
      };
    });
  };

  const runAutoFill = async (itemsToParse: UploadedItem[]) => {
    if (itemsToParse.length === 0) return;
    setIsParsing(true);
    setParseError(null);

    try {
      const response = await fetch('/api/parse-packing-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: itemsToParse.map((item) => ({
            name: item.name,
            mimeType: item.mimeType,
            base64Data: item.base64Data,
          })),
        }),
      });

      const payload = (await response.json()) as ParsedPackingListResponse;
      if (!response.ok) {
        throw new Error(payload.error || 'Could not extract packing list data.');
      }

      applyParsedPackingList(payload);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Failed to read packing list.';
      setParseError(msg);
    } finally {
      setIsParsing(false);
    }
  };

  const handleFilesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const selectedFiles = Array.from(fileList);
    e.target.value = '';
    setPickerOpen(false);

    try {
      const newItems: UploadedItem[] = await Promise.all(
        selectedFiles.map(async (file, idx) => {
          const { mimeType, base64Data } = await readFileAsBase64(file);
          const isPdf = mimeType === 'application/pdf';
          const isImage = mimeType.startsWith('image/');
          return {
            id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            mimeType,
            base64Data,
            isPdf,
            previewUrl: isImage || isPdf ? URL.createObjectURL(file) : null,
          };
        })
      );

      const nextUploads = [...uploadsRef.current, ...newItems];
      setUploads(nextUploads);
      await runAutoFill(nextUploads);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Failed to read selected file.';
      setParseError(msg);
    }
  };

  const handleRemoveUpload = (id: string) => {
    setUploads((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
    setPreviewItem((curr) => (curr?.id === id ? null : curr));
  };

  const updateRowCell = (rowIndex: number, colId: string, value: string) => {
    setState((prev) => {
      const nextRows = [...prev.rows];
      nextRows[rowIndex] = { ...nextRows[rowIndex], [colId]: value };
      return { ...prev, rows: nextRows, localUpdatedAtMs: Date.now() };
    });
  };

  const updateSummaryCell = (
    target: 'totalRow' | 'totalDashRow',
    colId: string,
    value: string
  ) => {
    setState((prev) => ({
      ...prev,
      [target]: { ...prev[target], [colId]: value },
      localUpdatedAtMs: Date.now(),
    }));
  };

  const updateColumnLabel = (colId: string, label: string) => {
    setState((prev) => {
      if (colId.startsWith('size_')) {
        const idx = Number(colId.replace('size_', ''));
        if (!Number.isNaN(idx) && idx >= 0 && idx < prev.sizes.length) {
          const nextSizes = [...prev.sizes];
          nextSizes[idx] = label;
          return {
            ...prev,
            sizes: nextSizes,
            columns: prev.columns.map((c) =>
              c.id === colId ? { ...c, label } : c
            ),
            localUpdatedAtMs: Date.now(),
          };
        }
      }
      return {
        ...prev,
        columns: prev.columns.map((c) =>
          c.id === colId ? { ...c, label } : c
        ),
        localUpdatedAtMs: Date.now(),
      };
    });
  };

  const handleZoomChange = (delta: number) => {
    setState((prev) => ({
      ...prev,
      zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom + delta)),
    }));
  };

  const handleResetZoom = () => {
    setState((prev) => ({ ...prev, zoom: 100 }));
  };

  const handlePinchStart = (e: TouchEvent<HTMLElement>) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = {
        initialDist: Math.hypot(dx, dy),
        initialZoom: stateRef.current.zoom,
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
        Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinchRef.current.initialZoom * ratio))
      );
      setState((prev) =>
        prev.zoom === nextZoom ? prev : { ...prev, zoom: nextZoom }
      );
    }
  };

  const handlePinchEnd = () => {
    pinchRef.current = null;
  };

  const handleRowDelta = (delta: number) => {
    setState((prev) => {
      const nextCount = Math.min(
        MAX_ROWS,
        Math.max(MIN_ROWS, prev.rowCount + delta)
      );
      if (nextCount === prev.rowCount) return prev;
      const nextRows =
        nextCount > prev.rows.length
          ? [
              ...prev.rows,
              ...Array.from({ length: nextCount - prev.rows.length }, () =>
                createEmptyRow(prev.columns)
              ),
            ]
          : prev.rows.slice(0, nextCount);
      return {
        ...prev,
        rowCount: nextCount,
        rows: nextRows,
        localUpdatedAtMs: Date.now(),
      };
    });
  };

  const handleColDelta = (delta: number) => {
    setState((prev) => {
      const currLen = prev.columns.length;
      const nextLen = Math.min(MAX_COLS, Math.max(MIN_COLS, currLen + delta));
      if (nextLen === currLen) return prev;

      const baseCols = buildColumnsForSizes(prev.sizes);
      let nextColumns: ColumnDefRecord[];

      if (delta > 0) {
        if (currLen < baseCols.length) {
          nextColumns = [...prev.columns, { ...baseCols[currLen] }];
        } else {
          const extraIndex = currLen - baseCols.length + 1;
          const newCol: ColumnDefRecord = {
            id: `extra_${Date.now()}_${extraIndex}`,
            label: `COL ${currLen + 1}`,
            headerBg:
              EXTRA_COLUMN_COLORS[(extraIndex - 1) % EXTRA_COLUMN_COLORS.length],
            editableHeader: true,
          };
          const lastCol = prev.columns[currLen - 1];
          if (lastCol.id === 'total') {
            nextColumns = [
              ...prev.columns.slice(0, currLen - 1),
              newCol,
              lastCol,
            ];
          } else {
            nextColumns = [...prev.columns, newCol];
          }
        }
      } else {
        if (currLen > baseCols.length) {
          const lastCol = prev.columns[currLen - 1];
          if (lastCol.id === 'total') {
            nextColumns = [...prev.columns.slice(0, currLen - 2), lastCol];
          } else {
            nextColumns = prev.columns.slice(0, currLen - 1);
          }
        } else {
          nextColumns = prev.columns.slice(0, currLen - 1);
        }
      }

      const syncRow = (row: PackingRow): PackingRow => {
        const synced: PackingRow = {};
        for (const col of nextColumns) {
          synced[col.id] = row[col.id] ?? '';
        }
        return synced;
      };

      return {
        ...prev,
        columns: nextColumns,
        rows: prev.rows.map(syncRow),
        totalRow: syncRow(prev.totalRow),
        totalDashRow: syncRow(prev.totalDashRow),
        localUpdatedAtMs: Date.now(),
      };
    });
  };

  // SAVE button -> permanent History save (Firestore + localStorage)
  const handleSaveToHistory = useCallback(async () => {
    setIsSaving(true);
    setHistoryError(null);

    try {
      const current = stateRef.current;
      const isExisting = Boolean(current.activeRecordId);
      const recordId =
        current.activeRecordId ||
        `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const payload: PackingListDataPayload = {
        ...buildPayloadFromState(current),
        rows: computedRows,
        totalRow: computedTotalRow,
      };
      const fileName = formatRecordFileName(payload.style, payload.po);

      let savedRecord: SavedPackingList;

      if (authUser) {
        savedRecord = await savePackingListToCloud(
          authUser.uid,
          recordId,
          payload,
          isExisting
        );
      } else {
        const existingLocal = historyItems.find((item) => item.id === recordId);
        savedRecord = {
          id: recordId,
          ownerId: 'local',
          fileName,
          ...payload,
          createdAtMs: existingLocal?.createdAtMs ?? Date.now(),
          updatedAtMs: Date.now(),
        };
      }

      setHistoryItems((prev) => {
        const without = prev.filter((item) => item.id !== savedRecord.id);
        const next = [savedRecord, ...without].sort(
          (a, b) => b.updatedAtMs - a.updatedAtMs
        );
        saveLocalHistory(next);
        return next;
      });

      setState((prev) => ({
        ...prev,
        activeRecordId: savedRecord.id,
      }));

      setSaveFeedback(`Saved: ${fileName}`);
      window.setTimeout(() => setSaveFeedback(null), 2600);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to save packing list.';
      setHistoryError(msg);
      setSaveFeedback(null);
    } finally {
      setIsSaving(false);
    }
  }, [authUser, computedRows, computedTotalRow, historyItems]);

  // DELETE button -> clears current working sheet + draft
  const handleDeleteCurrentSheet = async () => {
    setParseError(null);
    setSaveFeedback(null);
    for (const item of uploadsRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setUploads([]);

    const fresh = createInitialState(15, true);
    setState((prev) => ({
      ...fresh,
      zoom: prev.zoom,
    }));

    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      if (authUser) {
        await deleteDraftFromCloud(authUser.uid);
      }
    } catch {
      // Ignore draft delete error
    }
  };

  const handleLoadFromHistory = (record: SavedPackingList) => {
    const nextSizes =
      record.sizes.length > 0 ? record.sizes : [...DEFAULT_SIZES];
    const nextCols =
      record.columns.length >= MIN_COLS
        ? record.columns
        : buildColumnsForSizes(nextSizes);

    setState((prev) => ({
      ...prev,
      activeRecordId: record.id,
      sizes: nextSizes,
      columns: nextCols,
      rowCount: Math.max(1, record.rows.length || record.rowCount || 15),
      header: {
        buyer: record.buyer,
        style: record.style,
        po: record.po,
        order: record.order,
        shipQty: record.shipQty,
        color: record.color,
      },
      sizeQty: {
        qty: record.sizeQtyValues,
        ctn: record.sizeCtnValues,
      },
      rows:
        record.rows.length > 0 ? record.rows : [createEmptyRow(nextCols)],
      totalRow: record.totalRow ?? createEmptyRow(nextCols),
      totalDashRow: record.totalDashRow ?? createEmptyRow(nextCols),
      localUpdatedAtMs: Date.now(),
    }));
    setHistoryOpen(false);
  };

  const handleDeleteHistoryItem = async (recordId: string) => {
    setHistoryError(null);
    try {
      if (authUser) {
        await deleteHistoryRecordFromCloud(recordId);
      }
      setHistoryItems((prev) => {
        const next = prev.filter((item) => item.id !== recordId);
        saveLocalHistory(next);
        return next;
      });
      if (state.activeRecordId === recordId) {
        setState((prev) => ({ ...prev, activeRecordId: '' }));
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to delete history record.';
      setHistoryError(msg);
    }
  };

  const handleUpdatePackingRecord = async (updated: SavedPackingList) => {
    let saved = updated;
    if (authUser) {
      saved = await savePackingListToCloud(
        authUser.uid,
        updated.id,
        updated,
        true
      );
    }
    setHistoryItems((prev) => {
      const next = [saved, ...prev.filter((item) => item.id !== saved.id)].sort(
        (a, b) => b.updatedAtMs - a.updatedAtMs
      );
      saveLocalHistory(next);
      return next;
    });
  };

  const handleSecretTitleTap = () => {
    const now = Date.now();
    const recent = secretTapTimesRef.current.filter((t) => now - t <= 2500);
    recent.push(now);
    secretTapTimesRef.current = recent;
    if (recent.length >= 5) {
      secretTapTimesRef.current = [];
      setShowSecretLogin(true);
    }
  };

  // Search + rank matching Style / PO records to the very top
  const filteredAndSortedHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return historyItems;

    const scoreRecord = (rec: SavedPackingList): number => {
      const style = rec.style.toLowerCase();
      const po = rec.po.toLowerCase();
      const fileName = rec.fileName.toLowerCase();
      const buyer = rec.buyer.toLowerCase();
      const order = rec.order.toLowerCase();

      if (style === q || po === q) return 100;
      if (style.startsWith(q) || po.startsWith(q)) return 80;
      if (style.includes(q) || po.includes(q)) return 60;
      if (fileName.includes(q)) return 40;
      if (buyer.includes(q) || order.includes(q)) return 20;
      return 0;
    };

    return historyItems
      .map((rec) => ({ rec, score: scoreRecord(rec) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.rec.updatedAtMs - a.rec.updatedAtMs;
      })
      .map((entry) => entry.rec);
  }, [historyItems, searchQuery]);

  const handlePrint = () => {
    window.print();
  };

  const dataRowHeightMm =
    state.rowCount <= 15 ? 9.5 : state.rowCount <= 20 ? 7.6 : 6.4;
  const scale = state.zoom / 100;
  const sizeBoxColCount = 1 + state.sizes.length;

  const handleGoogleSignIn = async () => {
    setLoginError(null);
    setLoginLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setLoginError(
        err instanceof Error
          ? err.message
          : 'Google লগইন সম্পন্ন হয়নি। আবার চেষ্টা করুন।'
      );
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = async () => {
    setAdminUnlocked(false);
    setActivePage('home');
    await signOutUser();
  };

  const accessAllowed = userProfile ? isUserAccessActive(userProfile) : true;
  const remainingDays = getRemainingDays(userProfile);

  const openProtectedSheet = (target: 'packing-list' | 'store-list') => {
    if (userProfile && !accessAllowed) {
      setExpiredNotice(true);
      setSubTab('payment');
      setActivePage('subscription');
      return;
    }
    setExpiredNotice(false);
    setActivePage(target);
  };

  // Loading auth state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-sky-100 flex flex-col items-center justify-center p-4 text-center">
        <Loader2 className="w-8 h-8 animate-spin text-blue-700 mb-3" />
        <p className="text-sm font-bold text-blue-950">Loading garments packing list...</p>
      </div>
    );
  }

  // Google Sign-In Gate (One-time Gmail selection, no password needed)
  if (!authUser) {
    return (
      <div className="min-h-screen bg-sky-100 text-slate-900 flex flex-col items-center justify-center px-4 py-10">
        <div className="w-full max-w-md bg-white border-[3px] border-blue-600 rounded-2xl shadow-xl p-6 sm:p-8 text-center">
          <img
            src="/src/assets/images/garments_packing_logo_1796895920139.jpg"
            alt="garments packing list logo"
            referrerPolicy="no-referrer"
            className="w-24 h-24 mx-auto rounded-2xl object-cover shadow-md border-2 border-blue-700 mb-4"
          />

          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-blue-950">
            garments packing list
          </h1>
          <p className="text-xs sm:text-sm font-semibold text-slate-600 mt-2">
            অ্যাপে ঢুকতে আপনার ফোনের Gmail সিলেক্ট করুন (পাসওয়ার্ড লাগবে না)
          </p>

          <div className="mt-4 px-3.5 py-2.5 bg-emerald-50 border-2 border-emerald-400 rounded-xl text-xs font-extrabold text-emerald-900">
            🎁 নতুন ইউজারদের জন্য প্রথম ১ মাস (৩০ দিন) সম্পূর্ণ ফ্রি!
          </div>

          <button
            type="button"
            disabled={loginLoading}
            onClick={() => void handleGoogleSignIn()}
            className="w-full mt-6 py-3.5 px-5 bg-white hover:bg-slate-50 active:bg-slate-100 border-2 border-slate-300 hover:border-blue-600 rounded-xl shadow-md flex items-center justify-center gap-3 text-sm sm:text-base font-extrabold text-slate-900 transition-all cursor-pointer disabled:opacity-60"
          >
            {loginLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            ) : (
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
            )}
            <span>{loginLoading ? 'লগইন হচ্ছে...' : 'Continue with Google'}</span>
          </button>

          {loginError && (
            <p className="mt-3 text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg p-2.5">
              {loginError}
            </p>
          )}

          <p className="mt-4 text-[11px] font-medium text-slate-500">
            একবার লগইন করলে আর বারবার লগইন চাইবে না।
          </p>
        </div>
      </div>
    );
  }

  // Blocked User Gate
  if (userProfile?.isBlocked) {
    return (
      <div className="min-h-screen bg-sky-100 flex items-center justify-center p-4">
        <div className="max-w-sm w-full bg-white border-[3px] border-red-600 rounded-2xl p-6 text-center shadow-xl">
          <Ban className="w-12 h-12 text-red-600 mx-auto mb-3" />
          <h1 className="text-lg font-extrabold text-red-700">
            অ্যাকাউন্ট ব্লক করা হয়েছে
          </h1>
          <p className="text-xs font-medium text-slate-600 mt-2">
            {authUser.email} অ্যাকাউন্টটি অ্যাডমিন কর্তৃক বন্ধ করা হয়েছে।
          </p>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="mt-5 w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Logout
          </button>
        </div>
      </div>
    );
  }

  if (activePage === 'admin-panel' && adminUnlocked) {
    return (
      <HiddenAdminPanel
        authUser={authUser}
        appSettings={appSettings}
        packingItems={historyItems}
        onOpenPacking={(record) => {
          handleLoadFromHistory(record);
          setActivePage('packing-list');
        }}
        onUpdatePacking={handleUpdatePackingRecord}
        onDeletePacking={handleDeleteHistoryItem}
        onOpenStore={(record) => {
          setStoreRecordToOpen(record);
          setActivePage('store-list');
        }}
        onBackHome={() => {
          setAdminUnlocked(false);
          setActivePage('home');
        }}
        onLockAndExit={() => {
          setAdminUnlocked(false);
          setActivePage('home');
        }}
      />
    );
  }

  if (activePage === 'subscription') {
    return (
      <div>
        {expiredNotice && !accessAllowed && (
          <div className="bg-red-600 text-white text-center text-xs font-extrabold py-2 px-4">
            আপনার ফ্রি ট্রায়াল / মেয়াদ শেষ হয়েছে! চালু করতে নিচে থেকে ১ মাস বা ৩ মাসের প্যাকেজ নিন।
          </div>
        )}
        <SubscriptionPage
          authUser={authUser}
          profile={userProfile}
          settings={appSettings}
          myPayments={myPayments}
          initialTab={subTab}
          onBackHome={() => {
            setExpiredNotice(false);
            setActivePage('home');
          }}
          onLogout={() => void handleLogout()}
        />
      </div>
    );
  }

  if (activePage === 'home') {
    return (
      <div className="min-h-screen bg-sky-100 text-slate-900 flex flex-col items-center px-4 py-5 sm:py-8">
        {/* Top User Account + Plan Status + Logout Bar */}
        <div className="w-full max-w-2xl mb-5 bg-white/90 border-2 border-blue-200 rounded-xl px-3.5 py-2.5 shadow-xs flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-slate-900 truncate">
              {authUser.email}
            </div>
            <div className="mt-0.5">
              {userProfile?.lifetimeFree ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-amber-800">
                  <Crown className="w-3.5 h-3.5 text-amber-600" />
                  LIFETIME FREE
                </span>
              ) : accessAllowed ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-emerald-700">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  মেয়াদ চালু: আর {remainingDays} দিন বাকি
                </span>
              ) : (
                <span className="text-[11px] font-extrabold text-red-600">
                  ⚠️ মেয়াদ শেষ হয়েছে — রিচার্জ/Send Money করুন
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-extrabold text-red-700 bg-red-50 hover:bg-red-100 border border-red-300 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>

        <div className="w-full max-w-2xl my-auto">
          <div className="text-center mb-6">
            <img
              src="/src/assets/images/garments_packing_logo_1796895920139.jpg"
              alt="garments packing list logo"
              referrerPolicy="no-referrer"
              onClick={handleSecretTitleTap}
              className="w-20 h-20 sm:w-24 sm:h-24 mx-auto rounded-2xl object-cover shadow-md border-2 border-blue-700 mb-3 select-none"
            />
            <h1
              onClick={handleSecretTitleTap}
              className="text-3xl sm:text-4xl font-extrabold tracking-tight text-blue-950 select-none"
            >
              garments packing list
            </h1>
            <p className="text-sm font-medium text-slate-600 mt-2">
              Choose a printable A4 sheet to open
            </p>

            {/* Permanent Home Download / Installed Button */}
            <div className="mt-4 flex flex-col items-center">
              {isInstalled ? (
                <div className="inline-flex items-center justify-center gap-2 px-7 py-3 bg-emerald-600 text-white text-sm sm:text-base font-extrabold tracking-wide rounded-lg shadow-md border-2 border-emerald-700">
                  ✅ APP INSTALLED
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isPrompting}
                  onClick={() => void triggerInstall()}
                  className="inline-flex items-center justify-center gap-2 px-8 py-3.5 bg-green-600 hover:bg-green-700 active:bg-green-800 disabled:opacity-70 text-white text-sm sm:text-base font-extrabold tracking-wide rounded-lg shadow-lg border-2 border-green-700 transition-colors cursor-pointer"
                >
                  {isPrompting ? '⏳ STARTING DOWNLOAD...' : '📥 APP DOWNLOAD'}
                </button>
              )}
            </div>

            {/* Subscription & Refer Buttons */}
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl mx-auto">
              <button
                type="button"
                onClick={() => {
                  setSubTab('payment');
                  setActivePage('subscription');
                }}
                className="flex items-center justify-center gap-2 py-3 px-4 bg-orange-500 hover:bg-orange-600 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-md border-2 border-orange-600 transition-colors cursor-pointer"
              >
                <Wallet className="w-4 h-4 shrink-0" />
                <span>
                  মেয়াদ নিন (১ মাস ৳{appSettings.price1Month} / ৩ মাস ৳{appSettings.price3Months})
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSubTab('refer');
                  setActivePage('subscription');
                }}
                className="flex items-center justify-center gap-2 py-3 px-4 bg-purple-600 hover:bg-purple-700 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-md border-2 border-purple-800 transition-colors cursor-pointer"
              >
                <Gift className="w-4 h-4 shrink-0" />
                <span>রেফার করুন (+৭ দিন ফ্রি পান)</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <button
              type="button"
              onClick={() => openProtectedSheet('packing-list')}
              className="group flex flex-col items-center justify-between text-center bg-white border-[3px] border-blue-600 rounded-xl p-6 sm:p-7 shadow-md hover:shadow-xl transition-all cursor-pointer"
            >
              <div className="flex flex-col items-center">
                <div className="w-14 h-14 rounded-lg bg-blue-600 text-white flex items-center justify-center mb-4 group-hover:bg-blue-700 transition-colors shadow-sm">
                  <ClipboardList className="w-7 h-7" />
                </div>
                <span className="text-lg font-extrabold tracking-wide text-black">
                  PACKING LIST
                </span>
                <span className="text-xs text-slate-500 mt-1.5">
                  Photo auto-fill, CTN calculator &amp; A4 print
                </span>
              </div>
              <div className="w-full mt-5 py-2 px-3 bg-blue-600 group-hover:bg-blue-700 text-white text-xs font-extrabold tracking-wider rounded-md transition-colors">
                OPEN -&gt;
              </div>
            </button>

            <button
              type="button"
              onClick={() => openProtectedSheet('store-list')}
              className="group flex flex-col items-center justify-between text-center bg-white border-[3px] border-green-600 rounded-xl p-6 sm:p-7 shadow-md hover:shadow-xl transition-all cursor-pointer"
            >
              <div className="flex flex-col items-center">
                <div className="w-14 h-14 rounded-lg bg-green-600 text-white flex items-center justify-center mb-4 group-hover:bg-green-700 transition-colors shadow-sm">
                  <Warehouse className="w-7 h-7" />
                </div>
                <span className="text-lg font-extrabold tracking-wide text-black">
                  STORE LIST
                </span>
                <span className="text-xs text-slate-500 mt-1.5">
                  Packing store items &amp; size-by-size entry
                </span>
              </div>
              <div className="w-full mt-5 py-2 px-3 bg-green-600 group-hover:bg-green-700 text-white text-xs font-extrabold tracking-wider rounded-md transition-colors">
                OPEN -&gt;
              </div>
            </button>
          </div>
        </div>

        {/* Automatic First-Open 1-Tap App Download Popup */}
        {showFirstTimePopup && !isInstalled && (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white border-[3px] border-green-600 rounded-xl shadow-2xl w-full max-w-sm p-6 text-center">
              <h2 className="text-xl font-extrabold tracking-wide text-slate-900">
                APP DOWNLOAD KORUN
              </h2>
              <p className="text-sm font-medium text-slate-600 mt-2.5">
                Valo vabe chalate APP ta download kore nin
              </p>

              <button
                type="button"
                disabled={isPrompting}
                onClick={() => void triggerInstall()}
                className="w-full mt-5 py-3.5 px-5 bg-green-600 hover:bg-green-700 active:bg-green-800 text-white text-sm sm:text-base font-extrabold tracking-wide rounded-lg shadow-md transition-colors cursor-pointer"
              >
                {isPrompting ? 'STARTING...' : 'DOWNLOAD APP - 1 TAP'}
              </button>

              <button
                type="button"
                onClick={dismissPopup}
                className="mt-4 inline-block text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Actionable Install Modal when browser blocks auto-prompt (e.g. iframe / iOS / WebView) */}
        {showInstallFallbackModal && !isInstalled && (
          <div
            className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
            onClick={closeFallbackModal}
          >
            <div
              className="bg-white border-[3px] border-green-600 rounded-xl shadow-2xl w-full max-w-sm p-6 text-center space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Smartphone className="w-5 h-5 text-green-600" />
                  <span>অ্যাপ ইনস্টল করুন</span>
                </h3>
                <button
                  type="button"
                  onClick={closeFallbackModal}
                  className="p-1 text-slate-500 hover:text-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isInIframe ? (
                <div className="space-y-3 text-xs text-slate-700">
                  <p className="font-semibold">
                    প্রিভিউ ফ্রেমের ভেতর থেকে ব্রাউজার ডাউনলোড পপআপ দেয় না। সরাসরি Chrome ট্যাবে ওপেন করে ১-চাপেই ইনস্টল করুন:
                  </p>
                  <a
                    href={standaloneInstallUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-3 px-4 bg-green-600 hover:bg-green-700 text-white text-sm font-extrabold rounded-lg shadow-md inline-flex items-center justify-center gap-2"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Chrome-এ ওপেন করে Download করুন
                  </a>
                </div>
              ) : isIOS ? (
                <div className="text-left text-xs font-semibold text-slate-700 space-y-2 bg-slate-50 p-3.5 rounded-lg border border-slate-200">
                  <p>iPhone / iPad-এ ইনস্টল করতে:</p>
                  <p>১. Safari-র নিচে <strong>Share</strong> বাটনে চাপ দিন।</p>
                  <p>২. <strong>Add to Home Screen</strong> এ চাপ দিন।</p>
                </div>
              ) : (
                <div className="text-left text-xs font-semibold text-slate-700 space-y-2 bg-slate-50 p-3.5 rounded-lg border border-slate-200">
                  <p>Chrome-এর চিহ্ন ছাড়াই পূর্ণ অ্যাপ হিসেবে ইনস্টল করতে:</p>
                  <p>১. ব্রাউজারের উপরে ডানদিকে <strong>⋮ (Menu)</strong> চাপুন।</p>
                  <p>২. <strong>&quot;Install app&quot;</strong> / <strong>&quot;Add to Home screen&quot; -&gt; Install</strong> চাপুন (Create shortcut নয়)।</p>
                </div>
              )}

              <button
                type="button"
                onClick={closeFallbackModal}
                className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}

        {showSecretLogin && (
          <SecretPasswordModal
            onSuccess={() => {
              setShowSecretLogin(false);
              setAdminUnlocked(true);
              setActivePage('admin-panel');
            }}
            onClose={() => setShowSecretLogin(false)}
          />
        )}
      </div>
    );
  }

  if (activePage === 'store-list') {
    return (
      <StoreListPage
        onBackHome={() => {
          setAdminUnlocked(false);
          setActivePage('home');
        }}
        initialRecordToOpen={storeRecordToOpen}
        onConsumedInitialRecord={() => setStoreRecordToOpen(null)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-sky-100/70 text-slate-900">
      {/* Blue Header Bar with White Text (Screen Only) */}
      <header className="no-print sticky top-0 z-20 bg-blue-700 text-white border-b-2 border-blue-900 px-3 sm:px-5 py-2.5 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
          {/* Left: Back, Title, ROW, COL Steppers */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => {
                setAdminUnlocked(false);
                setActivePage('home');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-white bg-blue-800 hover:bg-blue-900 border border-blue-500 rounded-md transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>

            <span className="text-sm font-extrabold tracking-wide text-white px-1 hidden sm:inline">
              PACKING LIST
            </span>

            {/* ROW */}
            <div className="inline-flex items-center gap-1 bg-blue-800 border border-blue-500 rounded-md px-1.5 py-1">
              <span className="text-[11px] font-bold text-blue-100 mr-0.5 whitespace-nowrap">
                ROW
              </span>
              <button
                type="button"
                aria-label="Remove row"
                onClick={() => handleRowDelta(-1)}
                disabled={state.rowCount <= MIN_ROWS}
                className="w-7 h-7 inline-flex items-center justify-center rounded bg-white text-blue-900 hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="min-w-[24px] text-center text-xs font-bold font-mono-tabular text-white px-0.5 whitespace-nowrap">
                {state.rowCount}
              </span>
              <button
                type="button"
                aria-label="Add row"
                onClick={() => handleRowDelta(1)}
                disabled={state.rowCount >= MAX_ROWS}
                className="w-7 h-7 inline-flex items-center justify-center rounded bg-white text-blue-900 hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* COL */}
            <div className="inline-flex items-center gap-1 bg-blue-800 border border-blue-500 rounded-md px-1.5 py-1">
              <span className="text-[11px] font-bold text-blue-100 mr-0.5 whitespace-nowrap">
                COL
              </span>
              <button
                type="button"
                aria-label="Remove column"
                onClick={() => handleColDelta(-1)}
                disabled={state.columns.length <= MIN_COLS}
                className="w-7 h-7 inline-flex items-center justify-center rounded bg-white text-blue-900 hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="min-w-[24px] text-center text-xs font-bold font-mono-tabular text-white px-0.5 whitespace-nowrap">
                {state.columns.length}
              </span>
              <button
                type="button"
                aria-label="Add column"
                onClick={() => handleColDelta(1)}
                disabled={state.columns.length >= MAX_COLS}
                className="w-7 h-7 inline-flex items-center justify-center rounded bg-white text-blue-900 hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Right: History, [📷] [Delete] [Print / PDF] */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-blue-800 hover:bg-blue-900 border border-blue-500 rounded-md transition-colors whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5" />
              History ({historyItems.length})
            </button>

            {/* [📷] Photo/PDF/Camera Upload Icon */}
            <button
              type="button"
              aria-label="Upload Packing List Photo, Gallery or PDF"
              title="Upload Packing List (Camera / Gallery / PDF)"
              onClick={() => setPickerOpen(true)}
              disabled={isParsing}
              className="inline-flex items-center justify-center w-9 h-9 text-orange-600 bg-white hover:bg-orange-50 border border-orange-300 rounded-md transition-colors shrink-0 disabled:opacity-50"
            >
              {isParsing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Camera className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={handleDeleteCurrentSheet}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 border border-red-400 rounded-md transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-blue-900 bg-white hover:bg-blue-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / PDF
            </button>
          </div>
        </div>

        {/* Inline Parsing / Save Feedback Banner (only visible when active) */}
        {(isParsing || parseError || saveFeedback) && (
          <div className="max-w-6xl mx-auto mt-2">
            {isParsing && (
              <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-900/70 border border-blue-400 rounded text-xs font-medium text-white">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Reading packing list &amp; auto-filling all fields and sizes...</span>
              </div>
            )}
            {parseError && (
              <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-red-600 border border-red-300 rounded text-xs font-medium text-white">
                <span>{parseError}</span>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setParseError(null)}
                  className="text-white hover:text-red-100"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {saveFeedback && !isParsing && (
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 border border-emerald-300 rounded text-xs font-bold text-white">
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>{saveFeedback}</span>
              </div>
            )}
          </div>
        )}
      </header>

      {/* Scrollable + Pinch-Zoomable Sheet Stage */}
      <main
        className="print-container w-full overflow-auto pb-24 py-4 sm:py-6 px-2 sm:px-4"
        style={{ touchAction: 'pan-x pan-y pinch-zoom' }}
        onTouchStart={handlePinchStart}
        onTouchMove={handlePinchMove}
        onTouchEnd={handlePinchEnd}
      >
        {/* Easy + / - Zoom Controls on Top Right of Table */}
        <div className="no-print max-w-[210mm] mx-auto flex items-center justify-end mb-2">
          <div className="inline-flex items-center gap-1 bg-white border-2 border-blue-600 rounded-md px-2 py-1 shadow-xs">
            <span className="text-[11px] font-extrabold text-blue-800 mr-1 whitespace-nowrap">
              ZOOM
            </span>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => handleZoomChange(-ZOOM_STEP)}
              disabled={state.zoom <= MIN_ZOOM}
              className="w-7 h-7 inline-flex items-center justify-center rounded bg-blue-50 border border-blue-300 text-blue-900 hover:bg-blue-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleResetZoom}
              title="Reset zoom to 100%"
              className="min-w-[44px] text-center text-xs font-extrabold font-mono-tabular text-blue-950 hover:text-blue-700 px-1 whitespace-nowrap"
            >
              {state.zoom}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => handleZoomChange(ZOOM_STEP)}
              disabled={state.zoom >= MAX_ZOOM}
              className="w-7 h-7 inline-flex items-center justify-center rounded bg-blue-50 border border-blue-300 text-blue-900 hover:bg-blue-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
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
            {/* Compact thumbnail preview strip ONLY if files were uploaded (never blocks table) */}
            {uploads.length > 0 && (
              <div className="no-print mb-[3mm] flex flex-wrap items-center gap-1.5 max-h-[72px] overflow-y-auto p-1 border border-slate-200 bg-slate-50">
                {uploads.map((item) => (
                  <div
                    key={item.id}
                    className="inline-flex items-center gap-1.5 bg-white border border-slate-300 rounded-sm pl-1 pr-1.5 py-0.5 max-w-[190px]"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewItem(item)}
                      title={item.name}
                      className="w-6 h-6 rounded-xs border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center bg-slate-100"
                    >
                      {item.isPdf || !item.previewUrl ? (
                        <FileText className="w-3.5 h-3.5 text-red-600" />
                      ) : (
                        <img
                          src={item.previewUrl}
                          alt={item.name}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setPreviewItem(item)}
                      title={item.name}
                      className="text-[9px] font-medium text-slate-800 truncate max-w-[110px] text-left hover:underline"
                    >
                      {item.name}
                    </button>

                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => handleRemoveUpload(item.id)}
                      className="w-4 h-4 inline-flex items-center justify-center rounded-xs text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* 1. Top Centered Blue Box */}
            <div className="flex justify-center mb-[3.5mm]">
              <div className="bg-[#1D4ED8] text-white border border-black px-10 py-[1.6mm] text-center">
                <span className="text-[14px] font-extrabold tracking-[0.14em] leading-none block">
                  PACKING LIST
                </span>
              </div>
            </div>

            {/* 2. Light Blue Info Box (Auto-Fill View-Only Section) */}
            <table className="ruler-table mb-[3.5mm]">
              <colgroup>
                <col className="w-1/2" />
                <col className="w-1/2" />
              </colgroup>
              <tbody>
                <tr className="bg-[#E0F2FE]" style={{ height: '6.8mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">BUYER :</span>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        aria-label="Buyer"
                        value={state.header.buyer}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-medium text-black pb-[1px] pointer-events-none select-none"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">ORDER :</span>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        aria-label="Order"
                        value={state.header.order}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-medium text-black pb-[1px] pointer-events-none select-none"
                      />
                    </div>
                  </td>
                </tr>
                <tr className="bg-[#E0F2FE]" style={{ height: '6.8mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">STYLE :</span>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        aria-label="Style"
                        value={state.header.style}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-medium text-black pb-[1px] pointer-events-none select-none"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">SHIP QTY :</span>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        aria-label="Ship Quantity"
                        value={state.header.shipQty}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-medium text-black pb-[1px] pointer-events-none select-none"
                      />
                    </div>
                  </td>
                </tr>
                <tr className="bg-[#E0F2FE]" style={{ height: '6.8mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">PO :</span>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        aria-label="PO"
                        value={state.header.po}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-medium text-black pb-[1px] pointer-events-none select-none"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">COLOR :</span>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        aria-label="Color"
                        value={state.header.color}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-medium text-black pb-[1px] pointer-events-none select-none"
                      />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* 3. Centered Small SIZE - QTY Box (Auto-Fill View-Only Section) */}
            <div
              className="mx-auto mb-[4mm]"
              style={{
                width: `${Math.min(180, Math.max(84, sizeBoxColCount * 19))}mm`,
              }}
            >
              <div className="bg-[#15803D] text-white border border-b-0 border-black text-center py-[1mm]">
                <span className="text-[10px] font-bold tracking-wider leading-none block">
                  SIZE - QTY
                </span>
              </div>
              <table className="ruler-table font-mono-tabular">
                <colgroup>
                  {Array.from({ length: sizeBoxColCount }).map((_, idx) => (
                    <col
                      key={idx}
                      style={{ width: `${100 / sizeBoxColCount}%` }}
                    />
                  ))}
                </colgroup>
                <tbody>
                  <tr className="bg-[#F0FDF4]" style={{ height: '5.6mm' }}>
                    <td className="text-center text-[9.5px] font-bold">SIZE</td>
                    {state.sizes.map((sz, idx) => (
                      <td
                        key={idx}
                        className="p-0 text-center"
                        style={{ height: '5.6mm' }}
                      >
                        <input
                          type="text"
                          readOnly
                          tabIndex={-1}
                          aria-label={`Size label ${idx + 1}`}
                          value={sz}
                          style={{ height: '5.6mm' }}
                          className="w-full block bg-transparent text-center text-[9.5px] font-bold text-black outline-none px-0.5 pointer-events-none select-none"
                        />
                      </td>
                    ))}
                  </tr>
                  <tr className="bg-white" style={{ height: '5.6mm' }}>
                    <td className="text-center text-[9.5px] font-bold">QTY</td>
                    {state.sizes.map((sz, idx) => (
                      <td
                        key={idx}
                        className="p-0 text-center"
                        style={{ height: '5.6mm' }}
                      >
                        <input
                          type="text"
                          readOnly
                          tabIndex={-1}
                          aria-label={`QTY ${sz}`}
                          value={state.sizeQty.qty[idx] ?? ''}
                          style={{ height: '5.6mm' }}
                          className="w-full block bg-transparent text-center text-[9.5px] font-medium text-black outline-none px-0.5 pointer-events-none select-none"
                        />
                      </td>
                    ))}
                  </tr>
                  <tr className="bg-white" style={{ height: '5.6mm' }}>
                    <td className="text-center text-[9.5px] font-bold">CTN</td>
                    {state.sizes.map((sz, idx) => (
                      <td
                        key={idx}
                        className="p-0 text-center"
                        style={{ height: '5.6mm' }}
                      >
                        <input
                          type="text"
                          readOnly
                          tabIndex={-1}
                          aria-label={`CTN ${sz}`}
                          value={state.sizeQty.ctn[idx] ?? ''}
                          style={{ height: '5.6mm' }}
                          className="w-full block bg-transparent text-center text-[9.5px] font-medium text-black outline-none px-0.5 pointer-events-none select-none"
                        />
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>

            {/* 4. Main Dynamic-Column Table (Equal Width Cells, Separate Borders, No Merged Cells) */}
            <table className="ruler-table font-mono-tabular">
              <colgroup>
                {state.columns.map((col) => (
                  <col
                    key={col.id}
                    style={{ width: `${100 / state.columns.length}%` }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr style={{ height: '7.4mm' }}>
                  {state.columns.map((col) => (
                    <th
                      key={col.id}
                      style={{ backgroundColor: '#1D4ED8', height: '7.4mm' }}
                      className="text-center text-[9.5px] font-extrabold text-white px-0.5 py-0 tracking-tight whitespace-nowrap overflow-hidden"
                    >
                      {col.editableHeader ? (
                        <input
                          type="text"
                          aria-label={`Column header ${col.label}`}
                          value={col.label}
                          onChange={(e) =>
                            updateColumnLabel(col.id, e.target.value)
                          }
                          style={{ height: '7.4mm' }}
                          className="w-full block bg-transparent text-center text-[9.5px] font-extrabold text-white outline-none px-0.5"
                        />
                      ) : (
                        col.label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {computedRows.map((row, rowIndex) => (
                  <tr
                    key={rowIndex}
                    className="bg-white"
                    style={{ height: `${dataRowHeightMm}mm` }}
                  >
                    {state.columns.map((col) => {
                      const isAutoSumTotal = col.id === 'total';
                      const cellVal = row[col.id] ?? '';
                      const isEmpty = cellVal.trim() === '';
                      return (
                        <td
                          key={col.id}
                          className="p-0 align-middle"
                          style={{ height: `${dataRowHeightMm}mm` }}
                        >
                          <input
                            type="text"
                            readOnly={isAutoSumTotal}
                            tabIndex={isAutoSumTotal ? -1 : undefined}
                            aria-label={`Row ${rowIndex + 1} ${col.label}`}
                            value={cellVal}
                            onChange={
                              isAutoSumTotal
                                ? undefined
                                : (e) =>
                                    updateRowCell(rowIndex, col.id, e.target.value)
                            }
                            style={{ height: `${dataRowHeightMm}mm` }}
                            className={`w-full block text-center text-[9.5px] text-black outline-none px-0.5 transition-colors ${
                              isAutoSumTotal
                                ? 'bg-white font-bold pointer-events-none select-none'
                                : isEmpty
                                  ? 'bg-[#FEF9C3] font-medium'
                                  : 'bg-white font-medium'
                            }`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}

                {/* TOTAL Row — Bright Yellow, Black Bold, Big Font */}
                <tr className="bg-[#FDE047]" style={{ height: '8.4mm' }}>
                  {state.columns.map((col, colIndex) =>
                    colIndex === 0 ? (
                      <td
                        key={col.id}
                        style={{ height: '8.4mm' }}
                        className="text-center text-[11px] font-extrabold text-black px-0.5"
                      >
                        TOTAL
                      </td>
                    ) : (
                      <td
                        key={col.id}
                        className="p-0 align-middle"
                        style={{ height: '8.4mm' }}
                      >
                        <input
                          type="text"
                          readOnly
                          tabIndex={-1}
                          aria-label={`Total ${col.label}`}
                          value={computedTotalRow[col.id] ?? ''}
                          style={{ height: '8.4mm' }}
                          className="w-full block bg-transparent text-center text-[11px] font-extrabold text-black outline-none px-0.5 pointer-events-none select-none"
                        />
                      </td>
                    )
                  )}
                </tr>

                {/* TOTAL - Row — Light Red, Separate Borders */}
                <tr className="bg-[#FEE2E2]" style={{ height: '7.8mm' }}>
                  {state.columns.map((col, colIndex) =>
                    colIndex === 0 ? (
                      <td
                        key={col.id}
                        style={{ height: '7.8mm' }}
                        className="text-center text-[9.5px] font-extrabold text-black px-0.5"
                      >
                        TOTAL -
                      </td>
                    ) : (
                      <td
                        key={col.id}
                        className="p-0 align-middle"
                        style={{ height: '7.8mm' }}
                      >
                        <input
                          type="text"
                          aria-label={`Total minus ${col.label}`}
                          value={state.totalDashRow[col.id] ?? ''}
                          onChange={(e) =>
                            updateSummaryCell(
                              'totalDashRow',
                              col.id,
                              e.target.value
                            )
                          }
                          style={{ height: '7.8mm' }}
                          className="w-full block bg-transparent text-center text-[9.5px] font-bold text-black outline-none px-0.5"
                        />
                      </td>
                    )
                  )}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Always-Visible Big Orange Bottom SAVE Bar (Screen Only) */}
      <div className="no-print fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-xs border-t-2 border-blue-200 px-4 py-2.5 shadow-lg">
        <div className="max-w-6xl mx-auto flex items-center justify-center">
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSaveToHistory}
            className="w-full sm:w-auto min-w-[220px] inline-flex items-center justify-center gap-2 px-8 py-3 text-sm sm:text-base font-extrabold tracking-wider text-white bg-orange-500 hover:bg-orange-600 disabled:opacity-60 rounded-lg shadow-md transition-colors cursor-pointer"
          >
            {isSaving ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : saveFeedback ? (
              <Check className="w-5 h-5" />
            ) : (
              <Save className="w-5 h-5" />
            )}
            {saveFeedback ? 'SAVED!' : 'SAVE PACKING LIST'}
          </button>
        </div>
      </div>

      {/* Hidden Multi-Source File Inputs */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        onChange={handleFilesSelected}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleFilesSelected}
        className="hidden"
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        onChange={handleFilesSelected}
        className="hidden"
      />

      {/* 3-Option Upload Source Picker Modal */}
      {pickerOpen && (
        <div
          className="no-print fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-xs p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2.5 mb-3 border-b border-slate-200">
              <h2 className="text-sm font-bold text-slate-900">
                Choose Upload Source
              </h2>
              <button
                type="button"
                aria-label="Close upload picker"
                onClick={() => setPickerOpen(false)}
                className="w-7 h-7 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="flex items-center gap-3 w-full px-3.5 py-2.5 text-left text-sm font-semibold text-slate-800 bg-slate-50 hover:bg-orange-50 border border-slate-200 hover:border-orange-300 rounded-md transition-colors"
              >
                <Camera className="w-4 h-4 text-orange-600 shrink-0" />
                <span>Camera</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex items-center gap-3 w-full px-3.5 py-2.5 text-left text-sm font-semibold text-slate-800 bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 rounded-md transition-colors"
              >
                <ImageIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Gallery</span>
              </button>

              <button
                type="button"
                onClick={() => pdfInputRef.current?.click()}
                className="flex items-center gap-3 w-full px-3.5 py-2.5 text-left text-sm font-semibold text-slate-800 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-300 rounded-md transition-colors"
              >
                <FileText className="w-4 h-4 text-red-600 shrink-0" />
                <span>PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* History & Search Drawer/Modal */}
      {historyOpen && (
        <div
          className="no-print fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setHistoryOpen(false)}
        >
          <div
            className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-2xl max-h-[86vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Saved Packing List History
                </h2>
                <p className="text-xs text-slate-500">
                  {historyItems.length} saved{' '}
                  {historyItems.length === 1 ? 'file' : 'files'} · Permanent archive
                </p>
              </div>
              <div className="flex items-center gap-2">
                {authUser ? (
                  <button
                    type="button"
                    onClick={() => signOutUser()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                  >
                    <Cloud className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="max-w-[140px] truncate">{authUser.email}</span>
                    <LogOut className="w-3 h-3 text-slate-500" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      signInWithGoogle().catch((err) => {
                        setHistoryError(
                          err instanceof Error ? err.message : 'Sign-in failed.'
                        );
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign in for Cloud Sync
                  </button>
                )}

                <button
                  type="button"
                  aria-label="Close history"
                  onClick={() => setHistoryOpen(false)}
                  className="w-8 h-8 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Search Input */}
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by Style or PO No (e.g. A123, PO-456)..."
                  className="w-full pl-9 pr-8 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md outline-none focus:border-blue-600"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {historyError && (
              <div className="mx-4 mt-3 px-3 py-2 bg-red-50 border border-red-200 rounded text-xs text-red-800">
                {historyError}
              </div>
            )}

            {/* Saved Files List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {filteredAndSortedHistory.length === 0 ? (
                <div className="text-center py-10 text-xs text-slate-500">
                  {historyItems.length === 0
                    ? 'No saved packing lists yet. Fill or upload a packing list and press SAVE.'
                    : `No saved files match "${searchQuery}".`}
                </div>
              ) : (
                filteredAndSortedHistory.map((item) => (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-3 p-3 rounded-md border transition-colors ${
                      state.activeRecordId === item.id
                        ? 'bg-blue-50/70 border-blue-300'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 truncate">
                        {item.fileName}
                      </div>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span>{item.buyer || 'No Buyer'}</span>
                        <span aria-hidden="true">·</span>
                        <span>Order: {item.order || '-'}</span>
                        <span aria-hidden="true">·</span>
                        <span>Ship Qty: {item.shipQty || '-'}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {new Date(item.updatedAtMs).toLocaleDateString()}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleLoadFromHistory(item)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded transition-colors whitespace-nowrap"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Open
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${item.fileName}`}
                        onClick={() => handleDeleteHistoryItem(item.id)}
                        className="inline-flex items-center justify-center w-8 h-8 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded border border-slate-200 transition-colors"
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
      )}

      {/* Optional Lightbox When Clicking a Thumbnail */}
      {previewItem && (
        <div
          className="no-print fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="bg-white border border-slate-300 rounded-lg shadow-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200">
              <span className="text-xs font-semibold text-slate-800 truncate pr-3">
                {previewItem.name}
              </span>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setPreviewItem(null)}
                className="w-7 h-7 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 bg-slate-100 flex-1 overflow-auto flex items-center justify-center">
              {previewItem.isPdf && previewItem.previewUrl ? (
                <iframe
                  title={previewItem.name}
                  src={previewItem.previewUrl}
                  className="w-full h-[68vh] bg-white border border-slate-200"
                />
              ) : previewItem.previewUrl ? (
                <img
                  src={previewItem.previewUrl}
                  alt={previewItem.name}
                  className="max-w-full max-h-[70vh] object-contain"
                />
              ) : (
                <div className="text-xs text-slate-600 py-8">
                  Preview unavailable for this file type.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
