import { useState } from 'react';
import type { FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Crown,
  Gift,
  LogOut,
  Send,
  Share2,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import {
  claimReferralCode,
  computeEffectiveExpiresAtMs,
  getRemainingDays,
  isUserAccessActive,
  submitPaymentRequest,
} from './firebase';
import type {
  AppSettingsConfig,
  PackageType,
  PaymentMethodType,
  PaymentRequestRecord,
  UserProfileRecord,
} from './firebase';

export default function SubscriptionPage({
  authUser,
  profile,
  settings,
  myPayments,
  initialTab = 'payment',
  onBackHome,
  onLogout,
}: {
  authUser: User;
  profile: UserProfileRecord | null;
  settings: AppSettingsConfig;
  myPayments: PaymentRequestRecord[];
  initialTab?: 'payment' | 'refer';
  onBackHome: () => void;
  onLogout: () => void;
}) {
  const [activeTab, setActiveTab] = useState<'payment' | 'refer'>(initialTab);
  const [selectedPkg, setSelectedPkg] = useState<PackageType>('1m');
  const [method, setMethod] = useState<PaymentMethodType>('bkash');
  const [senderNumber, setSenderNumber] = useState('');
  const [trxId, setTrxId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [payFeedback, setPayFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [friendCode, setFriendCode] = useState('');
  const [claimingRef, setClaimingRef] = useState(false);
  const [refFeedback, setRefFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const isActive = isUserAccessActive(profile);
  const remainingDays = getRemainingDays(profile);
  const expiryDateStr = profile
    ? new Date(computeEffectiveExpiresAtMs(profile)).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '-';

  const receiverNumber =
    method === 'bkash' ? settings.bkashNumber : settings.nagadNumber;
  const amountTk =
    selectedPkg === '3m' ? settings.price3Months : settings.price1Month;

  const referLink =
    profile && typeof window !== 'undefined'
      ? `${window.location.origin}/?ref=${profile.referCode}`
      : '';

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Fallback ignore
    }
  };

  const handleShareReferLink = async () => {
    if (!profile) return;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'garments packing list',
          text: `আমার Refer Link দিয়ে জয়েন করুন (প্রথম ১ মাস ফ্রি)! Refer Code: ${profile.referCode}`,
          url: referLink,
        });
        return;
      } catch {
        // Fallback to copy
      }
    }
    await copyText('referLink', referLink);
  };

  const handleSubmitPayment = async (e: FormEvent) => {
    e.preventDefault();
    setPayFeedback(null);
    setSubmitting(true);
    try {
      await submitPaymentRequest({
        user: authUser,
        packageType: selectedPkg,
        amountTk,
        method,
        receiverNumber,
        senderNumber,
        trxId,
      });
      setTrxId('');
      setSenderNumber('');
      setPayFeedback({
        type: 'ok',
        text: 'আপনার TrxID সফলভাবে পাঠানো হয়েছে! Admin Approve করলে সাথে সাথে মেয়াদ চালু হবে।',
      });
    } catch (err) {
      setPayFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'TrxID পাঠানো যায়নি। আবার চেষ্টা করুন।',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleClaimFriendCode = async (e: FormEvent) => {
    e.preventDefault();
    setRefFeedback(null);
    setClaimingRef(true);
    try {
      await claimReferralCode(authUser.uid, friendCode);
      setFriendCode('');
      setRefFeedback({
        type: 'ok',
        text: 'Refer Code যুক্ত হয়েছে! Referকারী +৭ দিন বোনাস পেয়েছেন।',
      });
    } catch (err) {
      setRefFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Refer Code ব্যবহার করা যায়নি।',
      });
    } finally {
      setClaimingRef(false);
    }
  };

  return (
    <div className="min-h-screen bg-sky-100 text-slate-900 pb-10">
      {/* Header */}
      <header className="sticky top-0 z-20 bg-blue-700 text-white border-b-2 border-blue-900 px-3 sm:px-5 py-3 shadow-sm">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-blue-800 hover:bg-blue-900 border border-blue-500 rounded-md transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Home
            </button>
            <h1 className="text-sm sm:text-base font-extrabold tracking-wide">
              মেয়াদ ও পেমেন্ট / Subscription
            </h1>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 border border-red-400 rounded-md transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-3 sm:px-5 py-5 space-y-4">
        {/* Current Status Card */}
        <section
          className={`rounded-xl border-2 p-4 shadow-sm ${
            profile?.lifetimeFree
              ? 'bg-amber-50 border-amber-500'
              : isActive
                ? 'bg-white border-emerald-500'
                : 'bg-red-50 border-red-500'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-slate-500">
                {authUser.email}
              </div>
              {profile?.lifetimeFree ? (
                <div className="mt-1 flex items-center gap-2 text-lg font-extrabold text-amber-900">
                  <Crown className="w-5 h-5 text-amber-600" />
                  <span>LIFETIME FREE (সারাজীবন ফ্রি)</span>
                </div>
              ) : isActive ? (
                <div className="mt-1 flex items-center gap-2 text-base sm:text-lg font-extrabold text-emerald-800">
                  <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span>মেয়াদ চালু আছে — আর {remainingDays} দিন বাকি</span>
                </div>
              ) : (
                <div className="mt-1 flex items-center gap-2 text-base sm:text-lg font-extrabold text-red-700">
                  <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
                  <span>মেয়াদ শেষ — চালু করতে প্যাকেজ কিনুন</span>
                </div>
              )}

              {!profile?.lifetimeFree && profile && (
                <div className="mt-1 text-xs font-semibold text-slate-600 flex flex-wrap gap-x-3 gap-y-1">
                  <span>মেয়াদ শেষ হবে: {expiryDateStr}</span>
                  {profile.referralBonusDays > 0 && (
                    <span className="text-purple-700 font-bold">
                      রেফার বোনাস: +{profile.referralBonusDays} দিন ({profile.referralCount} জন)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Sub-Navigation Tabs */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => setActiveTab('payment')}
            className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl border-2 text-xs sm:text-sm font-extrabold transition-all cursor-pointer ${
              activeTab === 'payment'
                ? 'bg-blue-700 text-white border-blue-900 shadow-md'
                : 'bg-white text-slate-800 border-slate-300 hover:border-blue-400'
            }`}
          >
            <Wallet className="w-4 h-4" />
            <span>মেয়াদ নিন (Send Money)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('refer')}
            className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl border-2 text-xs sm:text-sm font-extrabold transition-all cursor-pointer ${
              activeTab === 'refer'
                ? 'bg-purple-700 text-white border-purple-900 shadow-md'
                : 'bg-white text-slate-800 border-slate-300 hover:border-purple-400'
            }`}
          >
            <Gift className="w-4 h-4" />
            <span>রেফার (+৭ দিন ফ্রি)</span>
          </button>
        </div>

        {activeTab === 'payment' ? (
          <div className="space-y-4">
            {/* Step 1: Packages */}
            <section className="bg-white border-2 border-blue-500 rounded-xl p-4 shadow-sm">
              <h2 className="text-sm font-extrabold text-blue-950 mb-3">
                ১. প্যাকেজ সিলেক্ট করুন (১ মাস / ৩ মাস)
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedPkg('1m')}
                  className={`text-left p-4 rounded-xl border-[3px] transition-all cursor-pointer ${
                    selectedPkg === '1m'
                      ? 'bg-blue-50 border-blue-600 shadow-md'
                      : 'bg-white border-slate-200 hover:border-blue-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-base font-extrabold text-slate-900">
                      ১ মাস (৩০ দিন)
                    </span>
                    <span
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                        selectedPkg === '1m'
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'border-slate-400'
                      }`}
                    >
                      {selectedPkg === '1m' && <Check className="w-3.5 h-3.5" />}
                    </span>
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-blue-700 font-mono-tabular">
                    ৳{settings.price1Month} টাকা
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-600">
                    সব ফিচার আনলিমিটেড ব্যবহার (৩০ দিন)
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedPkg('3m')}
                  className={`text-left p-4 rounded-xl border-[3px] transition-all cursor-pointer relative ${
                    selectedPkg === '3m'
                      ? 'bg-emerald-50 border-emerald-600 shadow-md'
                      : 'bg-white border-slate-200 hover:border-emerald-300'
                  }`}
                >
                  <span className="absolute -top-2.5 right-3 bg-orange-500 text-white text-[10px] font-extrabold px-2.5 py-0.5 rounded-full shadow-xs">
                    সাশ্রয়ী প্যাক
                  </span>
                  <div className="flex items-center justify-between">
                    <span className="text-base font-extrabold text-slate-900">
                      ৩ মাস (৯০ দিন)
                    </span>
                    <span
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                        selectedPkg === '3m'
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-slate-400'
                      }`}
                    >
                      {selectedPkg === '3m' && <Check className="w-3.5 h-3.5" />}
                    </span>
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-emerald-700 font-mono-tabular">
                    ৳{settings.price3Months} টাকা
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-600">
                    একটানা ৯০ দিন সব ফিচার চালু থাকবে
                  </p>
                </button>
              </div>
            </section>

            {/* Step 2: Send Money Instructions + TrxID Form */}
            <section className="bg-white border-2 border-blue-500 rounded-xl p-4 shadow-sm space-y-4">
              <h2 className="text-sm font-extrabold text-blue-950">
                ২. Send Money করে TrxID দিন
              </h2>

              <div className="bg-amber-100 border-2 border-amber-500 rounded-lg p-3 text-xs sm:text-sm font-extrabold text-amber-950 flex items-start gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  শুধুমাত্র <span className="underline">Send Money</span> করবেন! Cash Out বা Mobile Recharge করবেন না।
                </div>
              </div>

              {/* Method Toggle: bKash / Nagad */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setMethod('bkash')}
                  className={`py-2.5 px-3 rounded-lg border-2 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    method === 'bkash'
                      ? 'bg-pink-600 text-white border-pink-800 shadow-sm'
                      : 'bg-pink-50 text-pink-900 border-pink-200 hover:border-pink-400'
                  }`}
                >
                  <Smartphone className="w-4 h-4" />
                  bKash (Send Money)
                </button>

                <button
                  type="button"
                  onClick={() => setMethod('nagad')}
                  className={`py-2.5 px-3 rounded-lg border-2 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    method === 'nagad'
                      ? 'bg-orange-600 text-white border-orange-800 shadow-sm'
                      : 'bg-orange-50 text-orange-900 border-orange-200 hover:border-orange-400'
                  }`}
                >
                  <Smartphone className="w-4 h-4" />
                  Nagad (Send Money)
                </button>
              </div>

              {/* Receiver Number Box */}
              <div
                className={`rounded-xl border-2 p-4 flex flex-wrap items-center justify-between gap-3 ${
                  method === 'bkash'
                    ? 'bg-pink-50 border-pink-400'
                    : 'bg-orange-50 border-orange-400'
                }`}
              >
                <div>
                  <div className="text-xs font-bold text-slate-600">
                    {method === 'bkash'
                      ? 'bKash Personal (Send Money নাম্বার)'
                      : 'Nagad Personal (Send Money নাম্বার)'}
                  </div>
                  <div className="text-2xl font-extrabold tracking-wider text-slate-950 font-mono-tabular mt-0.5">
                    {receiverNumber}
                  </div>
                  <div className="text-xs font-bold text-slate-700 mt-1">
                    পরিমাণ: <span className="text-blue-800 font-extrabold">৳{amountTk} টাকা</span> ({selectedPkg === '3m' ? '৩ মাস' : '১ মাস'})
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void copyText('receiver', receiverNumber)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-extrabold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  {copiedKey === 'receiver' ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-400" />
                      Copied!
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      Copy Number
                    </>
                  )}
                </button>
              </div>

              {/* TrxID Submit Form */}
              <form onSubmit={handleSubmitPayment} className="space-y-3">
                <div>
                  <label className="block text-xs font-extrabold text-slate-800 mb-1">
                    যে নাম্বার থেকে টাকা পাঠিয়েছেন (Sender Number)
                  </label>
                  <input
                    type="tel"
                    value={senderNumber}
                    onChange={(e) => setSenderNumber(e.target.value)}
                    placeholder="যেমন: 017XXXXXXXX"
                    className={`w-full px-3 py-2.5 text-sm font-semibold border-2 border-slate-300 rounded-lg outline-none focus:border-blue-600 ${
                      senderNumber.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-extrabold text-slate-800 mb-1">
                    Transaction ID (TrxID) *
                  </label>
                  <input
                    type="text"
                    required
                    value={trxId}
                    onChange={(e) => setTrxId(e.target.value)}
                    placeholder="যেমন: BKA8X4P2M1"
                    className={`w-full px-3 py-2.5 text-sm font-extrabold uppercase font-mono-tabular border-2 border-slate-300 rounded-lg outline-none focus:border-blue-600 ${
                      trxId.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                    }`}
                  />
                </div>

                {payFeedback && (
                  <div
                    className={`p-3 rounded-lg text-xs font-bold border ${
                      payFeedback.type === 'ok'
                        ? 'bg-emerald-50 text-emerald-900 border-emerald-400'
                        : 'bg-red-50 text-red-800 border-red-300'
                    }`}
                  >
                    {payFeedback.text}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3.5 px-5 bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white text-sm sm:text-base font-extrabold tracking-wide rounded-xl shadow-md flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  {submitting
                    ? 'পাঠানো হচ্ছে...'
                    : `TrxID জমা দিন (৳${amountTk} টাকা)`}
                </button>
              </form>
            </section>

            {/* User Payment History */}
            <section className="bg-white border border-slate-300 rounded-xl p-4 shadow-xs">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 mb-3">
                আপনার পেমেন্ট হিস্টোরি ({myPayments.length})
              </h3>
              {myPayments.length === 0 ? (
                <p className="text-xs text-slate-500 py-3 text-center">
                  এখনো কোনো TrxID পাঠানো হয়নি।
                </p>
              ) : (
                <div className="space-y-2">
                  {myPayments.map((req) => (
                    <div
                      key={req.id}
                      className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                    >
                      <div>
                        <div className="font-extrabold text-slate-900">
                          {req.packageType === '3m' ? '৩ মাস (৯০ দিন)' : '১ মাস (৩০ দিন)'} — ৳{req.amountTk}
                        </div>
                        <div className="text-slate-600 font-mono-tabular mt-0.5">
                          {req.method.toUpperCase()} · TrxID: <span className="font-bold text-slate-900">{req.trxId}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {new Date(req.createdAtMs).toLocaleString()}
                        </div>
                      </div>

                      <span
                        className={`px-2.5 py-1 rounded-md text-[11px] font-extrabold uppercase ${
                          req.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : req.status === 'rejected'
                              ? 'bg-red-100 text-red-800 border border-red-300'
                              : 'bg-amber-100 text-amber-800 border border-amber-300 inline-flex items-center gap-1'
                        }`}
                      >
                        {req.status === 'pending' && <Clock className="w-3 h-3" />}
                        {req.status === 'pending'
                          ? 'Pending (অপেক্ষমাণ)'
                          : req.status === 'approved'
                            ? 'Approved ✅'
                            : 'Rejected ❌'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* REFER TAB (+7 DAYS ONLY FOR REFERRER) */
          <div className="space-y-4">
            <section className="bg-white border-2 border-purple-500 rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0">
                  <Gift className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-purple-950">
                    রেফার করলে +৭ দিন ফ্রি মেয়াদ!
                  </h2>
                  <p className="text-xs font-medium text-slate-600 mt-1">
                    আপনার Refer Link বা Refer Code দিয়ে নতুন কেউ অ্যাপে জয়েন করলে শুধু{' '}
                    <span className="font-extrabold text-purple-800">আপনি (Referকারী) +৭ দিন মেয়াদ বেশি</span> পাবেন। ২ জনকে রেফার করলে +১৪ দিন পাবেন!
                  </p>
                </div>
              </div>

              {/* Referral Stats */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-center">
                  <div className="text-[11px] font-bold text-purple-700">
                    মোট সফল রেফার
                  </div>
                  <div className="text-2xl font-extrabold text-purple-950 font-mono-tabular mt-0.5">
                    {profile?.referralCount ?? 0} জন
                  </div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-center">
                  <div className="text-[11px] font-bold text-emerald-700">
                    রেফার থেকে পাওয়া মেয়াদ
                  </div>
                  <div className="text-2xl font-extrabold text-emerald-950 font-mono-tabular mt-0.5">
                    +{profile?.referralBonusDays ?? 0} দিন
                  </div>
                </div>
              </div>

              {/* Refer Code Box */}
              {profile && (
                <div className="space-y-3">
                  <div className="bg-slate-50 border border-slate-300 rounded-lg p-3 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold text-slate-500">
                        আপনার Refer Code
                      </div>
                      <div className="text-lg font-extrabold font-mono-tabular tracking-widest text-slate-900">
                        {profile.referCode}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyText('code', profile.referCode)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-extrabold text-white bg-purple-700 hover:bg-purple-800 rounded-md cursor-pointer"
                    >
                      {copiedKey === 'code' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Code
                        </>
                      )}
                    </button>
                  </div>

                  <div className="bg-slate-50 border border-slate-300 rounded-lg p-3 space-y-2">
                    <div className="text-[11px] font-bold text-slate-500">
                      আপনার Refer Link
                    </div>
                    <div className="text-xs font-mono-tabular text-slate-800 break-all bg-white border border-slate-200 rounded p-2">
                      {referLink}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void copyText('referLink', referLink)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-extrabold text-purple-900 bg-purple-100 hover:bg-purple-200 border border-purple-300 rounded-md cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedKey === 'referLink' ? 'Link Copied!' : 'Copy Link'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleShareReferLink()}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-extrabold text-white bg-green-600 hover:bg-green-700 rounded-md cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        Share Link
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Claim friend's referral code (only once if not claimed yet) */}
              {profile && !profile.referredByUid && (
                <form
                  onSubmit={handleClaimFriendCode}
                  className="pt-3 border-t border-slate-200 space-y-2.5"
                >
                  <label className="block text-xs font-extrabold text-slate-800">
                    কারো রেফার লিংক/কোড থাকলে এখানে দিন (শুধু ১ বার ব্যবহার করা যাবে)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={friendCode}
                      onChange={(e) => setFriendCode(e.target.value)}
                      placeholder="Refer Code (যেমন: GSW...)"
                      className={`flex-1 px-3 py-2 text-xs font-extrabold uppercase font-mono-tabular border-2 border-slate-300 rounded-lg outline-none focus:border-purple-600 ${
                        friendCode.trim() === '' ? 'bg-[#FEF9C3]' : 'bg-white'
                      }`}
                    />
                    <button
                      type="submit"
                      disabled={claimingRef || !friendCode.trim()}
                      className="px-4 py-2 bg-purple-700 hover:bg-purple-800 disabled:opacity-50 text-white text-xs font-extrabold rounded-lg cursor-pointer"
                    >
                      {claimingRef ? 'Wait...' : 'Submit'}
                    </button>
                  </div>
                  {refFeedback && (
                    <p
                      className={`text-xs font-bold ${
                        refFeedback.type === 'ok' ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {refFeedback.text}
                    </p>
                  )}
                </form>
              )}

              {profile?.referredByCode && (
                <div className="pt-3 border-t border-slate-200 text-xs font-semibold text-slate-600">
                  আপনি <span className="font-extrabold text-slate-900">{profile.referredByCode}</span> কোডটি ব্যবহার করে যুক্ত হয়েছেন।
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
