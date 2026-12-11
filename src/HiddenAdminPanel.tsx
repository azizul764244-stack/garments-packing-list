import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Ban,
  Check,
  CheckCircle2,
  ClipboardList,
  Crown,
  Download,
  Edit3,
  FolderOpen,
  KeyRound,
  Lock,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  Users,
  Wallet,
  Warehouse,
  X,
  XCircle,
} from 'lucide-react';
import {
  adminAdjustUserExpiryDays,
  adminApprovePaymentRequest,
  adminRejectPaymentRequest,
  adminSetUserExpiryDate,
  adminToggleUserBlocked,
  adminToggleUserLifetimeFree,
  computeEffectiveExpiresAtMs,
  formatRecordFileName,
  getRemainingDays,
  isAdminEmail,
  isUserAccessActive,
  saveAppSettings,
  subscribeAllPaymentRequestsForAdmin,
  subscribeAllUsersForAdmin,
} from './firebase';
import type {
  AppSettingsConfig,
  PaymentRequestRecord,
  SavedPackingList,
  UserProfileRecord,
} from './firebase';
import {
  formatStoreFileName,
  getStoreRecordTotalQty,
  loadStoreHistory,
  parseCleanNumber,
  saveStoreHistory,
} from './StoreListPage';
import type { SavedStoreRecord } from './StoreListPage';

const PASS_STORAGE_KEY = 'gsw_vault_cfg_v1';
const DEFAULT_PIN = '1234';
const PASS_SALT = 'gsw-2026-salt::';

async function hashSecret(value: string): Promise<string> {
  const input = `${PASS_SALT}${value}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fb_${(h >>> 0).toString(16)}`;
}

async function verifyPasscode(candidate: string): Promise<boolean> {
  let storedHash: string | null = null;
  try {
    storedHash = localStorage.getItem(PASS_STORAGE_KEY);
  } catch {
    storedHash = null;
  }
  const candidateHash = await hashSecret(candidate);
  if (storedHash) {
    return candidateHash === storedHash;
  }
  const defaultHash = await hashSecret(DEFAULT_PIN);
  return candidateHash === defaultHash;
}

async function storeNewPasscode(newPass: string): Promise<void> {
  const hash = await hashSecret(newPass);
  try {
    localStorage.setItem(PASS_STORAGE_KEY, hash);
  } catch {
    // Ignore storage error
  }
}

function formatQty(val: number): string {
  if (Number.isInteger(val)) return val.toLocaleString();
  return val.toFixed(2).replace(/\.?0+$/, '');
}

