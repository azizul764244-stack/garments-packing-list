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

const DEFAULT_SIZES = ['S', 'M', 'L', 'XL', 'XXL'] as const;
const SIZE_COL_KEYS = ['s', 'm', 'l', 'xl', 'xxl'] as const;

const PACKING_TABLE_COLUMNS: ColumnDefRecord[] = [
  { id: 'gw', label: 'G.W', headerBg: '#1D4ED8' },
  { id: 'nw', label: 'N.W', headerBg: '#1D4ED8' },
  { id: 'ctnNo', label: 'CTN NO', headerBg: '#1D4ED8' },
  { id: 'ctn', label: 'CTN', headerBg: '#1D4ED8' },
  { id: 's', label: 'S', headerBg: '#1D4ED8', isSize: true },
  { id: 'm', label: 'M', headerBg: '#1D4ED8', isSize: true },
  { id: 'l', label: 'L', headerBg: '#1D4ED8', isSize: true },
  { id: 'xl', label: 'XL', headerBg: '#1D4ED8', isSize: true },
  { id: 'xxl', label: 'XXL', headerBg: '#1D4ED8', isSize: true },
  { id: 'total', label: 'TOTAL', headerBg: '#1D4ED8' },
];

const MIN_ZOOM = 50;
const MAX_ZOOM = 300;
const ZOOM_STEP = 10;
const MIN_TABLE_ROWS = 1;
const MAX_TABLE_ROWS = 25;
const DEFAULT_TABLE_ROWS = 8;

type PackingRow = Record<string, string>;

interface HeaderInfo {
  buyer: string;
  order: string;
  style: string;
  shipQty: string;
  po: string;
  color: string;
}

