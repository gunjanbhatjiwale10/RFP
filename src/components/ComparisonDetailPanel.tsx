import { Bookmark, ExternalLink, Flag, ShieldAlert, X } from 'lucide-react';
import {
  ChannelPriceRecord,
  ComparisonOutcome,
  EvaluatedComparison,
  formatBasisPointsToPercent,
  formatChannelLabel,
  formatEligibilityLabel,
  formatPaiseToInr,
} from '../shared/types';
import { formatShortTimestamp } from '../lib/api';

interface ComparisonDetailPanelProps {
  comparison: EvaluatedComparison;
  onClose?: () => void;
  onOrderDirect: (comp: EvaluatedComparison) => void;
  onSaveFoodMemory: (comp: EvaluatedComparison) => void;
  onOpenDispute?: (comp: EvaluatedComparison) => void;
  canFileDispute: boolean;
  isSavedInMemory: boolean;
}

function FeeRow({
  label,
  directVal,
  compVal,
  showComp,
  isDiscount = false,
}: {
  label: string;
  directVal: number | null;
  compVal: number | null | undefined;
  showComp: boolean;
  isDiscount?: boolean;
}) {
  const formatCell = (val: number | null | undefined) => {
    if (val === undefined) return '—';
    if (val === null) return 'Unknown';
    if (isDiscount && val > 0) return `-${formatPaiseToInr(val)}`;
    return formatPaiseToInr(val);
  };

  return (
    <tr className="border-b border-slate-100 last:border-b-0">
      <td className="py-2 text-xs text-slate-600">{label}</td>
      <td className={`py-2 text-xs font-mono tabular-nums text-right ${directVal === null ? 'text-amber-700 font-medium' : 'text-slate-900'}`}>
        {formatCell(directVal)}
      </td>
      {showComp && (
        <td className={`py-2 text-xs font-mono tabular-nums text-right ${compVal === null ? 'text-amber-700 font-medium' : 'text-slate-900'}`}>
          {formatCell(compVal)}
        </td>
      )}
    </tr>
  );
}

function scaleItemVal(val: number | null | undefined, qty: number): number | null | undefined {
  if (val === null || val === undefined) return val;
  return val * qty;
}

