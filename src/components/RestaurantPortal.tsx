import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Flag, PlusCircle, ShieldOff } from 'lucide-react';
import {
  AuthorisationStatus,
  ChannelType,
  EligibilityContext,
  RestaurantAuthorisation,
  SessionUser,
  UserRole,
  formatChannelLabel,
  formatPaiseToInr,
} from '../shared/types';
import { apiRequest, formatShortTimestamp } from '../lib/api';

interface RestaurantPortalProps {
  currentUser: SessionUser | null;
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void;
  onRequestRoleSwitch: (role: UserRole) => void;
}

interface WorkspaceData {
  restaurants: Array<{ id: string; name: string; cuisine: string; is_sponsored: number }>;
  activeRestaurantId: string;
  locations: Array<{ id: string; restaurant_id: string; locality: string; delivery_zone: string; direct_order_channel_label: string }>;
  menuItems: Array<{ id: string; location_id: string; dish_name: string; portion_descriptor: string; locality: string }>;
  authorisations: RestaurantAuthorisation[];
  channelPrices: Array<{
    id: string;
    location_id: string;
    menu_item_id: string;
    dish_name: string;
    locality: string;
    channel_type: ChannelType;
    provider_id: string | null;
    provider_name: string | null;
    base_price_paise: number;
    discount_paise: number;
    tax_paise: number | null;
    packaging_fee_paise: number | null;
    delivery_fee_paise: number | null;
    platform_fee_paise: number | null;
    final_total_paise: number | null;
    verification_status: string;
    availability_status: string;
    valid_until: string;
  }>;
  disputes: Array<{
    id: string;
    dish_name: string;
    dispute_type: string;
    reason: string;
    status: string;
    created_at: string;
    resolution: string | null;
  }>;
}

