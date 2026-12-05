import { useEffect, useState } from 'react';
import { Bookmark, ChevronRight, ExternalLink, ReceiptText, Search, Trash2, X } from 'lucide-react';
import {
  ChannelType,
  ComparisonOutcome,
  EligibilityContext,
  EvaluatedComparison,
  FoodMemoryItem,
  SessionUser,
  UserRole,
  formatBasisPointsToPercent,
  formatChannelLabel,
  formatEligibilityLabel,
  formatPaiseToInr,
} from '../shared/types';
import { apiRequest, formatShortTimestamp } from '../lib/api';
import { ComparisonDetailPanel } from './ComparisonDetailPanel';

interface CustomerDiscoveryProps {
  currentUser: SessionUser | null;
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void;
  onNavigateOps: () => void;
}

interface CatalogOptions {
  locations: Array<{ id: string; restaurant_id: string; restaurant_name: string; locality: string; delivery_zone: string }>;
  menuItems: Array<{ id: string; restaurant_id: string; location_id: string; dish_name: string; portion_descriptor: string }>;
  providers: Array<{ id: string; name: string; registry_status: string; adapter_enabled: number }>;
}

export function CustomerDiscovery({ currentUser, onNotify, onNavigateOps }: CustomerDiscoveryProps) {
  const [subView, setSubView] = useState<'feed' | 'memory' | 'evidence'>('feed');
  const [comparisons, setComparisons] = useState<EvaluatedComparison[]>([]);
  const [localities, setLocalities] = useState<string[]>([]);
  const [sampleNotice, setSampleNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [locality, setLocality] = useState('ALL');
  const [channel, setChannel] = useState<ChannelType | 'ALL'>('ALL');
  const [qty, setQty] = useState(1);
  const [eligibility, setEligibility] = useState<EligibilityContext>(EligibilityContext.STANDARD_GUEST);
  const [sortBy, setSortBy] = useState<'lowest_verified_total' | 'highest_verified_saving'>('lowest_verified_total');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [redirectModalComp, setRedirectModalComp] = useState<EvaluatedComparison | null>(null);

  // Food Memory state
  const [memoryItems, setMemoryItems] = useState<FoodMemoryItem[]>([]);

  // Evidence submission state (Flow C user entry)
  const [catalog, setCatalog] = useState<CatalogOptions | null>(null);
  const [evMenuItemId, setEvMenuItemId] = useState('');
  const [evProviderId, setEvProviderId] = useState('prov-receipt-d');
  const [evChannel, setEvChannel] = useState<ChannelType>(ChannelType.THIRD_PARTY_DELIVERY);
  const [evBaseRupees, setEvBaseRupees] = useState('160');
  const [evTaxRupees, setEvTaxRupees] = useState('8');
  const [evPackagingRupees, setEvPackagingRupees] = useState('15');
  const [evDeliveryRupees, setEvDeliveryRupees] = useState('30');
  const [evPlatformRupees, setEvPlatformRupees] = useState('10');
  const [evPlatformUnknown, setEvPlatformUnknown] = useState(false);
  const [evRef, setEvRef] = useState('SAMPLE-REDACTED-ORDER-8821');
  const [evConsent, setEvConsent] = useState(false);
  const [evRedacted, setEvRedacted] = useState(false);
  const [submittingEv, setSubmittingEv] = useState(false);

  const loadComparisons = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        search,
        locality,
        channel,
        qty: String(qty),
        eligibility,
        sortBy,
      });
      const res = await apiRequest<{
        comparisons: EvaluatedComparison[];
        localities: string[];
        sampleNotice: string;
      }>(`/api/comparisons?${params.toString()}`);
      setComparisons(res.comparisons);
      setLocalities(res.localities);
      setSampleNotice(res.sampleNotice);
      if (res.comparisons.length > 0 && (!selectedId || !res.comparisons.some((c) => c.id === selectedId))) {
        setSelectedId(res.comparisons[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load comparisons.');
    } finally {
      setLoading(false);
    }
  };

  const loadMemory = async () => {
    if (!currentUser) return;
    try {
      const res = await apiRequest<{ items: FoodMemoryItem[] }>('/api/food-memory');
      setMemoryItems(res.items);
    } catch {
      // ignore if unauthenticated
    }
  };

  const loadCatalog = async () => {
    try {
      const res = await apiRequest<CatalogOptions>('/api/catalog/options');
      setCatalog(res);
      if (res.menuItems.length > 0 && !evMenuItemId) {
        setEvMenuItemId(res.menuItems[0].id);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadComparisons();
  }, [search, locality, channel, qty, eligibility, sortBy]);

  useEffect(() => {
    void loadMemory();
  }, [currentUser?.id]);

  useEffect(() => {
    void loadCatalog();
  }, []);

  const selectedComparison = comparisons.find((c) => c.id === selectedId) ?? comparisons[0] ?? null;
  const savedComparisonIds = new Set(memoryItems.map((m) => m.comparisonId));

  const handleSaveFoodMemory = async (comp: EvaluatedComparison) => {
    try {
      const res = await apiRequest<{ id: string; alreadySaved: boolean }>('/api/food-memory', {
        method: 'POST',
        body: JSON.stringify({
          comparisonId: comp.id,
          note: `${comp.restaurantName} (${comp.locality}) — ${formatChannelLabel(comp.directPrice.channelType)}`,
        }),
      });
      await loadMemory();
      onNotify(
        res.alreadySaved
          ? 'Already saved in Food Memory (bookmark only, not an order).'
          : 'Saved to Food Memory. Remember: saving or clicking a link is not a purchase.',
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save to Food Memory.', 'error');
    }
  };

  const handleRemoveMemory = async (id: string) => {
    try {
      await apiRequest(`/api/food-memory/${id}`, { method: 'DELETE' });
      await loadMemory();
      onNotify('Removed item from Food Memory.', 'neutral');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not remove item.', 'error');
    }
  };

  const handleSubmitEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catalog) return;
    const menuItem = catalog.menuItems.find((m) => m.id === evMenuItemId);
    if (!menuItem) return;

    const toPaise = (val: string) => {
      const num = Number.parseFloat(val);
      if (!Number.isFinite(num) || num < 0) return -1;
      return Math.round(num * 100);
    };

    setSubmittingEv(true);
    try {
      const res = await apiRequest<{ message: string; verificationStatus: string }>('/api/evidence/submit', {
        method: 'POST',
        body: JSON.stringify({
          providerId: evProviderId,
          observedLocationId: menuItem.location_id,
          observedChannel: evChannel,
          menuItemId: menuItem.id,
          quantity: 1,
          portionDescriptor: menuItem.portion_descriptor,
          basePricePaise: toPaise(evBaseRupees),
          discountPaise: 0,
          taxPaise: toPaise(evTaxRupees),
          packagingFeePaise: toPaise(evPackagingRupees),
          deliveryFeePaise: toPaise(evDeliveryRupees),
          platformFeePaise: evPlatformUnknown ? null : toPaise(evPlatformRupees),
          serviceFeePaise: 0,
          otherMandatoryFeePaise: 0,
          minimumOrderShortfallPaise: 0,
          evidenceRef: evRef,
          consentGranted: evConsent,
          piiRedacted: evRedacted,
        }),
      });
      onNotify(res.message, 'success');
      setEvConsent(false);
      setEvRedacted(false);
      setSubView('feed');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Submission failed.', 'error');
    } finally {
      setSubmittingEv(false);
    }
  };

  const canFileDispute = Boolean(
    currentUser &&
      (currentUser.role === UserRole.RESTAURANT_OWNER ||
        currentUser.role === UserRole.EVIDENCE_REVIEWER ||
        currentUser.role === UserRole.LEGAL_ADMIN),
  );

  const handleQuickDispute = async (comp: EvaluatedComparison) => {
    try {
      await apiRequest('/api/disputes', {
        method: 'POST',
        body: JSON.stringify({
          comparisonId: comp.id,
          disputeType: 'INACCURATE_PRICE',
          reason: 'Flagged from customer comparison inspector for reviewer verification.',
        }),
      });
      onNotify('Dispute submitted. Affected comparison has been suppressed pending review.', 'success');
      await loadComparisons();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to file dispute.', 'error');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 pb-24 md:pb-12">
      {/* Page Header & SAMPLE Data Notice */}
      <div className="mb-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-teal-800">
              Indore, Madhya Pradesh · Verified-Only Comparison Policy
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 mt-1">
              Direct restaurant prices with verified checkout totals
            </h1>
            <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
              {sampleNotice || 'SAMPLE DATA MODE: Compare restaurant-authorised direct prices against verified alternate-channel totals with zero estimated competitor prices.'}
            </p>
          </div>

          {/* Desktop Sub-view Switcher */}
          <div className="hidden md:flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setSubView('feed')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                subView === 'feed' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Compare Dishes
            </button>
            <button
              type="button"
              onClick={() => setSubView('memory')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                subView === 'memory' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Food Memory ({memoryItems.length})
            </button>
            <button
              type="button"
              onClick={() => setSubView('evidence')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                subView === 'evidence' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Submit Receipt Evidence
            </button>
          </div>
        </div>
      </div>

      {/* SUB-VIEW 1: DISCOVERY & COMPARISON FEED */}
      {subView === 'feed' && (
        <>
          {/* Filter & Context Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 mb-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-4 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search dish, outlet, or Indore area..."
                  aria-label="Search dish or restaurant"
                  className="w-full min-h-[44px] pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-700"
                />
              </div>

              <div className="lg:col-span-3">
                <select
                  aria-label="Filter by Indore locality"
                  value={locality}
                  onChange={(e) => setLocality(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-700"
                >
                  <option value="ALL">All Indore localities</option>
                  {localities.map((loc) => (
                    <option key={loc} value={loc}>{loc}</option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-3">
                <select
                  aria-label="Offer eligibility context"
                  value={eligibility}
                  onChange={(e) => setEligibility(e.target.value as EligibilityContext)}
                  className="w-full min-h-[44px] px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-700"
                >
                  <option value={EligibilityContext.STANDARD_GUEST}>Eligibility: Standard guest</option>
                  <option value={EligibilityContext.MEMBER}>Eligibility: Member</option>
                  <option value={EligibilityContext.FIRST_ORDER_PROMO}>Eligibility: First-order promo</option>
                </select>
              </div>

              <div className="lg:col-span-2 flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 min-h-[44px]">
                <span className="text-xs text-slate-600">Qty</span>
                <div className="flex items-center gap-1">
                  {[1, 2, 4].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setQty(n)}
                      className={`w-7 h-7 text-xs font-mono tabular-nums rounded-md cursor-pointer transition-colors ${
                        qty === n ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {n}×
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              {/* Channel Segmented Buttons */}
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: 'ALL', label: 'All channels' },
                    { id: ChannelType.DIRECT_DELIVERY, label: 'Direct delivery' },
                    { id: ChannelType.PICKUP, label: 'Pickup' },
                    { id: ChannelType.DINE_IN, label: 'Dine-in' },
                  ] as const
                ).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setChannel(ch.id)}
                    className={`px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                      channel === ch.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>

              {/* Sort Order (Sponsorship strictly neutral per V-15 / AC-12) */}
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500">Sort:</span>
                <select
                  aria-label="Sort order"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'lowest_verified_total' | 'highest_verified_saving')}
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-slate-800 font-medium focus:outline-none focus:border-teal-700"
                >
                  <option value="lowest_verified_total">Lowest verified total</option>
                  <option value="highest_verified_saving">Highest verified saving</option>
                </select>
              </div>
            </div>
          </div>

          {/* Main 2-Column Responsive Layout */}
          {loading ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-32 bg-white border border-slate-200 rounded-xl animate-pulse" />
                ))}
              </div>
              <div className="hidden lg:block lg:col-span-5 h-96 bg-white border border-slate-200 rounded-xl animate-pulse" />
            </div>
          ) : error ? (
            <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">
              {error}
            </div>
          ) : comparisons.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-base font-semibold text-slate-900">No matching Indore dishes found</p>
              <p className="text-sm text-slate-600 mt-1">
                Try clearing your locality or channel filter to see all verified sample listings.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setLocality('ALL');
                  setChannel('ALL');
                }}
                className="mt-4 px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Comparison Feed */}
              <div className="lg:col-span-7 space-y-3">
                {comparisons.map((item) => {
                  const isSelected = selectedComparison?.id === item.id;
                  const isVerifiedSaving = item.outcome === ComparisonOutcome.VERIFIED_SAVING && item.savingPaise !== null;
                  const isVerifiedNoSaving = item.outcome === ComparisonOutcome.VERIFIED_NO_SAVING;

                  return (
                    <article
                      key={item.id}
                      onClick={() => {
                        setSelectedId(item.id);
                        setMobileSheetOpen(true);
                      }}
                      className={`bg-white rounded-xl p-4 sm:p-5 border transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-teal-700 ring-1 ring-teal-700/20'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      {/* Clean unboxed top metadata line (Zero-Pill Discipline) */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-amber-800">SAMPLE</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.restaurantName}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.locality}</span>
                          {item.isSponsored && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-slate-700">Sponsored</span>
                            </>
                          )}
                        </div>
                        <span className="font-mono tabular-nums text-[11px]">
                          Last checked: {formatShortTimestamp(item.disclosure.directLastCheckedAt)}
                        </span>
                      </div>

                      {/* Title & Totals Row */}
                      <div className="mt-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <h2 className="text-base font-bold text-slate-900">{item.dishName}</h2>
                          <p className="text-xs text-slate-600 mt-0.5">
                            {qty} × {item.disclosure.portionDescriptor} · {formatChannelLabel(item.directPrice.channelType)} · Restaurant-provided price
                          </p>
                        </div>

                        <div className="flex sm:flex-col items-baseline sm:items-end justify-between gap-1 shrink-0">
                          <div className="text-right">
                            <span className="text-xs text-slate-500 mr-2 sm:mr-0 sm:block">Direct total</span>
                            <span className="text-lg font-bold font-mono tabular-nums text-slate-900">
                              {formatPaiseToInr(item.directTotalPaise)}
                            </span>
                          </div>
                          {isVerifiedSaving && item.comparatorTotalPaise !== null && (
                            <span className="text-xs font-mono tabular-nums text-slate-500">
                              vs {formatPaiseToInr(item.comparatorTotalPaise)}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Bottom Gate Result Row */}
                      <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                        {isVerifiedSaving && item.savingPaise !== null ? (
                          <div className="text-xs">
                            <span className="font-semibold text-teal-800 font-mono tabular-nums">
                              Save {formatPaiseToInr(item.savingPaise)} ({formatBasisPointsToPercent(item.savingPercentBasisPoints)})
                            </span>
                            <span className="text-slate-500 ml-2">
                              Verified price · {item.disclosure.comparatorDisplayLabel}
                            </span>
                          </div>
                        ) : isVerifiedNoSaving ? (
                          <div className="text-xs text-slate-600">
                            <span className="font-medium text-slate-800">Verified price</span> · Direct total ({formatPaiseToInr(item.directTotalPaise)}) vs alternate ({formatPaiseToInr(item.comparatorTotalPaise)}) — No direct saving
                          </div>
                        ) : (
                          <div className="text-xs">
                            <span className="font-semibold text-amber-800">Verified comparison unavailable</span>
                            <span className="text-slate-500 ml-1.5">· {item.comparabilityResult.replace(/_/g, ' ').toLowerCase()}</span>
                          </div>
                        )}

                        <span className="text-xs font-medium text-teal-800 inline-flex items-center gap-0.5 whitespace-nowrap">
                          How it works
                          <ChevronRight className="w-3.5 h-3.5" />
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Right Column (Desktop): Sticky Inspector */}
              <div className="hidden lg:block lg:col-span-5 lg:sticky lg:top-6">
                {selectedComparison && (
                  <ComparisonDetailPanel
                    comparison={selectedComparison}
                    onOrderDirect={(comp) => setRedirectModalComp(comp)}
                    onSaveFoodMemory={handleSaveFoodMemory}
                    onOpenDispute={handleQuickDispute}
                    canFileDispute={canFileDispute}
                    isSavedInMemory={savedComparisonIds.has(selectedComparison.id)}
                  />
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* SUB-VIEW 2: FOOD MEMORY (P3 — Bookmarks Only, Not Orders) */}
      {subView === 'memory' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
          <div className="pb-4 border-b border-slate-200">
            <h2 className="text-lg font-bold text-slate-900">Food Memory</h2>
            <p className="text-sm text-slate-600 mt-1">
              Saved Indore dish comparisons for quick reference. Saving to Food Memory or clicking an external restaurant link is never a confirmed order or payment.
            </p>
          </div>
          {memoryItems.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-medium text-slate-900">No saved comparisons yet</p>
              <p className="text-xs text-slate-500 mt-1">Select any dish in Discover and choose Save to Memory.</p>
              <button
                type="button"
                onClick={() => setSubView('feed')}
                className="mt-4 px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                Browse Indore dishes
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 mt-2">
              {memoryItems.map((m) => (
                <li key={m.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{m.dishName}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {m.restaurantName} · {m.locality} · {formatChannelLabel(m.channelType)} · Saved {formatShortTimestamp(m.createdAt)}
                    </p>
                    {m.note && <p className="text-xs text-slate-600 mt-1">{m.note}</p>}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-sm font-mono tabular-nums font-semibold text-slate-900">
                      {formatPaiseToInr(m.savedDirectTotalPaise)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(m.comparisonId);
                        setSubView('feed');
                        setMobileSheetOpen(true);
                      }}
                      className="px-3 py-1.5 min-h-[40px] text-xs font-medium text-teal-800 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      View comparison
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveMemory(m.id)}
                      aria-label="Remove from Food Memory"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-red-700 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* SUB-VIEW 3: USER RECEIPT EVIDENCE SUBMISSION (Flow C.1–C.3, FR-124) */}
      {subView === 'evidence' && (
        <div className="max-w-2xl bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
          <div className="pb-4 border-b border-slate-200">
            <h2 className="text-lg font-bold text-slate-900">Submit Redacted Receipt Evidence</h2>
            <p className="text-sm text-slate-600 mt-1">
              Optional evidence submissions enter <span className="font-mono text-xs font-semibold text-amber-800">PENDING_REVIEW</span> and never create an automatic public savings claim.
            </p>
          </div>

          <form onSubmit={handleSubmitEvidence} className="pt-4 space-y-4">
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-950 space-y-1">
              <p className="font-semibold">Privacy &amp; PII Redaction Notice</p>
              <p>
                Before submitting any order summary or receipt reference, hide or remove your full name, phone number, street address, card/UPI IDs, and unrelated order details. Raw evidence is purged after extraction per retention policy.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Dish &amp; Indore Outlet</label>
                <select
                  value={evMenuItemId}
                  onChange={(e) => setEvMenuItemId(e.target.value)}
                  required
                  className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {catalog?.menuItems.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.dish_name} ({m.portion_descriptor})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Alternate Channel Source</label>
                <select
                  value={evProviderId}
                  onChange={(e) => setEvProviderId(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {catalog?.providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.registry_status})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Observed Channel</label>
                <select
                  value={evChannel}
                  onChange={(e) => setEvChannel(e.target.value as ChannelType)}
                  className="w-full min-h-[42px] px-2.5 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value={ChannelType.THIRD_PARTY_DELIVERY}>Third-party delivery</option>
                  <option value={ChannelType.PICKUP}>Pickup</option>
                  <option value={ChannelType.DINE_IN}>Dine-in</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Base Price (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={evBaseRupees}
                  onChange={(e) => setEvBaseRupees(e.target.value)}
                  required
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tax / GST (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={evTaxRupees}
                  onChange={(e) => setEvTaxRupees(e.target.value)}
                  required
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Packaging (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={evPackagingRupees}
                  onChange={(e) => setEvPackagingRupees(e.target.value)}
                  required
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Fee (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={evDeliveryRupees}
                  onChange={(e) => setEvDeliveryRupees(e.target.value)}
                  required
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Platform Fee (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  disabled={evPlatformUnknown}
                  value={evPlatformRupees}
                  onChange={(e) => setEvPlatformRupees(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg disabled:bg-slate-100"
                />
                <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                  <input
                    type="checkbox"
                    checked={evPlatformUnknown}
                    onChange={(e) => setEvPlatformUnknown(e.target.checked)}
                  />
                  Mark fee Unknown
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Redacted Receipt Reference</label>
              <input
                type="text"
                value={evRef}
                onChange={(e) => setEvRef(e.target.value)}
                required
                placeholder="e.g. SAMPLE-REDACTED-RECEIPT-904"
                className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={evRedacted}
                  onChange={(e) => setEvRedacted(e.target.checked)}
                  className="mt-0.5"
                />
                <span>I confirm all personal and payment identifiers (name, phone, address, UPI/card numbers) have been hidden or excluded.</span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={evConsent}
                  onChange={(e) => setEvConsent(e.target.checked)}
                  className="mt-0.5"
                />
                <span>I grant explicit purpose-specific consent for FoodCompare reviewers to inspect this redacted price summary for verification under applicable terms.</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setSubView('feed')}
                className="px-4 py-2 min-h-[42px] text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingEv || !evConsent || !evRedacted}
                className="px-5 py-2 min-h-[42px] text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 rounded-lg cursor-pointer"
              >
                {submittingEv ? 'Submitting...' : 'Submit for Verification'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Mobile Bottom Sheet for Comparison Detail */}
      {mobileSheetOpen && selectedComparison && (
        <div className="fixed inset-0 z-50 lg:hidden flex items-end bg-black/50 backdrop-blur-xs">
          <div className="w-full max-h-[88vh] overflow-y-auto bg-white rounded-t-3xl p-4">
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto mb-3" />
            <ComparisonDetailPanel
              comparison={selectedComparison}
              onClose={() => setMobileSheetOpen(false)}
              onOrderDirect={(comp) => {
                setMobileSheetOpen(false);
                setRedirectModalComp(comp);
              }}
              onSaveFoodMemory={handleSaveFoodMemory}
              onOpenDispute={handleQuickDispute}
              canFileDispute={canFileDispute}
              isSavedInMemory={savedComparisonIds.has(selectedComparison.id)}
            />
          </div>
        </div>
      )}

      {/* External Redirect Disclosure Modal (FR-127, AC-13) */}
      {redirectModalComp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-slate-500">External Redirection Notice</p>
                <h3 className="text-lg font-bold text-slate-900 mt-1">
                  Continue to {redirectModalComp.restaurantName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRedirectModalComp(null)}
                aria-label="Close redirection notice"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 text-sm text-slate-700">
              <p>
                <strong>Ordering takes place on the restaurant/provider platform.</strong> Clicking below opens the restaurant&apos;s authorised {redirectModalComp.directOrderChannelLabel} channel outside FoodCompare.
              </p>
              <p className="text-xs text-slate-500">
                A click is a redirection only and is not a confirmed order, payment, or fulfilment. Verification is not a guarantee that checkout price will remain unchanged.
              </p>
              <p className="text-xs font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5 break-all">
                {redirectModalComp.directOrderUrl}
              </p>
            </div>

            <div className="mt-5 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setRedirectModalComp(null)}
                className="px-4 py-2 min-h-[42px] text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Stay on FoodCompare
              </button>
              <a
                href={redirectModalComp.directOrderUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  setRedirectModalComp(null);
                  onNotify('Opened external restaurant link (redirection only — not a confirmed order).', 'neutral');
                }}
                className="px-4 py-2 min-h-[42px] text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5"
              >
                <span>Open {redirectModalComp.directOrderChannelLabel}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar (< md, keeps sticky chrome < 15% height) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 h-14 grid grid-cols-4"
      >
        <button
          type="button"
          onClick={() => setSubView('feed')}
          className={`flex flex-col items-center justify-center text-[11px] font-medium cursor-pointer ${
            subView === 'feed' ? 'text-teal-800' : 'text-slate-500'
          }`}
        >
          <Search className="w-4 h-4 mb-0.5" />
          <span>Discover</span>
        </button>
        <button
          type="button"
          onClick={() => setSubView('memory')}
          className={`flex flex-col items-center justify-center text-[11px] font-medium cursor-pointer ${
            subView === 'memory' ? 'text-teal-800' : 'text-slate-500'
          }`}
        >
          <Bookmark className="w-4 h-4 mb-0.5" />
          <span>Memory</span>
        </button>
        <button
          type="button"
          onClick={() => setSubView('evidence')}
          className={`flex flex-col items-center justify-center text-[11px] font-medium cursor-pointer ${
            subView === 'evidence' ? 'text-teal-800' : 'text-slate-500'
          }`}
        >
          <ReceiptText className="w-4 h-4 mb-0.5" />
          <span>Evidence</span>
        </button>
        <button
          type="button"
          onClick={onNavigateOps}
          className="flex flex-col items-center justify-center text-[11px] font-medium text-slate-500 cursor-pointer"
        >
          <ExternalLink className="w-4 h-4 mb-0.5" />
          <span>Portals</span>
        </button>
      </nav>
    </div>
  );
}