export function ComparisonDetailPanel({
  comparison,
  onClose,
  onOrderDirect,
  onSaveFoodMemory,
  onOpenDispute,
  canFileDispute,
  isSavedInMemory,
}: ComparisonDetailPanelProps) {
  const { directPrice, comparatorPrice, disclosure, outcome } = comparison;
  const qty = disclosure.quantity;
  const hasVerifiedComparison =
    outcome === ComparisonOutcome.VERIFIED_SAVING || outcome === ComparisonOutcome.VERIFIED_NO_SAVING;
  const showCompColumn = Boolean(comparatorPrice);

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <p className="text-xs text-slate-500">
            {comparison.isSample ? 'SAMPLE · ' : ''}
            {comparison.restaurantName} · {comparison.locality}
            {comparison.isSponsored ? ' · Sponsored' : ''}
          </p>
          <h2 className="text-lg font-bold text-slate-900 mt-1">{comparison.dishName}</h2>
          <p className="text-xs text-slate-600 mt-1">
            {qty} × {disclosure.portionDescriptor} · {formatChannelLabel(disclosure.directChannel)} · {formatEligibilityLabel(disclosure.eligibilityContext)}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comparison details"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Savings / Outcome Summary */}
      <div className="py-4 border-b border-slate-200">
        {outcome === ComparisonOutcome.VERIFIED_SAVING && comparison.savingPaise !== null ? (
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-teal-800">Verified Direct Price Advantage</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-teal-800 mt-0.5">
                Save {formatPaiseToInr(comparison.savingPaise)} ({formatBasisPointsToPercent(comparison.savingPercentBasisPoints)})
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs text-slate-500">Direct vs Alternate Total</p>
              <p className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                {formatPaiseToInr(comparison.directTotalPaise)} vs {formatPaiseToInr(comparison.comparatorTotalPaise)}
              </p>
            </div>
          </div>
        ) : outcome === ComparisonOutcome.VERIFIED_NO_SAVING ? (
          <div>
            <p className="text-xs font-medium text-slate-700">Verified comparison — No direct saving</p>
            <p className="text-sm text-slate-600 mt-1">
              Restaurant-provided direct total ({formatPaiseToInr(comparison.directTotalPaise)}) is not lower than the verified alternate-channel total ({formatPaiseToInr(comparison.comparatorTotalPaise)}) for this selection.
            </p>
          </div>
        ) : (
          <div>
            <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              Verified comparison unavailable
            </p>
            <p className="text-sm text-slate-700 mt-1">
              {comparison.suppressionReason ?? 'Verification, permission, freshness, or comparability requirements were not met.'}
            </p>
            <p className="text-xs text-slate-500 mt-1.5">
              FoodCompare never fills missing or unverified competitor prices with estimates.
            </p>
          </div>
        )}
      </div>

      {/* Full Payable Cost Breakdown Table (FR-120) */}
      <div className="py-4 border-b border-slate-200">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-slate-900">How this comparison works</h3>
          <span className="text-xs text-slate-500">All amounts in INR</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="pb-2">Charge component</th>
                <th className="pb-2 text-right">Direct ({formatChannelLabel(directPrice.channelType)})</th>
                {showCompColumn && (
                  <th className="pb-2 text-right">
                    {disclosure.comparatorDisplayLabel ?? 'Verified alternate-channel price'}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              <FeeRow
                label={`Item base price (${qty}×)`}
                directVal={scaleItemVal(directPrice.basePricePaise, qty) ?? null}
                compVal={scaleItemVal(comparatorPrice?.basePricePaise, qty)}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Eligible discount"
                directVal={scaleItemVal(directPrice.discountPaise, qty) ?? null}
                compVal={scaleItemVal(comparatorPrice?.discountPaise, qty)}
                showComp={showCompColumn}
                isDiscount
              />
              <FeeRow
                label="Taxes / GST"
                directVal={scaleItemVal(directPrice.taxPaise, qty) ?? null}
                compVal={scaleItemVal(comparatorPrice?.taxPaise, qty)}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Packaging fee"
                directVal={scaleItemVal(directPrice.packagingFeePaise, qty) ?? null}
                compVal={scaleItemVal(comparatorPrice?.packagingFeePaise, qty)}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Delivery fee"
                directVal={directPrice.deliveryFeePaise}
                compVal={comparatorPrice?.deliveryFeePaise}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Platform fee"
                directVal={directPrice.platformFeePaise}
                compVal={comparatorPrice?.platformFeePaise}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Service fee"
                directVal={directPrice.serviceFeePaise}
                compVal={comparatorPrice?.serviceFeePaise}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Other mandatory fees"
                directVal={directPrice.otherMandatoryFeePaise}
                compVal={comparatorPrice?.otherMandatoryFeePaise}
                showComp={showCompColumn}
              />
              <FeeRow
                label="Min-order shortfall"
                directVal={directPrice.minimumOrderShortfallPaise}
                compVal={comparatorPrice?.minimumOrderShortfallPaise}
                showComp={showCompColumn}
              />
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-300 font-semibold">
                <td className="pt-2.5 text-xs text-slate-900">Full payable total</td>
                <td className="pt-2.5 text-sm font-mono tabular-nums text-right text-slate-900">
                  {formatPaiseToInr(comparison.directTotalPaise)}
                </td>
                {showCompColumn && (
                  <td className="pt-2.5 text-sm font-mono tabular-nums text-right text-slate-900">
                    {hasVerifiedComparison ? formatPaiseToInr(comparison.comparatorTotalPaise) : 'Suppressed'}
                  </td>
                )}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Disclosure Metadata (FR-121, Required Labels) */}
      <dl className="py-4 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-xs">
        <div>
          <dt className="text-slate-500">Direct source &amp; status</dt>
          <dd className="text-slate-900 font-medium mt-0.5">
            Restaurant-provided price · {disclosure.directVerificationStatus}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Last checked</dt>
          <dd className="text-slate-900 font-mono tabular-nums mt-0.5">
            Last checked: {formatShortTimestamp(disclosure.directLastCheckedAt)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Comparison basis</dt>
          <dd className="text-slate-900 mt-0.5">{disclosure.comparisonBasis}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Match quality &amp; expiry</dt>
          <dd className="text-slate-900 font-mono tabular-nums mt-0.5">
            {disclosure.matchConfidence ?? 'No comparator'} · Valid until {formatShortTimestamp(disclosure.evidenceValidUntil)}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-slate-500">Assumptions &amp; eligibility</dt>
          <dd className="text-slate-700 mt-0.5 space-y-0.5">
            <p>Offer eligibility applies: {formatEligibilityLabel(disclosure.eligibilityContext)} · Zone: {disclosure.deliveryZone}</p>
            {disclosure.assumptionsAndExclusions.map((note, idx) => (
              <p key={idx} className="text-slate-600">{note}</p>
            ))}
          </dd>
        </div>
      </dl>

      {/* Primary & Secondary Actions */}
      <div className="pt-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={!comparison.directOrderUrl || comparison.directTotalPaise === null}
            onClick={() => onOrderDirect(comparison)}
            className="flex-1 min-h-[44px] px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
          >
            <span>Order direct</span>
            <ExternalLink className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSaveFoodMemory(comparison)}
            className="min-h-[44px] px-4 py-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-medium rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Bookmark className="w-4 h-4" />
            <span>{isSavedInMemory ? 'Saved in Memory' : 'Save to Memory'}</span>
          </button>
          {canFileDispute && onOpenDispute && (
            <button
              type="button"
              onClick={() => onOpenDispute(comparison)}
              className="min-h-[44px] px-3 py-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Flag className="w-3.5 h-3.5" />
              <span>Dispute</span>
            </button>
          )}
        </div>
        <p className="text-xs text-slate-500">
          {disclosure.externalOrderingDisclosure}
        </p>
      </div>
    </div>
  );
}