export function RestaurantPortal({ currentUser, onNotify, onRequestRoleSwitch }: RestaurantPortalProps) {
  const [section, setSection] = useState<'prices' | 'authorisations' | 'disputes'>('prices');
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [selectedRestId, setSelectedRestId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Price publishing form state (Flow A.3 & A.4)
  const [formLocationId, setFormLocationId] = useState('');
  const [formMenuItemId, setFormMenuItemId] = useState('');
  const [formChannel, setFormChannel] = useState<ChannelType>(ChannelType.DIRECT_DELIVERY);
  const [baseRupees, setBaseRupees] = useState('140');
  const [discountRupees, setDiscountRupees] = useState('0');
  const [taxRupees, setTaxRupees] = useState('7');
  const [packagingRupees, setPackagingRupees] = useState('10');
  const [deliveryRupees, setDeliveryRupees] = useState('18');
  const [deliveryUnknown, setDeliveryUnknown] = useState(false);
  const [validDays, setValidDays] = useState('14');
  const [availability, setAvailability] = useState<'AVAILABLE' | 'OUT_OF_STOCK' | 'PAUSED'>('AVAILABLE');
  const [savingPrice, setSavingPrice] = useState(false);

  // Authorisation form state (Flow A.2)
  const [authLocId, setAuthLocId] = useState('');
  const [grantorName, setGrantorName] = useState('');
  const [grantorRole, setGrantorRole] = useState('Managing Partner');
  const [docRef, setDocRef] = useState('DOC-AUTH-IND-2026-NEW.pdf');
  const [authChannels, setAuthChannels] = useState<ChannelType[]>([
    ChannelType.DINE_IN,
    ChannelType.PICKUP,
    ChannelType.DIRECT_DELIVERY,
  ]);

  // Dispute form state
  const [disputePriceId, setDisputePriceId] = useState('');
  const [disputeType, setDisputeType] = useState('INACCURATE_PRICE');
  const [disputeReason, setDisputeReason] = useState('');

  const authorizedRole =
    currentUser?.role === UserRole.RESTAURANT_OWNER || currentUser?.role === UserRole.LEGAL_ADMIN;

  const loadWorkspace = async (restId?: string) => {
    if (!authorizedRole) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = restId ? `?restaurantId=${encodeURIComponent(restId)}` : '';
      const data = await apiRequest<WorkspaceData>(`/api/restaurant/workspace${qs}`);
      setWorkspace(data);
      setSelectedRestId(data.activeRestaurantId);
      if (data.locations.length > 0) {
        const firstLoc = data.locations[0].id;
        setFormLocationId((prev) => (data.locations.some((l) => l.id === prev) ? prev : firstLoc));
        setAuthLocId((prev) => (data.locations.some((l) => l.id === prev) ? prev : firstLoc));
      }
      if (data.menuItems.length > 0) {
        setFormMenuItemId((prev) => (data.menuItems.some((m) => m.id === prev) ? prev : data.menuItems[0].id));
      }
      if (data.channelPrices.length > 0 && !disputePriceId) {
        setDisputePriceId(data.channelPrices[0].id);
      }
      if (!grantorName && currentUser) {
        setGrantorName(currentUser.name);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load restaurant portal.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadWorkspace(selectedRestId || undefined);
  }, [currentUser?.id, selectedRestId]);

  if (!authorizedRole) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          <p className="text-xs font-medium text-amber-800">Server-Side Access Control (V-18)</p>
          <h1 className="text-xl font-bold text-slate-900 mt-1">Restaurant Direct Pricing Portal</h1>
          <p className="text-sm text-slate-600 mt-2">
            Your active role ({currentUser?.role ?? 'None'}) does not have permission to manage restaurant authorisations or channel prices. Switch to a Restaurant Owner or Legal Admin persona to access Flow A.
          </p>
          <button
            type="button"
            onClick={() => onRequestRoleSwitch(UserRole.RESTAURANT_OWNER)}
            className="mt-5 px-4 py-2.5 min-h-[44px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            Switch to Restaurant Owner persona
          </button>
        </div>
      </div>
    );
  }

  const toPaise = (v: string) => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  };

  const previewBase = toPaise(baseRupees);
  const previewDiscount = toPaise(discountRupees);
  const previewTax = toPaise(taxRupees);
  const previewPack = toPaise(packagingRupees);
  const previewDel = deliveryUnknown ? null : toPaise(deliveryRupees);
  const previewTotal =
    previewDel === null ? null : Math.max(0, previewBase - previewDiscount) + previewTax + previewPack + previewDel;

  const filteredMenuItems = workspace?.menuItems.filter((m) => m.location_id === formLocationId) ?? [];
  const activeAuthForOutlet = workspace?.authorisations.find(
    (a) =>
      a.locationId === formLocationId &&
      a.status === AuthorisationStatus.ACTIVE &&
      a.permittedChannels.includes(formChannel),
  );

  const handlePublishPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    setSavingPrice(true);
    try {
      await apiRequest('/api/restaurant/channel-prices', {
        method: 'POST',
        body: JSON.stringify({
          restaurantId: workspace.activeRestaurantId,
          locationId: formLocationId,
          menuItemId: formMenuItemId,
          channelType: formChannel,
          basePricePaise: previewBase,
          discountPaise: previewDiscount,
          taxPaise: previewTax,
          packagingFeePaise: previewPack,
          deliveryFeePaise: previewDel,
          platformFeePaise: 0,
          serviceFeePaise: 0,
          otherMandatoryFeePaise: 0,
          minimumOrderShortfallPaise: 0,
          availabilityStatus: availability,
          eligibilityContext: EligibilityContext.STANDARD_GUEST,
          validDays: Number.parseInt(validDays, 10) || 14,
        }),
      });
      onNotify(`Published ${formatChannelLabel(formChannel)} price independently (other channels untouched).`, 'success');
      await loadWorkspace(workspace.activeRestaurantId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to publish price.', 'error');
    } finally {
      setSavingPrice(false);
    }
  };

  const handleGrantAuthorisation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    try {
      await apiRequest('/api/restaurant/authorisations', {
        method: 'POST',
        body: JSON.stringify({
          restaurantId: workspace.activeRestaurantId,
          locationId: authLocId,
          grantorName,
          grantorRole,
          evidenceDocumentRef: docRef,
          permittedChannels: authChannels,
          permittedContent: ['MENU_ITEMS', 'PRICES', 'PROMOTIONS', 'EXTERNAL_ORDER_LINKS'],
          permittedActions: ['DISPLAY', 'STORE', 'VERIFIED_COMPARISON', 'EXTERNAL_REDIRECT'],
          effectiveDays: 90,
        }),
      });
      onNotify('Granted active publishing & comparison authorisation.', 'success');
      await loadWorkspace(workspace.activeRestaurantId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to grant authorisation.', 'error');
    }
  };

  const handleWithdrawAuth = async (authId: string) => {
    try {
      await apiRequest(`/api/restaurant/authorisations/${authId}/withdraw`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Withdrawn via Restaurant Portal control (V-01 / AC-15).' }),
      });
      onNotify('Authorisation withdrawn. Affected direct prices and savings claims are immediately suppressed.', 'success');
      await loadWorkspace(workspace?.activeRestaurantId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to withdraw authorisation.', 'error');
    }
  };

  const handleSubmitDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disputePriceId || !disputeReason.trim()) return;
    try {
      await apiRequest('/api/disputes', {
        method: 'POST',
        body: JSON.stringify({
          channelPriceId: disputePriceId,
          disputeType,
          reason: disputeReason,
        }),
      });
      setDisputeReason('');
      onNotify('Price dispute filed. Record is excluded from savings claims pending reviewer verification.', 'success');
      await loadWorkspace(workspace?.activeRestaurantId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not file dispute.', 'error');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Desktop Sidebar */}
        <aside className="w-full lg:w-64 shrink-0 bg-white border border-slate-200 rounded-xl p-4 space-y-5">
          <div>
            <p className="text-xs text-slate-500">Flow A · Restaurant Portal</p>
            <h1 className="text-base font-bold text-slate-900 mt-0.5">
              {workspace?.restaurants.find((r) => r.id === workspace.activeRestaurantId)?.name ?? 'Restaurant Workspace'}
            </h1>
            {workspace && workspace.restaurants.length > 1 && (
              <select
                aria-label="Select restaurant"
                value={workspace.activeRestaurantId}
                onChange={(e) => setSelectedRestId(e.target.value)}
                className="mt-2 w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50"
              >
                {workspace.restaurants.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            )}
          </div>

          <nav className="space-y-1">
            {(
              [
                { id: 'prices', label: 'Channel Pricing', icon: PlusCircle },
                { id: 'authorisations', label: 'Publishing Authorisations', icon: FileText },
                { id: 'disputes', label: 'Disputes & Corrections', icon: Flag },
              ] as const
            ).map((nav) => {
              const Icon = nav.icon;
              const active = section === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => setSection(nav.id)}
                  className={`w-full min-h-[40px] px-3 py-2 text-xs font-medium rounded-lg flex items-center gap-2.5 cursor-pointer transition-colors ${
                    active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="whitespace-nowrap">{nav.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="pt-4 border-t border-slate-200 text-xs text-slate-600 space-y-1.5">
            <p className="font-semibold text-slate-900">Enforced Guardrails</p>
            <p>Active outlet authorisation is required before any direct price publishes.</p>
            <p>Dine-in, Pickup, and Direct Delivery schedules never inherit prices across channels.</p>
          </div>
        </aside>

        {/* Main Workspace Canvas */}
        <main className="flex-1 min-w-0 w-full space-y-6">
          {loading ? (
            <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ) : error ? (
            <div className="bg-white border border-red-200 rounded-xl p-5 text-sm text-red-700">{error}</div>
          ) : !workspace ? null : (
            <>
              {/* SECTION 1: CHANNEL PRICING */}
              {section === 'prices' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                    {/* Direct Price Editor */}
                    <form
                      onSubmit={handlePublishPrice}
                      className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                    >
                      <div className="pb-3 border-b border-slate-200">
                        <h2 className="text-base font-bold text-slate-900">Publish Channel-Specific Direct Price</h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          All values convert to exact integer INR paise. Never inherited into other channels.
                        </p>
                      </div>

                      {!activeAuthForOutlet && (
                        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>
                            No active authorisation covers this outlet and {formatChannelLabel(formChannel)}. Publishing will be rejected server-side until authorisation is active (V-01 / AC-02).
                          </span>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Outlet</label>
                          <select
                            value={formLocationId}
                            onChange={(e) => {
                              const nextLoc = e.target.value;
                              setFormLocationId(nextLoc);
                              const firstItem = workspace.menuItems.find((m) => m.location_id === nextLoc);
                              if (firstItem) setFormMenuItemId(firstItem.id);
                            }}
                            className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            {workspace.locations.map((l) => (
                              <option key={l.id} value={l.id}>{l.locality}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Menu Item</label>
                          <select
                            value={formMenuItemId}
                            onChange={(e) => setFormMenuItemId(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            {filteredMenuItems.map((m) => (
                              <option key={m.id} value={m.id}>{m.dish_name} ({m.portion_descriptor})</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Channel Schedule</label>
                          <select
                            value={formChannel}
                            onChange={(e) => setFormChannel(e.target.value as ChannelType)}
                            className="w-full min-h-[40px] px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value={ChannelType.DIRECT_DELIVERY}>Direct delivery</option>
                            <option value={ChannelType.PICKUP}>Pickup</option>
                            <option value={ChannelType.DINE_IN}>Dine-in</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Availability</label>
                          <select
                            value={availability}
                            onChange={(e) => setAvailability(e.target.value as 'AVAILABLE' | 'OUT_OF_STOCK' | 'PAUSED')}
                            className="w-full min-h-[40px] px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value="AVAILABLE">Available</option>
                            <option value="OUT_OF_STOCK">Out of stock</option>
                            <option value="PAUSED">Paused</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Valid Window (Days)</label>
                          <input
                            type="number"
                            min="1"
                            max="90"
                            value={validDays}
                            onChange={(e) => setValidDays(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Base Price (₹)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={baseRupees}
                            onChange={(e) => setBaseRupees(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Discount (₹)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={discountRupees}
                            onChange={(e) => setDiscountRupees(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Taxes / GST (₹)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={taxRupees}
                            onChange={(e) => setTaxRupees(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Packaging Fee (₹)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={packagingRupees}
                            onChange={(e) => setPackagingRupees(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div className="col-span-2">
                          <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Fee (₹)</label>
                          <div className="flex items-center gap-3">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={deliveryUnknown}
                              value={deliveryRupees}
                              onChange={(e) => setDeliveryRupees(e.target.value)}
                              className="w-32 min-h-[40px] px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg disabled:bg-slate-100"
                            />
                            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={deliveryUnknown}
                                onChange={(e) => setDeliveryUnknown(e.target.checked)}
                              />
                              <span>Unknown mandatory fee (blocks savings)</span>
                            </label>
                          </div>
                        </div>
                      </div>

                      <div className="pt-2 flex justify-end">
                        <button
                          type="submit"
                          disabled={savingPrice}
                          className="px-4 py-2 min-h-[42px] bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white text-xs font-semibold rounded-lg cursor-pointer"
                        >
                          {savingPrice ? 'Validating & Publishing...' : 'Validate & Publish Channel Price'}
                        </button>
                      </div>
                    </form>

                    {/* Live Customer Disclosure Preview (Flow A.4) */}
                    <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
                      <div>
                        <p className="text-xs font-medium text-teal-800">Customer Display &amp; Disclosure Preview</p>
                        <h3 className="text-base font-bold text-slate-900 mt-1">
                          {filteredMenuItems.find((m) => m.id === formMenuItemId)?.dish_name ?? 'Select a menu item'}
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          SAMPLE · Restaurant-provided price · {formatChannelLabel(formChannel)}
                        </p>

                        <dl className="mt-4 space-y-2 text-xs border-t border-slate-100 pt-3">
                          <div className="flex justify-between">
                            <dt className="text-slate-600">Base price</dt>
                            <dd className="font-mono tabular-nums text-slate-900">{formatPaiseToInr(previewBase)}</dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-600">Discount</dt>
                            <dd className="font-mono tabular-nums text-slate-900">-{formatPaiseToInr(previewDiscount)}</dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-600">Tax + Packaging</dt>
                            <dd className="font-mono tabular-nums text-slate-900">{formatPaiseToInr(previewTax + previewPack)}</dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-600">Delivery fee</dt>
                            <dd className={`font-mono tabular-nums ${previewDel === null ? 'text-amber-700 font-semibold' : 'text-slate-900'}`}>
                              {formatPaiseToInr(previewDel)}
                            </dd>
                          </div>
                          <div className="flex justify-between pt-2 border-t border-slate-200 font-semibold">
                            <dt className="text-slate-900">Full payable total</dt>
                            <dd className="font-mono tabular-nums text-sm text-slate-900">{formatPaiseToInr(previewTotal)}</dd>
                          </div>
                        </dl>
                      </div>

                      <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-500 space-y-1">
                        <p>
                          Authorisation gate:{' '}
                          <span className={activeAuthForOutlet ? 'text-teal-800 font-semibold' : 'text-red-700 font-semibold'}>
                            {activeAuthForOutlet ? `ACTIVE (${activeAuthForOutlet.id})` : 'BLOCKED — Authorisation required'}
                          </span>
                        </p>
                        <p>Ordering takes place on the restaurant/provider platform.</p>
                      </div>
                    </div>
                  </div>

                  {/* Active Channel Price Ledger */}
                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200">
                      <h2 className="text-sm font-bold text-slate-900">Channel Price Schedules (Independent by Channel)</h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                            <th className="py-2.5 px-4">Dish &amp; Outlet</th>
                            <th className="py-2.5 px-4">Channel</th>
                            <th className="py-2.5 px-4">Source</th>
                            <th className="py-2.5 px-4 text-right">Base</th>
                            <th className="py-2.5 px-4 text-right">Full Total</th>
                            <th className="py-2.5 px-4">Status</th>
                            <th className="py-2.5 px-4">Valid Until</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {workspace.channelPrices.map((cp) => (
                            <tr key={cp.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4">
                                <p className="font-medium text-slate-900">{cp.dish_name}</p>
                                <p className="text-slate-500">{cp.locality}</p>
                              </td>
                              <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{formatChannelLabel(cp.channel_type)}</td>
                              <td className="py-2.5 px-4 text-slate-600">
                                {cp.provider_id ? cp.provider_name ?? 'Alternate channel' : 'Restaurant direct'}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaiseToInr(cp.base_price_paise)}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                                {formatPaiseToInr(cp.final_total_paise)}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700">{cp.verification_status}</td>
                              <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                {formatShortTimestamp(cp.valid_until)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 2: PUBLISHING AUTHORISATIONS (FR-115, AC-02, AC-15) */}
              {section === 'authorisations' && (
                <div className="space-y-6">
                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200">
                      <h2 className="text-sm font-bold text-slate-900">Documented Restaurant Publishing Authorisations</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Withdrawing an authorisation immediately suppresses affected direct prices and dependent savings claims (AC-15).
                      </p>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {workspace.authorisations.map((auth) => (
                        <div key={auth.id} className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className={`font-semibold ${auth.status === AuthorisationStatus.ACTIVE ? 'text-teal-800' : 'text-red-700'}`}>
                                {auth.status}
                              </span>
                              <span className="text-slate-400">·</span>
                              <span className="font-semibold text-slate-900">{auth.locality}</span>
                              <span className="text-slate-400">·</span>
                              <span className="font-mono text-slate-500">{auth.evidenceDocumentRef}</span>
                            </div>
                            <p className="text-xs text-slate-700">
                              Grantor: <strong>{auth.grantorName}</strong> ({auth.grantorRole}) · Scope: {auth.authorisationScope}
                            </p>
                            <p className="text-xs text-slate-500 font-mono tabular-nums">
                              Channels: {auth.permittedChannels.join(', ')} · Valid until {formatShortTimestamp(auth.effectiveTo)}
                            </p>
                            {auth.withdrawalReason && (
                              <p className="text-xs text-red-700">Withdrawal reason: {auth.withdrawalReason}</p>
                            )}
                          </div>
                          {auth.status === AuthorisationStatus.ACTIVE && (
                            <button
                              type="button"
                              onClick={() => handleWithdrawAuth(auth.id)}
                              className="px-3.5 py-2 min-h-[40px] border border-red-300 text-red-800 hover:bg-red-50 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <ShieldOff className="w-3.5 h-3.5" />
                              <span>Withdraw Authorisation</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Grant New / Renew Authorisation Form */}
                  <form onSubmit={handleGrantAuthorisation} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <h3 className="text-sm font-bold text-slate-900">Record New / Renewed Outlet Authorisation</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Outlet</label>
                        <select
                          value={authLocId}
                          onChange={(e) => setAuthLocId(e.target.value)}
                          className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          {workspace.locations.map((l) => (
                            <option key={l.id} value={l.id}>{l.locality}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Grantor Name</label>
                        <input
                          type="text"
                          value={grantorName}
                          onChange={(e) => setGrantorName(e.target.value)}
                          required
                          className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Grantor Role</label>
                        <input
                          type="text"
                          value={grantorRole}
                          onChange={(e) => setGrantorRole(e.target.value)}
                          required
                          className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Evidence Doc Reference</label>
                        <input
                          type="text"
                          value={docRef}
                          onChange={(e) => setDocRef(e.target.value)}
                          required
                          className="w-full min-h-[40px] px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
                      <span className="font-medium">Permitted Channels:</span>
                      {[ChannelType.DINE_IN, ChannelType.PICKUP, ChannelType.DIRECT_DELIVERY, ChannelType.THIRD_PARTY_DELIVERY].map((ch) => (
                        <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={authChannels.includes(ch)}
                            onChange={(e) => {
                              setAuthChannels((prev) =>
                                e.target.checked ? [...prev, ch] : prev.filter((item) => item !== ch),
                              );
                            }}
                          />
                          <span>{formatChannelLabel(ch)}</span>
                        </label>
                      ))}
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-2 min-h-[40px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Activate Authorisation</span>
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* SECTION 3: DISPUTES & CORRECTIONS (FR-125) */}
              {section === 'disputes' && (
                <div className="space-y-6">
                  <form onSubmit={handleSubmitDispute} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">File Price or Channel Dispute</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Disputed records are immediately excluded from public savings claims pending independent review.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Target Price Record</label>
                        <select
                          value={disputePriceId}
                          onChange={(e) => setDisputePriceId(e.target.value)}
                          className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          {workspace.channelPrices.map((cp) => (
                            <option key={cp.id} value={cp.id}>
                              {cp.dish_name} · {formatChannelLabel(cp.channel_type)} ({formatPaiseToInr(cp.final_total_paise)})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Dispute Type</label>
                        <select
                          value={disputeType}
                          onChange={(e) => setDisputeType(e.target.value)}
                          className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="INACCURATE_PRICE">Inaccurate price / fee</option>
                          <option value="WRONG_CHANNEL">Wrong fulfilment channel</option>
                          <option value="PORTION_MISMATCH">Portion / quantity mismatch</option>
                          <option value="PERMISSION_CONCERN">Permission concern</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Reason &amp; Correction Details</label>
                      <textarea
                        rows={2}
                        value={disputeReason}
                        onChange={(e) => setDisputeReason(e.target.value)}
                        required
                        placeholder="Describe what is inaccurate so reviewers can audit the record..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-2 min-h-[40px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                      >
                        Submit Dispute &amp; Suppress Claim
                      </button>
                    </div>
                  </form>

                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200">
                      <h3 className="text-sm font-bold text-slate-900">Outlet Dispute History</h3>
                    </div>
                    {workspace.disputes.length === 0 ? (
                      <p className="p-5 text-xs text-slate-500">No disputes filed for this restaurant.</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {workspace.disputes.map((d) => (
                          <div key={d.id} className="p-4 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-slate-900">
                                {d.dish_name} · {d.dispute_type}
                              </span>
                              <span className="font-mono text-amber-800 font-semibold">{d.status}</span>
                            </div>
                            <p className="text-slate-700">{d.reason}</p>
                            {d.resolution && <p className="text-teal-800">Resolution: {d.resolution}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