function formatIsoDate(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isSameLocalDay(ms: number, now: Date): boolean {
  const d = new Date(ms);
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function isDateTextToday(dateStr: string, now: Date): boolean {
  const raw = dateStr.trim();
  if (!raw) return false;
  const todayIso = formatIsoDate(now.getTime());
  if (raw === todayIso) return true;

  const parts = raw.split(/[/-]/).map((p) => p.trim());
  if (parts.length === 3 && parts.every((p) => /^\d+$/.test(p))) {
    const [a, b, c] = parts.map(Number);
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    if (a === y && b === m && c === d) return true;
    if ((c === y || c === y % 100) && b === m && a === d) return true;
    if ((c === y || c === y % 100) && a === m && b === d) return true;
  }

  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) {
    return isSameLocalDay(parsed, now);
  }
  return false;
}

function getPackingTotalQty(item: SavedPackingList): number {
  const fromTotalRow = parseCleanNumber(item.totalRow?.total ?? '');
  if (fromTotalRow !== null && fromTotalRow > 0) return fromTotalRow;

  const sizeCols = item.columns.filter((c) => c.isSize);
  let tableSum = 0;
  let hasTableVal = false;
  for (const row of item.rows) {
    const rowTotal = parseCleanNumber(row.total ?? '');
    if (rowTotal !== null) {
      hasTableVal = true;
      tableSum += rowTotal;
      continue;
    }
    for (const col of sizeCols) {
      const v = parseCleanNumber(row[col.id] ?? '');
      if (v !== null) {
        hasTableVal = true;
        tableSum += v;
      }
    }
  }
  if (hasTableVal) return tableSum;

  const fromShipQty = parseCleanNumber(item.shipQty ?? '');
  if (fromShipQty !== null) return fromShipQty;

  let sizeQtySum = 0;
  for (const v of item.sizeQtyValues ?? []) {
    const n = parseCleanNumber(v);
    if (n !== null) sizeQtySum += n;
  }
  return sizeQtySum;
}

function getStoreTotalQty(item: SavedStoreRecord): number {
  return getStoreRecordTotalQty(item);
}

type UnifiedRecord =
  | {
      kind: 'packing';
      id: string;
      dateLabel: string;
      altDateLabel: string;
      buyer: string;
      style: string;
      po: string;
      title: string;
      totalQty: number;
      updatedAtMs: number;
      raw: SavedPackingList;
    }
  | {
      kind: 'store';
      id: string;
      dateLabel: string;
      altDateLabel: string;
      buyer: string;
      style: string;
      po: string;
      title: string;
      totalQty: number;
      updatedAtMs: number;
      raw: SavedStoreRecord;
    };

export function SecretPasswordModal({
  onSuccess,
  onClose,
}: {
  onSuccess: () => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [closingOnError, setClosingOnError] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (closingOnError) return;

    const ok = await verifyPasscode(password);
    if (ok) {
      setPassword('');
      onSuccess();
    } else {
      setErrorMsg('Wrong Password');
      setClosingOnError(true);
      window.setTimeout(() => {
        onClose();
      }, 850);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-xs p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-slate-900">Enter Password</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-7 h-7 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            ref={inputRef}
            type="password"
            value={password}
            disabled={closingOnError}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            autoComplete="current-password"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md outline-none focus:border-blue-600"
          />

          {errorMsg && (
            <p className="text-xs font-semibold text-red-600">{errorMsg}</p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={closingOnError}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md"
            >
              Continue
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function HiddenAdminPanel({
  authUser,
  appSettings,
  packingItems,
  onOpenPacking,
  onUpdatePacking,
  onDeletePacking,
  onOpenStore,
  onBackHome,
  onLockAndExit,
}: {
  authUser: User | null;
  appSettings: AppSettingsConfig;
  packingItems: SavedPackingList[];
  onOpenPacking: (record: SavedPackingList) => void;
  onUpdatePacking: (record: SavedPackingList) => Promise<void>;
  onDeletePacking: (recordId: string) => Promise<void>;
  onOpenStore: (record: SavedStoreRecord) => void;
  onBackHome: () => void;
  onLockAndExit: () => void;
}) {
  const [adminTab, setAdminTab] = useState<
    'payments' | 'users' | 'settings' | 'sheets'
  >('payments');

  // Cloud Admin State (Users, Payments, Settings)
  const isOwnerAdmin = isAdminEmail(authUser?.email);
  const [allUsers, setAllUsers] = useState<UserProfileRecord[]>([]);
  const [allPayments, setAllPayments] = useState<PaymentRequestRecord[]>([]);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Payment Tab Filter/Search
  const [payFilter, setPayFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [paySearch, setPaySearch] = useState('');

  // Users Tab Filter/Search & Custom Days Modal
  const [userSearch, setUserSearch] = useState('');
  const [customDaysInput, setCustomDaysInput] = useState<Record<string, string>>({});

  // Settings Tab State
  const [settingsForm, setSettingsForm] = useState({
    bkashNumber: appSettings.bkashNumber,
    nagadNumber: appSettings.nagadNumber,
    price1Month: String(appSettings.price1Month),
    price3Months: String(appSettings.price3Months),
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Existing Local/Cloud Sheets Archive State
  const [storeItems, setStoreItems] = useState<SavedStoreRecord[]>(loadStoreHistory);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'packing' | 'store'>('all');

  const [editingEntry, setEditingEntry] = useState<UnifiedRecord | null>(null);
  const [editForm, setEditForm] = useState({
    buyer: '',
    style: '',
    po: '',
    extra1: '', // order (packing) or date (store)
    extra2: '', // shipQty (packing) or color (store)
  });
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState<UnifiedRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
  const [pwStatus, setPwStatus] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  useEffect(() => {
    setStoreItems(loadStoreHistory());
  }, []);

  useEffect(() => {
    setSettingsForm({
      bkashNumber: appSettings.bkashNumber,
      nagadNumber: appSettings.nagadNumber,
      price1Month: String(appSettings.price1Month),
      price3Months: String(appSettings.price3Months),
    });
  }, [appSettings]);

  // Subscribe to all users and all payments when logged in as Owner Admin
  useEffect(() => {
    if (!authUser || !isOwnerAdmin) return;
    setCloudError(null);
    const unsubUsers = subscribeAllUsersForAdmin(
      (users) => setAllUsers(users),
      (err) => setCloudError(err.message)
    );
    const unsubPayments = subscribeAllPaymentRequestsForAdmin(
      (reqs) => setAllPayments(reqs),
      (err) => setCloudError(err.message)
    );
    return () => {
      unsubUsers();
      unsubPayments();
    };
  }, [authUser, isOwnerAdmin]);

  const showToast = (msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => setActionToast(null), 2600);
  };

  const pendingPaymentsCount = useMemo(
    () => allPayments.filter((p) => p.status === 'pending').length,
    [allPayments]
  );

  const usersById = useMemo(() => {
    const map = new Map<string, UserProfileRecord>();
    for (const u of allUsers) {
      map.set(u.uid, u);
    }
    return map;
  }, [allUsers]);

  const filteredPayments = useMemo(() => {
    const q = paySearch.trim().toLowerCase();
    return allPayments.filter((p) => {
      if (payFilter !== 'all' && p.status !== payFilter) return false;
      if (!q) return true;
      return (
        p.trxId.toLowerCase().includes(q) ||
        p.userEmail.toLowerCase().includes(q) ||
        p.userName.toLowerCase().includes(q) ||
        p.senderNumber.toLowerCase().includes(q) ||
        p.method.toLowerCase().includes(q)
      );
    });
  }, [allPayments, payFilter, paySearch]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return allUsers;
    return allUsers.filter(
      (u) =>
        u.email.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.referCode.toLowerCase().includes(q)
    );
  }, [allUsers, userSearch]);

  const dashboardStats = useMemo(() => {
    const now = new Date();
    let todayPackingQty = 0;
    for (const item of packingItems) {
      if (isSameLocalDay(item.updatedAtMs, now)) {
        todayPackingQty += getPackingTotalQty(item);
      }
    }

    let todayStoreQty = 0;
    for (const item of storeItems) {
      if (
        isSameLocalDay(item.updatedAtMs, now) ||
        isDateTextToday(item.header.date, now)
      ) {
        todayStoreQty += getStoreTotalQty(item);
      }
    }

    return {
      todayPackingQty,
      todayStoreQty,
      totalPackingCount: packingItems.length,
      totalStoreCount: storeItems.length,
    };
  }, [packingItems, storeItems]);

  const unifiedList = useMemo<UnifiedRecord[]>(() => {
    const packingRows: UnifiedRecord[] = packingItems.map((item) => ({
      kind: 'packing',
      id: item.id,
      dateLabel: formatIsoDate(item.updatedAtMs),
      altDateLabel: new Date(item.updatedAtMs).toLocaleDateString(),
      buyer: item.buyer || '-',
      style: item.style || '-',
      po: item.po || '-',
      title: item.fileName,
      totalQty: getPackingTotalQty(item),
      updatedAtMs: item.updatedAtMs,
      raw: item,
    }));

    const storeRows: UnifiedRecord[] = storeItems.map((item) => {
      const iso = formatIsoDate(item.updatedAtMs);
      const customDate = item.header.date.trim();
      return {
        kind: 'store',
        id: item.id,
        dateLabel: customDate || iso,
        altDateLabel: `${iso} ${new Date(item.updatedAtMs).toLocaleDateString()}`,
        buyer: item.header.buyer || '-',
        style: item.style || item.header.style || '-',
        po: item.po || item.header.po || '-',
        title: item.fileName,
        totalQty: getStoreTotalQty(item),
        updatedAtMs: item.updatedAtMs,
        raw: item,
      };
    });

    return [...packingRows, ...storeRows].sort(
      (a, b) => b.updatedAtMs - a.updatedAtMs
    );
  }, [packingItems, storeItems]);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unifiedList.filter((entry) => {
      if (typeFilter !== 'all' && entry.kind !== typeFilter) return false;
      if (!q) return true;
      return (
        entry.dateLabel.toLowerCase().includes(q) ||
        entry.altDateLabel.toLowerCase().includes(q) ||
        entry.buyer.toLowerCase().includes(q) ||
        entry.style.toLowerCase().includes(q) ||
        entry.po.toLowerCase().includes(q) ||
        entry.title.toLowerCase().includes(q)
      );
    });
  }, [unifiedList, typeFilter, searchQuery]);

  const handleApprovePayment = async (req: PaymentRequestRecord) => {
    setBusyId(req.id);
    try {
      await adminApprovePaymentRequest(req, usersById.get(req.userId));
      showToast(`Approved TrxID ${req.trxId} (+${req.durationDays} days)`);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Approve failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectPayment = async (req: PaymentRequestRecord) => {
    setBusyId(req.id);
    try {
      await adminRejectPaymentRequest(req.id);
      showToast(`Rejected TrxID ${req.trxId}`);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Reject failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleLifetime = async (u: UserProfileRecord) => {
    setBusyId(u.uid);
    try {
      const next = !u.lifetimeFree;
      await adminToggleUserLifetimeFree(u.uid, next);
      showToast(
        next
          ? `${u.email} -> LIFETIME FREE চালু করা হয়েছে`
          : `${u.email} -> Lifetime Free বন্ধ করা হয়েছে`
      );
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to update user.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleBlock = async (u: UserProfileRecord) => {
    setBusyId(u.uid);
    try {
      const next = !u.isBlocked;
      await adminToggleUserBlocked(u.uid, next);
      showToast(next ? `${u.email} Blocked` : `${u.email} Unblocked`);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to update block.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAdjustDays = async (u: UserProfileRecord, deltaDays: number) => {
    if (!Number.isFinite(deltaDays) || deltaDays === 0) return;
    setBusyId(u.uid);
    try {
      await adminAdjustUserExpiryDays(u, deltaDays);
      showToast(
        `${u.email}: ${deltaDays > 0 ? `+${deltaDays}` : deltaDays} দিন আপডেট হয়েছে`
      );
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to update days.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSetExpiryDate = async (u: UserProfileRecord, isoDate: string) => {
    if (!isoDate) return;
    const ms = Date.parse(`${isoDate}T23:59:59`);
    if (Number.isNaN(ms)) return;
    setBusyId(u.uid);
    try {
      await adminSetUserExpiryDate(u, ms);
      showToast(`${u.email} মেয়াদ তারিখ: ${isoDate}`);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to set date.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await saveAppSettings({
        bkashNumber: settingsForm.bkashNumber,
        nagadNumber: settingsForm.nagadNumber,
        price1Month: Number(settingsForm.price1Month) || 200,
        price3Months: Number(settingsForm.price3Months) || 500,
      });
      showToast('বিকাশ / নগদ নাম্বার ও প্যাকেজের দাম সেভ হয়েছে!');
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const openEditModal = (entry: UnifiedRecord) => {
    setEditingEntry(entry);
    if (entry.kind === 'packing') {
      setEditForm({
        buyer: entry.raw.buyer,
        style: entry.raw.style,
        po: entry.raw.po,
        extra1: entry.raw.order,
        extra2: entry.raw.shipQty,
      });
    } else {
      setEditForm({
        buyer: entry.raw.header.buyer,
        style: entry.raw.header.style || entry.raw.style,
        po: entry.raw.header.po || entry.raw.po,
        extra1: entry.raw.header.date,
        extra2: entry.raw.header.color,
      });
    }
  };

  const handleSaveQuickEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingEntry) return;
    setIsSavingEdit(true);

    try {
      if (editingEntry.kind === 'packing') {
        const updated: SavedPackingList = {
          ...editingEntry.raw,
          buyer: editForm.buyer.trim(),
          style: editForm.style.trim(),
          po: editForm.po.trim(),
          order: editForm.extra1.trim(),
          shipQty: editForm.extra2.trim(),
          fileName: formatRecordFileName(editForm.style, editForm.po),
          updatedAtMs: Date.now(),
        };
        await onUpdatePacking(updated);
      } else {
        const nextBuyer = editForm.buyer.trim();
        const nextStyle = editForm.style.trim();
        const nextPo = editForm.po.trim();
        const nextDate = editForm.extra1.trim();
        const nextColor = editForm.extra2.trim();
        const updated: SavedStoreRecord = {
          ...editingEntry.raw,
          style: nextStyle,
          po: nextPo,
          fileName: formatStoreFileName(nextBuyer, nextStyle, nextPo, nextDate),
          header: {
            ...editingEntry.raw.header,
            buyer: nextBuyer,
            style: nextStyle,
            po: nextPo,
            date: nextDate,
            color: nextColor,
          },
          updatedAtMs: Date.now(),
        };
        setStoreItems((prev) => {
          const next = [updated, ...prev.filter((r) => r.id !== updated.id)].sort(
            (a, b) => b.updatedAtMs - a.updatedAtMs
          );
          saveStoreHistory(next);
          return next;
        });
      }
      setEditingEntry(null);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteEntry) return;
    setIsDeleting(true);
    try {
      if (confirmDeleteEntry.kind === 'packing') {
        await onDeletePacking(confirmDeleteEntry.id);
      } else {
        setStoreItems((prev) => {
          const next = prev.filter((r) => r.id !== confirmDeleteEntry.id);
          saveStoreHistory(next);
          return next;
        });
      }
      setConfirmDeleteEntry(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwStatus(null);

    const validCurrent = await verifyPasscode(pwForm.current);
    if (!validCurrent) {
      setPwStatus({ type: 'error', text: 'Current password is incorrect.' });
      return;
    }
    if (pwForm.next.trim().length < 4) {
      setPwStatus({ type: 'error', text: 'New password must be at least 4 characters.' });
      return;
    }
    if (pwForm.next !== pwForm.confirm) {
      setPwStatus({ type: 'error', text: 'New passwords do not match.' });
      return;
    }

    await storeNewPasscode(pwForm.next);
    setPwForm({ current: '', next: '', confirm: '' });
    setPwStatus({ type: 'ok', text: 'Password updated successfully.' });
    window.setTimeout(() => {
      setPasswordModalOpen(false);
      setPwStatus(null);
    }, 1000);
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 pb-10">
      {/* Header */}
      <header className="bg-slate-900 text-white border-b border-slate-700 px-4 sm:px-6 py-3 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-900 bg-white hover:bg-slate-100 rounded-md transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Home
            </button>
            <h1 className="text-base sm:text-lg font-extrabold tracking-tight">
              Admin Control Panel
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPwStatus(null);
                setPwForm({ current: '', next: '', confirm: '' });
                setPasswordModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-md transition-colors"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Change PIN
            </button>

            <button
              type="button"
              onClick={onLockAndExit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock &amp; Exit
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-3 sm:px-6 py-5 space-y-5">
        {!isOwnerAdmin && (
          <div className="bg-amber-50 border-2 border-amber-400 rounded-lg p-3.5 text-xs font-bold text-amber-950 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>
              ক্লাউড ইউজার লিস্ট, TrxID Approve/Reject, Lifetime Free এবং বিকাশ/নগদ সেটিংস কন্ট্রোল করতে Owner Gmail (kolija7642@gmail.com) দিয়ে Google Login করুন।
            </span>
          </div>
        )}

        {cloudError && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-3 text-xs font-semibold text-red-800 flex items-center justify-between gap-2">
            <span className="break-all">{cloudError}</span>
            <button
              type="button"
              onClick={() => setCloudError(null)}
              className="text-red-700 hover:text-red-900 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {actionToast && (
          <div className="bg-emerald-600 text-white rounded-lg px-4 py-2.5 text-xs font-extrabold shadow-md flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{actionToast}</span>
          </div>
        )}

        {/* Admin Navigation Tabs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() => setAdminTab('payments')}
            className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border-2 text-xs font-extrabold transition-colors cursor-pointer ${
              adminTab === 'payments'
                ? 'bg-blue-700 text-white border-blue-900 shadow-sm'
                : 'bg-white text-slate-800 border-slate-300 hover:border-blue-400'
            }`}
          >
            <Wallet className="w-4 h-4" />
            <span>TrxID পেমেন্ট</span>
            {pendingPaymentsCount > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-orange-500 text-white">
                {pendingPaymentsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('users')}
            className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border-2 text-xs font-extrabold transition-colors cursor-pointer ${
              adminTab === 'users'
                ? 'bg-emerald-700 text-white border-emerald-900 shadow-sm'
                : 'bg-white text-slate-800 border-slate-300 hover:border-emerald-400'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>ইউজার লিস্ট ({allUsers.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('settings')}
            className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border-2 text-xs font-extrabold transition-colors cursor-pointer ${
              adminTab === 'settings'
                ? 'bg-purple-700 text-white border-purple-900 shadow-sm'
                : 'bg-white text-slate-800 border-slate-300 hover:border-purple-400'
            }`}
          >
            <Settings className="w-4 h-4" />
            <span>নাম্বার ও দাম</span>
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('sheets')}
            className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border-2 text-xs font-extrabold transition-colors cursor-pointer ${
              adminTab === 'sheets'
                ? 'bg-slate-900 text-white border-slate-950 shadow-sm'
                : 'bg-white text-slate-800 border-slate-300 hover:border-slate-500'
            }`}
          >
            <ClipboardList className="w-4 h-4" />
            <span>Sheets Data</span>
          </button>
        </div>

        {/* TAB 1: PAYMENTS (TrxID Approve / Reject) */}
        {adminTab === 'payments' && (
          <section className="bg-white border border-slate-300 rounded-xl overflow-hidden shadow-xs">
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Send Money পেমেন্ট / TrxID লিস্ট
                </h2>
                <p className="text-xs text-slate-500">
                  TrxID যাচাই করে Approve করলে ইউজারের মেয়াদ সাথে সাথে চালু/যুক্ত হবে
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 sm:w-56">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={paySearch}
                    onChange={(e) => setPaySearch(e.target.value)}
                    placeholder="Search TrxID, Email..."
                    className="w-full pl-8 pr-7 py-1.5 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md outline-none focus:bg-white focus:border-blue-600"
                  />
                </div>

                <div className="inline-flex border border-slate-300 rounded-md overflow-hidden bg-slate-100">
                  {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setPayFilter(st)}
                      className={`px-2.5 py-1.5 text-[11px] font-bold uppercase transition-colors ${
                        payFilter === st
                          ? 'bg-blue-700 text-white'
                          : 'text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="divide-y divide-slate-200">
              {filteredPayments.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  কোনো পেমেন্ট রিকোয়েস্ট পাওয়া যায়নি।
                </div>
              ) : (
                filteredPayments.map((req) => (
                  <div
                    key={req.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-extrabold uppercase rounded ${
                            req.method === 'bkash'
                              ? 'bg-pink-100 text-pink-800 border border-pink-300'
                              : 'bg-orange-100 text-orange-800 border border-orange-300'
                          }`}
                        >
                          {req.method} Send Money
                        </span>
                        <span className="text-sm font-extrabold font-mono-tabular text-slate-950">
                          TrxID: {req.trxId}
                        </span>
                        <span className="px-2 py-0.5 text-[11px] font-extrabold bg-blue-100 text-blue-900 rounded">
                          {req.packageType === '3m' ? '৩ মাস (৯০ দিন)' : '১ মাস (৩০ দিন)'} · ৳{req.amountTk}
                        </span>
                      </div>

                      <div className="text-xs font-semibold text-slate-800">
                        User: {req.userEmail || req.userId}
                        {req.userName ? ` (${req.userName})` : ''}
                      </div>

                      <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3">
                        <span>Sender: {req.senderNumber || '-'}</span>
                        <span>To: {req.receiverNumber}</span>
                        <span>{new Date(req.createdAtMs).toLocaleString()}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {req.status === 'pending' ? (
                        <>
                          <button
                            type="button"
                            disabled={busyId === req.id}
                            onClick={() => void handleApprovePayment(req)}
                            className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-extrabold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-md cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busyId === req.id}
                            onClick={() => void handleRejectPayment(req)}
                            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-extrabold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-md cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </>
                      ) : (
                        <span
                          className={`px-3 py-1.5 text-xs font-extrabold uppercase rounded-md ${
                            req.status === 'approved'
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                              : 'bg-red-100 text-red-800 border border-red-300'
                          }`}
                        >
                          {req.status}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* TAB 2: USERS LIST, EXPIRY CONTROL, LIFETIME FREE & BLOCK */}
        {adminTab === 'users' && (
          <section className="bg-white border border-slate-300 rounded-xl overflow-hidden shadow-xs">
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  সব ইউজার লিস্ট ও মেয়াদ কন্ট্রোল ({filteredUsers.length})
                </h2>
                <p className="text-xs text-slate-500">
                  LIFETIME FREE টিক দিন, মেয়াদ বাড়ান/কমান বা কাউকে Block করুন
                </p>
              </div>

              <div className="relative sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search Gmail, Name, Refer Code..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md outline-none focus:bg-white focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="divide-y divide-slate-200">
              {filteredUsers.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  কোনো ইউজার পাওয়া যায়নি।
                </div>
              ) : (
                filteredUsers.map((u) => {
                  const effMs = computeEffectiveExpiresAtMs(u);
                  const effIso = formatIsoDate(effMs);
                  const remDays = getRemainingDays(u);
                  const active = isUserAccessActive(u);
                  const isBusy = busyId === u.uid;
                  const customDaysVal = customDaysInput[u.uid] ?? '';

                  return (
                    <div key={u.uid} className="p-4 space-y-3 hover:bg-slate-50/70">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-extrabold text-slate-950">
                              {u.email || u.uid}
                            </span>
                            {u.lifetimeFree && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-400 rounded">
                                <Crown className="w-3 h-3" />
                                LIFETIME FREE
                              </span>
                            )}
                            {u.isBlocked && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-extrabold bg-red-600 text-white rounded">
                                BLOCKED
                              </span>
                            )}
                            {!u.lifetimeFree && !u.isBlocked && (
                              <span
                                className={`px-2 py-0.5 text-[10px] font-extrabold rounded ${
                                  active
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-red-100 text-red-800 border border-red-300'
                                }`}
                              >
                                {active ? `${remDays} দিন বাকি` : 'EXPIRED'}
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>Name: {u.displayName || '-'}</span>
                            <span>Refer Code: <strong className="font-mono-tabular">{u.referCode}</strong></span>
                            <span>
                              Refers: <strong>{u.referralCount}</strong> (+{u.referralBonusDays}d)
                            </span>
                            <span>
                              মেয়াদ শেষ: <strong className="font-mono-tabular">{u.lifetimeFree ? 'সারাজীবন' : effIso}</strong>
                            </span>
                          </div>
                        </div>

                        {/* LIFETIME FREE Checkbox + Block Toggle */}
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border-2 border-amber-400 bg-amber-50 text-xs font-extrabold text-amber-950 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              disabled={isBusy}
                              checked={u.lifetimeFree}
                              onChange={() => void handleToggleLifetime(u)}
                              className="w-4 h-4 accent-amber-600 cursor-pointer"
                            />
                            LIFETIME FREE
                          </label>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleBlock(u)}
                            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-extrabold cursor-pointer ${
                              u.isBlocked
                                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                : 'bg-red-100 hover:bg-red-200 text-red-800 border border-red-300'
                            }`}
                          >
                            <Ban className="w-3.5 h-3.5" />
                            {u.isBlocked ? 'Unblock' : 'Block'}
                          </button>
                        </div>
                      </div>

                      {/* Expiry Adjust Controls */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[11px] font-bold text-slate-600 mr-1">
                          মেয়াদ কন্ট্রোল:
                        </span>
                        {[
                          { label: '+7 দিন', d: 7, cls: 'bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-emerald-100' },
                          { label: '+1 মাস (30d)', d: 30, cls: 'bg-blue-50 border-blue-300 text-blue-900 hover:bg-blue-100' },
                          { label: '+3 মাস (90d)', d: 90, cls: 'bg-indigo-50 border-indigo-300 text-indigo-900 hover:bg-indigo-100' },
                          { label: '-7 দিন', d: -7, cls: 'bg-red-50 border-red-300 text-red-800 hover:bg-red-100' },
                          { label: '-30 দিন', d: -30, cls: 'bg-red-50 border-red-300 text-red-800 hover:bg-red-100' },
                        ].map((btn) => (
                          <button
                            key={btn.label}
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAdjustDays(u, btn.d)}
                            className={`px-2 py-1 text-[11px] font-bold border rounded cursor-pointer disabled:opacity-50 ${btn.cls}`}
                          >
                            {btn.label}
                          </button>
                        ))}

                        {/* Custom +/- days */}
                        <div className="inline-flex items-center gap-1 ml-1">
                          <input
                            type="number"
                            placeholder="+/- দিন"
                            value={customDaysVal}
                            onChange={(e) =>
                              setCustomDaysInput((prev) => ({
                                ...prev,
                                [u.uid]: e.target.value,
                              }))
                            }
                            className="w-20 px-2 py-1 text-[11px] font-bold border border-slate-300 rounded bg-white outline-none focus:border-blue-600"
                          />
                          <button
                            type="button"
                            disabled={isBusy || !customDaysVal}
                            onClick={() => {
                              const parsed = Number(customDaysVal);
                              if (Number.isFinite(parsed) && parsed !== 0) {
                                void handleAdjustDays(u, Math.round(parsed));
                                setCustomDaysInput((prev) => ({ ...prev, [u.uid]: '' }));
                              }
                            }}
                            className="px-2 py-1 text-[11px] font-bold bg-slate-800 text-white rounded hover:bg-slate-900 disabled:opacity-40 cursor-pointer"
                          >
                            Apply
                          </button>
                        </div>

                        {/* Exact Expiry Date Picker */}
                        <div className="inline-flex items-center gap-1 ml-1">
                          <span className="text-[10px] font-bold text-slate-500">
                            Date:
                          </span>
                          <input
                            type="date"
                            value={effIso}
                            disabled={isBusy}
                            onChange={(e) => void handleSetExpiryDate(u, e.target.value)}
                            className="px-1.5 py-0.5 text-[11px] font-mono-tabular border border-slate-300 rounded bg-white"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* TAB 3: SETTINGS (bKash / Nagad Send Money Numbers & 200 / 500 Prices) */}
        {adminTab === 'settings' && (
          <section className="bg-white border border-slate-300 rounded-xl p-5 shadow-xs max-w-xl">
            <h2 className="text-base font-extrabold text-slate-900 mb-1">
              বিকাশ / নগদ নাম্বার ও প্যাকেজ দাম পরিবর্তন
            </h2>
            <p className="text-xs text-slate-500 mb-4">
              এখানে নাম্বার বা দাম পরিবর্তন করলে সব ইউজারের পেমেন্ট পেজে সাথে সাথে আপডেট হবে।
            </p>

            <form onSubmit={handleSaveSettings} className="space-y-4">
              <div>
                <label className="block text-xs font-extrabold text-slate-800 mb-1">
                  bKash Send Money নাম্বার
                </label>
                <input
                  type="text"
                  required
                  value={settingsForm.bkashNumber}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, bkashNumber: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm font-bold font-mono-tabular border-2 border-slate-300 rounded-lg outline-none focus:border-pink-600"
                />
              </div>

              <div>
                <label className="block text-xs font-extrabold text-slate-800 mb-1">
                  Nagad Send Money নাম্বার
                </label>
                <input
                  type="text"
                  required
                  value={settingsForm.nagadNumber}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, nagadNumber: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm font-bold font-mono-tabular border-2 border-slate-300 rounded-lg outline-none focus:border-orange-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-extrabold text-slate-800 mb-1">
                    ১ মাস প্যাকেজ দাম (টাকা)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={settingsForm.price1Month}
                    onChange={(e) =>
                      setSettingsForm((p) => ({ ...p, price1Month: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-sm font-extrabold font-mono-tabular border-2 border-slate-300 rounded-lg outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-extrabold text-slate-800 mb-1">
                    ৩ মাস প্যাকেজ দাম (টাকা)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={settingsForm.price3Months}
                    onChange={(e) =>
                      setSettingsForm((p) => ({ ...p, price3Months: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-sm font-extrabold font-mono-tabular border-2 border-slate-300 rounded-lg outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingSettings}
                className="px-6 py-2.5 bg-purple-700 hover:bg-purple-800 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold rounded-lg shadow-sm cursor-pointer"
              >
                {savingSettings ? 'Saving...' : 'Save Settings'}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-200 space-y-2.5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                GitHub ও লাইভ হোস্টিং (Single index.html)
              </h3>
              <p className="text-xs text-slate-600">
                সব কোড, ডিজাইন, Firebase কনফিগ এবং কাস্টম লোগো সহ মাত্র ১টি <code className="font-mono bg-slate-100 px-1 rounded">index.html</code> ফাইল ডাউনলোড করে সরাসরি GitHub বা Firebase Hosting-এ আপলোড করতে পারবেন।
              </p>
              <a
                href="/api/download-single-html"
                download="index.html"
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold rounded-lg shadow-sm transition-colors"
              >
                <Download className="w-4 h-4" />
                GitHub-এর জন্য ১টি index.html ডাউনলোড করুন
              </a>
              <p className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">
                নোট: GitHub Pages বা নতুন ডোমেইনে আপলোড করলে Firebase Console &gt; Authentication &gt; Settings &gt; Authorized domains-এ আপনার নতুন ডোমেইনটি যোগ করে দেবেন।
              </p>
            </div>
          </section>
        )}

        {/* TAB 4: DASHBOARD & ALL SAVED PACKING/STORE SHEETS */}
        {adminTab === 'sheets' && (
          <div className="space-y-5">
            <section>
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 mb-3">
                Dashboard
              </h2>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                    <span>Today Total Packing Qty</span>
                    <ClipboardList className="w-4 h-4 text-blue-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold font-mono-tabular text-slate-900">
                    {formatQty(dashboardStats.todayPackingQty)}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                    <span>Today Total Store Entry Qty</span>
                    <Warehouse className="w-4 h-4 text-emerald-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold font-mono-tabular text-slate-900">
                    {formatQty(dashboardStats.todayStoreQty)}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                    <span>Total Packing List</span>
                    <ClipboardList className="w-4 h-4 text-slate-500" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold font-mono-tabular text-slate-900">
                    {dashboardStats.totalPackingCount}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                    <span>Total Store List</span>
                    <Warehouse className="w-4 h-4 text-slate-500" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold font-mono-tabular text-slate-900">
                    {dashboardStats.totalStoreCount}
                  </div>
                </div>
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">
                    ALL DATA LIST
                  </h2>
                  <p className="text-xs text-slate-500">
                    {filteredList.length} of {unifiedList.length} saved entries · Newest first
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search DATE, BUYER, STYLE..."
                      className="w-full pl-8 pr-7 py-1.5 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md outline-none focus:bg-white focus:border-blue-600"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="inline-flex border border-slate-300 rounded-md overflow-hidden bg-slate-100">
                    {(['all', 'packing', 'store'] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setTypeFilter(tab)}
                        className={`px-3 py-1.5 text-xs font-bold uppercase transition-colors ${
                          typeFilter === tab
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {tab}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                      <th className="px-4 py-2.5">Type</th>
                      <th className="px-4 py-2.5">Date</th>
                      <th className="px-4 py-2.5">Buyer</th>
                      <th className="px-4 py-2.5">Style</th>
                      <th className="px-4 py-2.5 text-right">Total Qty</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {filteredList.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                          No saved packing or store entries found.
                        </td>
                      </tr>
                    ) : (
                      filteredList.map((entry) => (
                        <tr
                          key={`${entry.kind}_${entry.id}`}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 text-[10px] font-extrabold tracking-wide rounded ${
                                entry.kind === 'packing'
                                  ? 'bg-blue-100 text-blue-800 border border-blue-200'
                                  : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              }`}
                            >
                              {entry.kind === 'packing' ? 'PACKING' : 'STORE'}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap font-mono-tabular text-slate-700">
                            {entry.dateLabel}
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-900">
                            {entry.buyer}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-bold text-slate-900">{entry.style}</div>
                            <div className="text-[11px] text-slate-500 truncate max-w-[220px]">
                              {entry.title}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap font-bold font-mono-tabular text-slate-900">
                            {formatQty(entry.totalQty)}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  entry.kind === 'packing'
                                    ? onOpenPacking(entry.raw)
                                    : onOpenStore(entry.raw)
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded transition-colors"
                              >
                                <FolderOpen className="w-3 h-3" />
                                Open
                              </button>

                              <button
                                type="button"
                                onClick={() => openEditModal(entry)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded transition-colors"
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>

                              <button
                                type="button"
                                aria-label={`Delete ${entry.title}`}
                                onClick={() => setConfirmDeleteEntry(entry)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded transition-colors"
                              >
                                <Trash2 className="w-3 h-3" />
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Edit Modal */}
      {editingEntry && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setEditingEntry(null)}
        >
          <div
            className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-md p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Edit {editingEntry.kind === 'packing' ? 'Packing List' : 'Store Entry'}
                </h3>
                <p className="text-xs text-slate-500 truncate max-w-[300px]">
                  {editingEntry.title}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close edit"
                onClick={() => setEditingEntry(null)}
                className="w-7 h-7 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveQuickEdit} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  BUYER
                </label>
                <input
                  type="text"
                  value={editForm.buyer}
                  onChange={(e) => setEditForm((p) => ({ ...p, buyer: e.target.value }))}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    STYLE
                  </label>
                  <input
                    type="text"
                    value={editForm.style}
                    onChange={(e) => setEditForm((p) => ({ ...p, style: e.target.value }))}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    PO NO
                  </label>
                  <input
                    type="text"
                    value={editForm.po}
                    onChange={(e) => setEditForm((p) => ({ ...p, po: e.target.value }))}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {editingEntry.kind === 'packing' ? 'ORDER' : 'DATE'}
                  </label>
                  <input
                    type="text"
                    value={editForm.extra1}
                    onChange={(e) => setEditForm((p) => ({ ...p, extra1: e.target.value }))}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {editingEntry.kind === 'packing' ? 'SHIP QTY' : 'COLOR'}
                  </label>
                  <input
                    type="text"
                    value={editForm.extra2}
                    onChange={(e) => setEditForm((p) => ({ ...p, extra2: e.target.value }))}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    const target = editingEntry;
                    setEditingEntry(null);
                    if (target.kind === 'packing') onOpenPacking(target.raw);
                    else onOpenStore(target.raw);
                  }}
                  className="text-xs font-semibold text-blue-700 hover:underline"
                >
                  Open Full Sheet
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingEntry(null)}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingEdit}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-md"
                  >
                    {isSavingEdit ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDeleteEntry && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !isDeleting && setConfirmDeleteEntry(null)}
        >
          <div
            className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-sm p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-slate-900">Confirm Delete</h3>
            <p className="text-xs text-slate-600 mt-1.5">
              Delete <span className="font-bold text-slate-900">{confirmDeleteEntry.title}</span>? This cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-2 mt-4">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setConfirmDeleteEntry(null)}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-md"
              >
                {isDeleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Password Modal */}
      {passwordModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setPasswordModalOpen(false)}
        >
          <div
            className="bg-white border border-slate-300 rounded-lg shadow-xl w-full max-w-sm p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2.5 mb-3 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">Change Admin PIN</h3>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setPasswordModalOpen(false)}
                className="w-7 h-7 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleChangePassword} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Current PIN
                </label>
                <input
                  type="password"
                  value={pwForm.current}
                  onChange={(e) => setPwForm((p) => ({ ...p, current: e.target.value }))}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  New PIN
                </label>
                <input
                  type="password"
                  value={pwForm.next}
                  onChange={(e) => setPwForm((p) => ({ ...p, next: e.target.value }))}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Confirm New PIN
                </label>
                <input
                  type="password"
                  value={pwForm.confirm}
                  onChange={(e) => setPwForm((p) => ({ ...p, confirm: e.target.value }))}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md outline-none focus:border-blue-600"
                />
              </div>

              {pwStatus && (
                <div
                  className={`flex items-center gap-1.5 text-xs font-semibold ${
                    pwStatus.type === 'error' ? 'text-red-600' : 'text-emerald-700'
                  }`}
                >
                  {pwStatus.type === 'ok' && <Check className="w-3.5 h-3.5" />}
                  <span>{pwStatus.text}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPasswordModalOpen(false)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                >
                  Update PIN
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