interface SheetState {
  activeRecordId: string;
  zoom: number;
  header: HeaderInfo;
  rows1: PackingRow[];
  rows2: PackingRow[];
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

const DRAFT_STORAGE_KEY = 'a4-packing-list-draft-v5';
const HISTORY_STORAGE_KEY = 'a4-packing-list-history-v4';
const PENDING_REF_CODE_KEY = 'gsw_pending_refer_code_v1';

const createEmptyRow = (): PackingRow => ({
  gw: '',
  nw: '',
  ctnNo: '',
  ctn: '',
  s: '',
  m: '',
  l: '',
  xl: '',
  xxl: '',
  total: '',
});

const createInitialState = (
  rowCount1 = DEFAULT_TABLE_ROWS,
  rowCount2 = DEFAULT_TABLE_ROWS
): SheetState => ({
  activeRecordId: '',
  zoom: 100,
  header: {
    buyer: '',
    order: '',
    style: '',
    shipQty: '',
    po: '',
    color: '',
  },
  rows1: Array.from({ length: rowCount1 }, () => createEmptyRow()),
  rows2: Array.from({ length: rowCount2 }, () => createEmptyRow()),
  localUpdatedAtMs: 0,
});

function formatSum(val: number): string {
  if (Number.isInteger(val)) return String(val);
  return val.toFixed(2).replace(/\.?0+$/, '');
}

function cleanNumericStr(raw: unknown): string {
  const s = String(raw ?? '').replace(/,/g, '').trim();
  if (!s) return '';
  const match = s.match(/-?\d+(\.\d+)?/);
  return match ? match[0] : '';
}

function computeTableRows(rows: PackingRow[]): {
  computed: PackingRow[];
  totalCtn: number;
  totalQty: number;
  hasAnyCtn: boolean;
  hasAnyTotal: boolean;
} {
  let runningEnd = 0;
  let totalCtn = 0;
  let totalQty = 0;
  let hasAnyCtn = false;
  let hasAnyTotal = false;

  const computed = rows.map((row) => {
    const rawCtn = (row.ctn ?? '').trim();
    const ctnNum = rawCtn === '' ? NaN : Number(rawCtn);
    const hasValidCtn = rawCtn !== '' && !Number.isNaN(ctnNum) && ctnNum > 0;

    let ctnNo = '';
    if (hasValidCtn) {
      const ctnCount = Math.floor(ctnNum);
      if (ctnCount > 0) {
        const start = runningEnd + 1;
        const end = start + ctnCount - 1;
        runningEnd = end;
        ctnNo = start === end ? `${start}` : `${start}-${end}`;
      }
      hasAnyCtn = true;
      totalCtn += ctnNum;
    }

    let sizeSum = 0;
    let hasAnySize = false;
    for (const key of SIZE_COL_KEYS) {
      const vStr = (row[key] ?? '').trim();
      if (vStr !== '') {
        const n = Number(vStr);
        if (!Number.isNaN(n)) {
          hasAnySize = true;
          sizeSum += n;
        }
      }
    }

    let rowTotalStr = '';
    if (hasValidCtn && hasAnySize) {
      const rowTotal = ctnNum * sizeSum;
      hasAnyTotal = true;
      totalQty += rowTotal;
      rowTotalStr = formatSum(rowTotal);
    }

    return {
      ...row,
      ctnNo,
      total: rowTotalStr,
    };
  });

  return { computed, totalCtn, totalQty, hasAnyCtn, hasAnyTotal };
}

function normalizeRowRecord(r: Record<string, string>): PackingRow {
  const row = createEmptyRow();
  row.gw = String(r.gw ?? '');
  row.nw = String(r.nw ?? '');
  row.ctnNo = String(r.ctnNo ?? '');
  row.ctn = String(r.ctn ?? '');
  row.s = String(r.s ?? r.size_0 ?? '');
  row.m = String(r.m ?? r.size_1 ?? '');
  row.l = String(r.l ?? r.size_2 ?? '');
  row.xl = String(r.xl ?? r.size_3 ?? '');
  row.xxl = String(r.xxl ?? r.size_4 ?? '');
  row.total = String(r.total ?? '');
  return row;
}

function splitPayloadRows(rows: Record<string, string>[]): {
  rows1: PackingRow[];
  rows2: PackingRow[];
} {
  const r1: PackingRow[] = [];
  const r2: PackingRow[] = [];
  for (const raw of rows) {
    if (raw.__t === '2') {
      r2.push(normalizeRowRecord(raw));
    } else {
      r1.push(normalizeRowRecord(raw));
    }
  }
  while (r1.length < DEFAULT_TABLE_ROWS) r1.push(createEmptyRow());
  while (r2.length < DEFAULT_TABLE_ROWS) r2.push(createEmptyRow());
  return {
    rows1: r1.slice(0, MAX_TABLE_ROWS),
    rows2: r2.slice(0, MAX_TABLE_ROWS),
  };
}

function readRawFileAsBase64(file: File): Promise<{ mimeType: string; base64Data: string }> {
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

function readFileAsBase64(file: File): Promise<{ mimeType: string; base64Data: string }> {
  const isPdf =
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  const isImage =
    !isPdf &&
    (file.type.startsWith('image/') ||
      /\.(jpe?g|png|webp|bmp|gif|heic|heif)$/i.test(file.name));

  if (!isImage) {
    return readRawFileAsBase64(file);
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const MAX_DIM = 1024;
        let targetWidth = img.naturalWidth || img.width;
        let targetHeight = img.naturalHeight || img.height;

        if (targetWidth > MAX_DIM || targetHeight > MAX_DIM) {
          const scale = MAX_DIM / Math.max(targetWidth, targetHeight);
          targetWidth = Math.max(1, Math.round(targetWidth * scale));
          targetHeight = Math.max(1, Math.round(targetHeight * scale));
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          readRawFileAsBase64(file).then(resolve, reject);
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetWidth, targetHeight);
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        const commaIdx = dataUrl.indexOf(',');
        const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        URL.revokeObjectURL(objectUrl);
        resolve({ mimeType: 'image/jpeg', base64Data });
      } catch {
        URL.revokeObjectURL(objectUrl);
        readRawFileAsBase64(file).then(resolve, reject);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      readRawFileAsBase64(file).then(resolve, reject);
    };
    img.src = objectUrl;
  });
}

function buildPayloadFromState(s: SheetState): PackingListDataPayload {
  const t1 = computeTableRows(s.rows1);
  const t2 = computeTableRows(s.rows2);
  const combinedRows: Record<string, string>[] = [
    ...t1.computed.map((r) => ({ ...r, __t: '1' })),
    ...t2.computed.map((r) => ({ ...r, __t: '2' })),
  ].slice(0, 50);

  const combinedCtn = t1.totalCtn + t2.totalCtn;
  const combinedTotal = t1.totalQty + t2.totalQty;

  return {
    style: s.header.style,
    po: s.header.po,
    buyer: s.header.buyer,
    order: s.header.order,
    shipQty: s.header.shipQty,
    color: s.header.color,
    rowCount: combinedRows.length,
    sizes: [...DEFAULT_SIZES],
    sizeQtyValues: ['', '', '', '', ''],
    sizeCtnValues: ['', '', '', '', ''],
    columns: PACKING_TABLE_COLUMNS,
    rows: combinedRows,
    totalRow: {
      ctnNo: 'TOTAL',
      ctn: t1.hasAnyCtn || t2.hasAnyCtn ? formatSum(combinedCtn) : '',
      total: t1.hasAnyTotal || t2.hasAnyTotal ? formatSum(combinedTotal) : '',
    },
    totalDashRow: {},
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
  return (
    s.rows1.some((row) => Object.values(row).some((val) => val.trim() !== '')) ||
    s.rows2.some((row) => Object.values(row).some((val) => val.trim() !== ''))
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
          Array.isArray(parsed.rows1) &&
          Array.isArray(parsed.rows2) &&
          parsed.header
        ) {
          return {
            ...createInitialState(
              parsed.rows1.length || DEFAULT_TABLE_ROWS,
              parsed.rows2.length || DEFAULT_TABLE_ROWS
            ),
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
    return createInitialState(DEFAULT_TABLE_ROWS, DEFAULT_TABLE_ROWS);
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
  const [parsingStatus, setParsingStatus] = useState<string | null>(null);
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
          const { rows1, rows2 } = splitPayloadRows(cloudDraft.rows ?? []);
          setState({
            activeRecordId: cloudDraft.activeRecordId,
            zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cloudDraft.zoom || 100)),
            header: {
              buyer: cloudDraft.buyer,
              style: cloudDraft.style,
              po: cloudDraft.po,
              order: cloudDraft.order,
              shipQty: cloudDraft.shipQty,
              color: cloudDraft.color,
            },
            rows1,
            rows2,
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
    state.rows1.length,
    state.rows2.length,
    uploads.length,
    isParsing,
    parseError,
  ]);

  // TABLE 1 (PACKING-1 - ALL AUTO) live CTN NO range + TOTAL = CTN x (S+M+L+XL+XXL)
  const table1Calc = useMemo(() => computeTableRows(state.rows1), [state.rows1]);

  // TABLE 2 (PACKING-2 - MANUAL) live CTN NO range + TOTAL = CTN x (S+M+L+XL+XXL)
  const table2Calc = useMemo(() => computeTableRows(state.rows2), [state.rows2]);

  const applyParsedPackingList = (data: ParsedPackingListResponse) => {
    const extractedSizes = Array.isArray(data.sizes)
      ? data.sizes.map((s) => String(s ?? '').trim().toUpperCase()).filter(Boolean)
      : [];

    const sizeIndexMap: Record<(typeof SIZE_COL_KEYS)[number], number> = {
      s: extractedSizes.findIndex((x) => x === 'S' || x === 'SMALL'),
      m: extractedSizes.findIndex((x) => x === 'M' || x === 'MEDIUM'),
      l: extractedSizes.findIndex((x) => x === 'L' || x === 'LARGE'),
      xl: extractedSizes.findIndex((x) => x === 'XL'),
      xxl: extractedSizes.findIndex((x) => x === 'XXL' || x === '2XL'),
    };

    const hasExplicitSizeNames = Object.values(sizeIndexMap).some((idx) => idx >= 0);

    const extractedRows = Array.isArray(data.rows) ? data.rows : [];
    const mappedRows: PackingRow[] = [];

    for (const rawRow of extractedRows) {
      const ctnVal = cleanNumericStr(rawRow.ctn);
      const qArr = Array.isArray(rawRow.sizeQuantities)
        ? rawRow.sizeQuantities
        : [];

      const nextRow = createEmptyRow();
      nextRow.gw = cleanNumericStr(rawRow.gw);
      nextRow.nw = cleanNumericStr(rawRow.nw);
      nextRow.ctn = ctnVal;

      if (hasExplicitSizeNames) {
        SIZE_COL_KEYS.forEach((key) => {
          const idx = sizeIndexMap[key];
          if (idx >= 0 && idx < qArr.length) {
            nextRow[key] = cleanNumericStr(qArr[idx]);
          }
        });
      } else {
        SIZE_COL_KEYS.forEach((key, idx) => {
          if (idx < qArr.length) {
            nextRow[key] = cleanNumericStr(qArr[idx]);
          }
        });
      }

      const hasAnyValue =
        nextRow.gw !== '' ||
        nextRow.nw !== '' ||
        nextRow.ctn !== '' ||
        SIZE_COL_KEYS.some((k) => nextRow[k] !== '');
      if (hasAnyValue) {
        mappedRows.push(nextRow);
      }
    }

    const nextHeader: HeaderInfo = {
      buyer: String(data.header?.buyer ?? '').trim(),
      style: String(data.header?.style ?? '').trim(),
      po: String(data.header?.po ?? '').trim(),
      order: String(data.header?.order ?? '').trim(),
      shipQty:
        String(data.header?.shipQty ?? '').trim() ||
        String(data.totalRow?.total ?? '').trim(),
      color: String(data.header?.color ?? '').trim(),
    };

    setState((prev) => {
      const targetLen = Math.min(
        MAX_TABLE_ROWS,
        Math.max(DEFAULT_TABLE_ROWS, mappedRows.length)
      );
      const filledRows1: PackingRow[] = [
        ...mappedRows.slice(0, MAX_TABLE_ROWS),
        ...Array.from(
          { length: Math.max(0, targetLen - mappedRows.length) },
          () => createEmptyRow()
        ),
      ];
      return {
        ...prev,
        header: {
          buyer: nextHeader.buyer || prev.header.buyer,
          style: nextHeader.style || prev.header.style,
          po: nextHeader.po || prev.header.po,
          order: nextHeader.order || prev.header.order,
          shipQty: nextHeader.shipQty || prev.header.shipQty,
          color: nextHeader.color || prev.header.color,
        },
        rows1: filledRows1,
        localUpdatedAtMs: Date.now(),
      };
    });
  };

  const runAutoFill = async (itemsToParse: UploadedItem[]) => {
    if (itemsToParse.length === 0) return;
    setIsParsing(true);
    setParsingStatus('Reading photo & auto-filling PACKING-1 (CTN & Size Qty)...');
    setParseError(null);

    const requestFiles = itemsToParse.map((item) => ({
      name: item.name,
      mimeType: item.mimeType,
      base64Data: item.base64Data,
    }));

    const callParseApi = async (): Promise<{
      ok: boolean;
      status: number;
      payload: ParsedPackingListResponse | null;
      is503: boolean;
      errorMessage: string;
    }> => {
      const response = await fetch('/api/parse-packing-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: requestFiles }),
      });

      const rawText = await response.text();
      let payload: ParsedPackingListResponse | null = null;
      try {
        payload = rawText ? (JSON.parse(rawText) as ParsedPackingListResponse) : null;
      } catch {
        payload = null;
      }

      const rawError = payload?.error || rawText || '';
      const is503 =
        response.status === 503 ||
        /\b503\b|UNAVAILABLE|high demand|overloaded|Server busy/i.test(rawError);

      const cleanError = is503
        ? 'Server busy, 2 min por abar try korun'
        : rawError.trim().startsWith('{') || !rawError.trim()
        ? 'Could not extract packing list data. Please try again.'
        : rawError;

      return {
        ok: response.ok && Boolean(payload),
        status: response.status,
        payload,
        is503,
        errorMessage: cleanError,
      };
    };

    try {
      let attemptResult = await callParseApi();

      if (!attemptResult.ok && attemptResult.is503) {
        setParsingStatus('Server busy — retrying automatically in 10 seconds...');
        await new Promise((resolve) => setTimeout(resolve, 10000));
        setParsingStatus('Retrying photo upload...');
        attemptResult = await callParseApi();
      }

      if (!attemptResult.ok || !attemptResult.payload) {
        setParseError(
          attemptResult.is503
            ? 'Server busy, 2 min por abar try korun'
            : attemptResult.errorMessage
        );
        return;
      }

      applyParsedPackingList(attemptResult.payload);
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : '';
      const is503 = /\b503\b|UNAVAILABLE|high demand|overloaded|Server busy/i.test(rawMsg);
      if (is503) {
        setParseError('Server busy, 2 min por abar try korun');
      } else if (rawMsg && !rawMsg.trim().startsWith('{')) {
        setParseError(rawMsg);
      } else {
        setParseError('Failed to read packing list. Please try again.');
      }
    } finally {
      setIsParsing(false);
      setParsingStatus(null);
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
      await runAutoFill(newItems);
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

  const updateHeaderField = (field: keyof HeaderInfo, value: string) => {
    setState((prev) => ({
      ...prev,
      header: { ...prev.header, [field]: value },
      localUpdatedAtMs: Date.now(),
    }));
  };

  const updateTableRowCell = (
    tableKey: 'rows1' | 'rows2',
    rowIndex: number,
    colId: string,
    value: string
  ) => {
    setState((prev) => {
      const nextRows = [...prev[tableKey]];
      nextRows[rowIndex] = { ...nextRows[rowIndex], [colId]: value };
      return { ...prev, [tableKey]: nextRows, localUpdatedAtMs: Date.now() };
    });
  };

  const handleTableRowDelta = (tableKey: 'rows1' | 'rows2', delta: number) => {
    setState((prev) => {
      const curr = prev[tableKey];
      const nextCount = Math.min(
        MAX_TABLE_ROWS,
        Math.max(MIN_TABLE_ROWS, curr.length + delta)
      );
      if (nextCount === curr.length) return prev;
      const nextRows =
        nextCount > curr.length
          ? [
              ...curr,
              ...Array.from({ length: nextCount - curr.length }, () =>
                createEmptyRow()
              ),
            ]
          : curr.slice(0, nextCount);
      return {
        ...prev,
        [tableKey]: nextRows,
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

      const payload: PackingListDataPayload = buildPayloadFromState(current);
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
  }, [authUser, historyItems]);

  // DELETE button -> clears current working sheet + draft
  const handleDeleteCurrentSheet = async () => {
    setParseError(null);
    setSaveFeedback(null);
    for (const item of uploadsRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setUploads([]);

    const fresh = createInitialState(DEFAULT_TABLE_ROWS, DEFAULT_TABLE_ROWS);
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
    const { rows1, rows2 } = splitPayloadRows(record.rows ?? []);
    setState((prev) => ({
      ...prev,
      activeRecordId: record.id,
      header: {
        buyer: record.buyer,
        style: record.style,
        po: record.po,
        order: record.order,
        shipQty: record.shipQty,
        color: record.color,
      },
      rows1,
      rows2,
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

  const scale = state.zoom / 100;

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
      <header className="no-print sticky top-0 z-20 bg-blue-700 text-white border-b-2 border-blue-900 px-2.5 sm:px-5 py-2 shadow-sm">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-1.5 flex-nowrap">
          {/* Left: < Back + PACKING LIST */}
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                setAdminUnlocked(false);
                setActivePage('home');
              }}
              className="inline-flex items-center gap-0.5 px-2 py-1 text-xs font-bold text-white bg-blue-800 hover:bg-blue-900 border border-blue-500 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>

            <span className="text-xs sm:text-sm font-extrabold tracking-wide text-white truncate">
              PACKING LIST
            </span>
          </div>

          {/* Right: 5 Icon-Only Buttons (1. History, 2. Camera/Upload, 3. Printer/Print, 4. Trash/Delete red, 5. Save green) */}
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              aria-label="History"
              title={`History (${historyItems.length})`}
              onClick={() => setHistoryOpen(true)}
              className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-white bg-blue-800 hover:bg-blue-900 border border-blue-500 rounded-md transition-colors shrink-0 cursor-pointer"
            >
              <History className="w-4 h-4" />
            </button>

            <button
              type="button"
              aria-label="Upload"
              title="Upload"
              onClick={() => setPickerOpen(true)}
              disabled={isParsing}
              className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-orange-600 bg-white hover:bg-orange-50 border border-orange-300 rounded-md transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
            >
              {isParsing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Camera className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              aria-label="Print"
              title="Print"
              onClick={handlePrint}
              className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-blue-900 bg-white hover:bg-blue-50 border border-blue-200 rounded-md transition-colors shrink-0 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
            </button>

            <button
              type="button"
              aria-label="Delete"
              title="Delete"
              onClick={handleDeleteCurrentSheet}
              className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-white bg-red-600 hover:bg-red-700 border border-red-400 rounded-md transition-colors shrink-0 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              aria-label="Save"
              title="Save"
              disabled={isSaving}
              onClick={handleSaveToHistory}
              className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-white bg-emerald-600 hover:bg-emerald-700 border border-emerald-400 rounded-md transition-colors shrink-0 disabled:opacity-60 cursor-pointer"
            >
              {isSaving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : saveFeedback ? (
                <Check className="w-4 h-4" />
              ) : (
                <Save className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        {/* Inline Parsing / Save Feedback Banner (only visible when active) */}
        {(isParsing || parseError || saveFeedback) && (
          <div className="max-w-6xl mx-auto mt-2">
            {isParsing && (
              <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-900/70 border border-blue-400 rounded text-xs font-medium text-white">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>{parsingStatus || 'Reading photo & auto-filling PACKING-1 (CTN & Size Qty)...'}</span>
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
        className="print-container w-full overflow-auto pb-8 py-4 sm:py-6 px-2 sm:px-4"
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
            {/* Compact thumbnail preview strip ONLY if files were uploaded */}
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

            {/* 2. Header Fields: BUYER, STYLE, PO, ORDER, SHIP QTY, COLOUR */}
            <table className="ruler-table mb-[4mm]">
              <colgroup>
                <col className="w-1/2" />
                <col className="w-1/2" />
              </colgroup>
              <tbody>
                <tr className="bg-[#E0F2FE]" style={{ height: '7mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">BUYER :</span>
                      <input
                        type="text"
                        aria-label="Buyer"
                        value={state.header.buyer}
                        onChange={(e) => updateHeaderField('buyer', e.target.value)}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-semibold text-black pb-[1px]"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">ORDER :</span>
                      <input
                        type="text"
                        aria-label="Order"
                        value={state.header.order}
                        onChange={(e) => updateHeaderField('order', e.target.value)}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-semibold text-black pb-[1px]"
                      />
                    </div>
                  </td>
                </tr>
                <tr className="bg-[#E0F2FE]" style={{ height: '7mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">STYLE :</span>
                      <input
                        type="text"
                        aria-label="Style"
                        value={state.header.style}
                        onChange={(e) => updateHeaderField('style', e.target.value)}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-semibold text-black pb-[1px]"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">SHIP QTY :</span>
                      <input
                        type="text"
                        aria-label="Ship Quantity"
                        value={state.header.shipQty}
                        onChange={(e) => updateHeaderField('shipQty', e.target.value)}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-semibold text-black pb-[1px]"
                      />
                    </div>
                  </td>
                </tr>
                <tr className="bg-[#E0F2FE]" style={{ height: '7mm' }}>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">PO :</span>
                      <input
                        type="text"
                        aria-label="PO"
                        value={state.header.po}
                        onChange={(e) => updateHeaderField('po', e.target.value)}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-semibold text-black pb-[1px]"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-0.5 align-middle">
                    <div className="flex items-center gap-1.5 text-[10px] leading-none">
                      <span className="font-bold whitespace-nowrap">COLOUR :</span>
                      <input
                        type="text"
                        aria-label="Colour"
                        value={state.header.color}
                        onChange={(e) => updateHeaderField('color', e.target.value)}
                        className="w-full bg-transparent border-b border-black/75 outline-none text-[10px] font-semibold text-black pb-[1px]"
                      />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* 3. TABLE 1 - PACKING-1 - ALL AUTO (with Photo Upload Auto-Fill) */}
            <div className="mb-[5mm]">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-blue-50 border border-b-0 border-black px-2.5 py-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-extrabold tracking-wide text-blue-950">
                    PACKING-1 (ALL AUTO)
                  </span>
                </div>

                <div className="no-print flex items-center gap-1.5">

                  <button
                    type="button"
                    aria-label="Remove PACKING-1 row"
                    disabled={state.rows1.length <= MIN_TABLE_ROWS}
                    onClick={() => handleTableRowDelta('rows1', -1)}
                    className="w-6 h-6 inline-flex items-center justify-center rounded bg-white border border-blue-300 text-blue-900 hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="text-[10px] font-bold font-mono-tabular text-blue-950 min-w-[20px] text-center">
                    {state.rows1.length}
                  </span>
                  <button
                    type="button"
                    aria-label="Add PACKING-1 row"
                    disabled={state.rows1.length >= MAX_TABLE_ROWS}
                    onClick={() => handleTableRowDelta('rows1', 1)}
                    className="w-6 h-6 inline-flex items-center justify-center rounded bg-white border border-blue-300 text-blue-900 hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <table className="ruler-table font-mono-tabular">
                <colgroup>
                  {PACKING_TABLE_COLUMNS.map((col) => (
                    <col
                      key={col.id}
                      style={{
                        width:
                          col.id === 'ctnNo'
                            ? '12%'
                            : col.id === 'total'
                              ? '13%'
                              : col.id === 'xxl'
                                ? '10%'
                                : col.id === 'gw' || col.id === 'nw' || col.id === 'ctn'
                                  ? '9%'
                                  : '9.5%',
                      }}
                    />
                  ))}
                </colgroup>
                <thead>
                  <tr style={{ height: '7.2mm' }}>
                    {PACKING_TABLE_COLUMNS.map((col) => (
                      <th
                        key={col.id}
                        style={{ backgroundColor: '#1D4ED8', height: '7.2mm' }}
                        className="text-center text-[10px] font-extrabold text-white px-0.5 py-0 whitespace-nowrap"
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table1Calc.computed.map((row, rowIndex) => (
                    <tr key={rowIndex} className="bg-white" style={{ height: '7.2mm' }}>
                      {PACKING_TABLE_COLUMNS.map((col) => {
                        const isAuto = col.id === 'ctnNo' || col.id === 'total';
                        const cellVal = row[col.id] ?? '';
                        const isEmpty = cellVal.trim() === '';
                        return (
                          <td key={col.id} className="p-0 align-middle" style={{ height: '7.2mm' }}>
                            <input
                              type="text"
                              inputMode={isAuto ? undefined : 'decimal'}
                              readOnly={isAuto}
                              tabIndex={isAuto ? -1 : undefined}
                              aria-label={`PACKING-1 Row ${rowIndex + 1} ${col.label}`}
                              value={cellVal}
                              onChange={
                                isAuto
                                  ? undefined
                                  : (e) =>
                                      updateTableRowCell(
                                        'rows1',
                                        rowIndex,
                                        col.id,
                                        e.target.value
                                      )
                              }
                              style={{ height: '7.2mm' }}
                              className={`w-full block text-center text-[10px] text-black outline-none px-0.5 transition-colors ${
                                isAuto
                                  ? 'bg-slate-50 font-bold pointer-events-none select-none'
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

                  {/* PACKING-1 TOTAL Row */}
                  <tr className="bg-[#FDE047]" style={{ height: '8mm' }}>
                    <td className="text-center text-[10px] text-black px-0.5" />
                    <td className="text-center text-[10px] text-black px-0.5" />
                    <td className="text-center text-[10.5px] font-extrabold text-black px-0.5">
                      TOTAL
                    </td>
                    <td className="text-center text-[11px] font-extrabold text-black px-0.5">
                      {table1Calc.hasAnyCtn ? formatSum(table1Calc.totalCtn) : ''}
                    </td>
                    {SIZE_COL_KEYS.map((key) => (
                      <td key={key} className="text-center text-[10px] text-black px-0.5" />
                    ))}
                    <td className="text-center text-[11px] font-extrabold text-black px-0.5">
                      {table1Calc.hasAnyTotal ? formatSum(table1Calc.totalQty) : ''}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* 4. TABLE 2 - PACKING-2 - MANUAL */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50 border border-b-0 border-black px-2.5 py-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-extrabold tracking-wide text-emerald-950">
                    PACKING-2 (MANUAL)
                  </span>
                </div>

                <div className="no-print flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Remove PACKING-2 row"
                    disabled={state.rows2.length <= MIN_TABLE_ROWS}
                    onClick={() => handleTableRowDelta('rows2', -1)}
                    className="w-6 h-6 inline-flex items-center justify-center rounded bg-white border border-emerald-400 text-emerald-900 hover:bg-emerald-100 disabled:opacity-40 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="text-[10px] font-bold font-mono-tabular text-emerald-950 min-w-[20px] text-center">
                    {state.rows2.length}
                  </span>
                  <button
                    type="button"
                    aria-label="Add PACKING-2 row"
                    disabled={state.rows2.length >= MAX_TABLE_ROWS}
                    onClick={() => handleTableRowDelta('rows2', 1)}
                    className="w-6 h-6 inline-flex items-center justify-center rounded bg-white border border-emerald-400 text-emerald-900 hover:bg-emerald-100 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <table className="ruler-table font-mono-tabular">
                <colgroup>
                  {PACKING_TABLE_COLUMNS.map((col) => (
                    <col
                      key={col.id}
                      style={{
                        width:
                          col.id === 'ctnNo'
                            ? '12%'
                            : col.id === 'total'
                              ? '13%'
                              : col.id === 'xxl'
                                ? '10%'
                                : col.id === 'gw' || col.id === 'nw' || col.id === 'ctn'
                                  ? '9%'
                                  : '9.5%',
                      }}
                    />
                  ))}
                </colgroup>
                <thead>
                  <tr style={{ height: '7.2mm' }}>
                    {PACKING_TABLE_COLUMNS.map((col) => (
                      <th
                        key={col.id}
                        style={{ backgroundColor: '#15803D', height: '7.2mm' }}
                        className="text-center text-[10px] font-extrabold text-white px-0.5 py-0 whitespace-nowrap"
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table2Calc.computed.map((row, rowIndex) => (
                    <tr key={rowIndex} className="bg-white" style={{ height: '7.2mm' }}>
                      {PACKING_TABLE_COLUMNS.map((col) => {
                        const isAuto = col.id === 'ctnNo' || col.id === 'total';
                        const cellVal = row[col.id] ?? '';
                        const isEmpty = cellVal.trim() === '';
                        return (
                          <td key={col.id} className="p-0 align-middle" style={{ height: '7.2mm' }}>
                            <input
                              type="text"
                              inputMode={isAuto ? undefined : 'decimal'}
                              readOnly={isAuto}
                              tabIndex={isAuto ? -1 : undefined}
                              aria-label={`PACKING-2 Row ${rowIndex + 1} ${col.label}`}
                              value={cellVal}
                              onChange={
                                isAuto
                                  ? undefined
                                  : (e) =>
                                      updateTableRowCell(
                                        'rows2',
                                        rowIndex,
                                        col.id,
                                        e.target.value
                                      )
                              }
                              style={{ height: '7.2mm' }}
                              className={`w-full block text-center text-[10px] text-black outline-none px-0.5 transition-colors ${
                                isAuto
                                  ? 'bg-slate-50 font-bold pointer-events-none select-none'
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

                  {/* PACKING-2 TOTAL Row */}
                  <tr className="bg-[#FDE047]" style={{ height: '8mm' }}>
                    <td className="text-center text-[10px] text-black px-0.5" />
                    <td className="text-center text-[10px] text-black px-0.5" />
                    <td className="text-center text-[10.5px] font-extrabold text-black px-0.5">
                      TOTAL
                    </td>
                    <td className="text-center text-[11px] font-extrabold text-black px-0.5">
                      {table2Calc.hasAnyCtn ? formatSum(table2Calc.totalCtn) : ''}
                    </td>
                    {SIZE_COL_KEYS.map((key) => (
                      <td key={key} className="text-center text-[10px] text-black px-0.5" />
                    ))}
                    <td className="text-center text-[11px] font-extrabold text-black px-0.5">
                      {table2Calc.hasAnyTotal ? formatSum(table2Calc.totalQty) : ''}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </main>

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
