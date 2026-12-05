import crypto from 'crypto';
import type Database from 'better-sqlite3';
import {
  AdapterDescriptor,
  AuthorisationStatus,
  ChannelPriceRecord,
  ChannelType,
  ComparisonOutcome,
  DisclosureSnapshot,
  DisputeStatus,
  EligibilityContext,
  EvaluatedComparison,
  EvidenceSourceType,
  FeeBreakdownPaise,
  MatchConfidence,
  ProviderRegistryStatus,
  SessionUser,
  SourceClass,
  TotalCostResult,
  UserRole,
  VerificationStatus,
} from '../../src/shared/types.ts';

export const EXTERNAL_ORDERING_DISCLOSURE =
  'Ordering takes place on the restaurant/provider platform. Clicking an external link does not create a confirmed order, payment, or fulfilment.';

export const PROHIBITED_WORDING_PATTERNS = [
  /always cheaper/i,
  /all apps charge more/i,
  /lowest in indore/i,
  /other apps cost more/i,
];

export function validateSafeCopy(text: string): { valid: boolean; matchedPattern: string | null } {
  for (const pattern of PROHIBITED_WORDING_PATTERNS) {
    if (pattern.test(text)) {
      return { valid: false, matchedPattern: pattern.source };
    }
  }
  return { valid: true, matchedPattern: null };
}

export function getEffectiveNow(db: Database.Database, overrideNow?: Date): Date {
  if (overrideNow) return overrideNow;
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'clock_offset_minutes'`).get() as { value: string } | undefined;
  const offsetMin = row ? Number.parseInt(row.value, 10) : 0;
  return new Date(Date.now() + (Number.isFinite(offsetMin) ? offsetMin : 0) * 60 * 1000);
}

// ============================================================================
// 1. TotalCostCalculator (V-04, V-05, FR-120, FR-122)
// ============================================================================
export function calculateTotalCostPaise(fees: FeeBreakdownPaise, quantityMultiplier = 1): TotalCostResult {
  const validationErrors: string[] = [];
  const unknownFields: string[] = [];

  if (!Number.isInteger(quantityMultiplier) || quantityMultiplier <= 0) {
    validationErrors.push('Quantity multiplier must be a positive integer.');
  }

  const checkInt = (label: string, val: number | null, allowNull: boolean) => {
    if (val === null || val === undefined) {
      if (allowNull) {
        unknownFields.push(label);
      } else {
        validationErrors.push(`${label} is required.`);
      }
      return;
    }
    if (!Number.isInteger(val)) {
      validationErrors.push(`${label} must be an integer in INR paise (never floating-point).`);
    } else if (val < 0) {
      validationErrors.push(`${label} cannot be negative.`);
    }
  };

  checkInt('base_price_paise', fees.basePricePaise, false);
  checkInt('discount_paise', fees.discountPaise, false);
  checkInt('tax_paise', fees.taxPaise, true);
  checkInt('packaging_fee_paise', fees.packagingFeePaise, true);
  checkInt('delivery_fee_paise', fees.deliveryFeePaise, true);
  checkInt('platform_fee_paise', fees.platformFeePaise, true);
  checkInt('service_fee_paise', fees.serviceFeePaise, true);
  checkInt('other_mandatory_fee_paise', fees.otherMandatoryFeePaise, true);
  checkInt('minimum_order_shortfall_paise', fees.minimumOrderShortfallPaise, true);

  if (fees.discountPaise > fees.basePricePaise) {
    validationErrors.push('Discount cannot exceed base item price.');
  }

  const scaledBase = fees.basePricePaise * quantityMultiplier;
  const scaledDiscount = fees.discountPaise * quantityMultiplier;
  const subtotalAfterDiscountPaise = Math.max(0, scaledBase - scaledDiscount);

  if (validationErrors.length > 0 || unknownFields.length > 0) {
    return {
      calculable: false,
      finalTotalPaise: null,
      subtotalAfterDiscountPaise,
      unknownFields,
      validationErrors,
    };
  }

  // Item-proportional components (base, discount, tax, packaging) scale with quantity;
  // order-level mandatory charges (delivery, platform, service, other, shortfall) are NOT double-counted.
  const scaledTax = (fees.taxPaise ?? 0) * quantityMultiplier;
  const scaledPackaging = (fees.packagingFeePaise ?? 0) * quantityMultiplier;
  const orderLevelCharges =
    (fees.deliveryFeePaise ?? 0) +
    (fees.platformFeePaise ?? 0) +
    (fees.serviceFeePaise ?? 0) +
    (fees.otherMandatoryFeePaise ?? 0) +
    (fees.minimumOrderShortfallPaise ?? 0);

  const finalTotalPaise = subtotalAfterDiscountPaise + scaledTax + scaledPackaging + orderLevelCharges;

  return {
    calculable: true,
    finalTotalPaise,
    subtotalAfterDiscountPaise,
    unknownFields: [],
    validationErrors: [],
  };
}

export function calculateSavings(
  directTotalPaise: number,
  comparatorTotalPaise: number,
): { savingPaise: number; savingPercentBasisPoints: number | null } {
  const savingPaise = comparatorTotalPaise - directTotalPaise;
  const savingPercentBasisPoints =
    comparatorTotalPaise > 0
      ? Math.round((savingPaise * 10000) / comparatorTotalPaise)
      : null;
  return { savingPaise, savingPercentBasisPoints };
}

// ============================================================================
// 2. ProviderPermissionRegistry (V-02, FR-116, AC-04) — DENY by default
// ============================================================================
export interface PermissionCheckResult {
  allowed: boolean;
  allowedDisplay: boolean;
  allowedStorage: boolean;
  allowedComparison: boolean;
  reason: string | null;
  providerName: string | null;
  termsProfileId: string | null;
}

export function evaluateProviderPermission(
  db: Database.Database,
  providerId: string | null,
  now: Date,
  requiredAction: 'INGEST' | 'STORE' | 'DISPLAY' | 'COMPARE' = 'COMPARE',
): PermissionCheckResult {
  if (!providerId) {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: 'Missing provider identity; third-party operations default to DENY.',
      providerName: null,
      termsProfileId: null,
    };
  }

  const provider = db.prepare(`
    SELECT id, name, adapter_enabled, registry_status FROM providers WHERE id = ?
  `).get(providerId) as { id: string; name: string; adapter_enabled: number; registry_status: ProviderRegistryStatus } | undefined;

  if (!provider) {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: 'Provider not found in registry (DENY by default).',
      providerName: null,
      termsProfileId: null,
    };
  }

  if (provider.adapter_enabled !== 1) {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: `Provider adapter for ${provider.name} is disabled (fail-closed DENY).`,
      providerName: provider.name,
      termsProfileId: null,
    };
  }

  if (provider.registry_status !== ProviderRegistryStatus.APPROVED) {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: `Provider registry status is ${provider.registry_status} (APPROVED required).`,
      providerName: provider.name,
      termsProfileId: null,
    };
  }

  const profile = db.prepare(`
    SELECT * FROM provider_terms_profiles
    WHERE provider_id = ?
    ORDER BY effective_to DESC
    LIMIT 1
  `).get(providerId) as {
    id: string;
    allowed_collection_methods: string;
    allowed_storage: number;
    allowed_display: number;
    allowed_comparison: number;
    effective_from: string;
    effective_to: string;
    legal_review_status: string;
    status: string;
  } | undefined;

  if (!profile) {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: 'No ProviderTermsProfile found (missing permission defaults to DENY).',
      providerName: provider.name,
      termsProfileId: null,
    };
  }

  if (profile.status !== 'ACTIVE' || profile.legal_review_status !== 'APPROVED') {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: `ProviderTermsProfile is ${profile.legal_review_status}/${profile.status}.`,
      providerName: provider.name,
      termsProfileId: profile.id,
    };
  }

  const fromMs = Date.parse(profile.effective_from);
  const toMs = Date.parse(profile.effective_to);
  const nowMs = now.getTime();
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || nowMs < fromMs || nowMs >= toMs) {
    return {
      allowed: false,
      allowedDisplay: false,
      allowedStorage: false,
      allowedComparison: false,
      reason: 'ProviderTermsProfile is expired or not yet effective.',
      providerName: provider.name,
      termsProfileId: profile.id,
    };
  }

  const methods = JSON.parse(profile.allowed_collection_methods || '[]') as string[];
  const allowedStorage = profile.allowed_storage === 1;
  const allowedDisplay = profile.allowed_display === 1;
  const allowedComparison = profile.allowed_comparison === 1;

  if (requiredAction === 'INGEST' && (methods.length === 0 || !allowedStorage)) {
    return {
      allowed: false,
      allowedDisplay,
      allowedStorage,
      allowedComparison,
      reason: 'Provider terms do not permit collection and storage.',
      providerName: provider.name,
      termsProfileId: profile.id,
    };
  }

  if (requiredAction === 'COMPARE' && (!allowedStorage || !allowedComparison || methods.length === 0)) {
    return {
      allowed: false,
      allowedDisplay,
      allowedStorage,
      allowedComparison,
      reason: 'Provider terms do not explicitly permit storage and comparison.',
      providerName: provider.name,
      termsProfileId: profile.id,
    };
  }

  if (requiredAction === 'DISPLAY' && !allowedDisplay) {
    return {
      allowed: false,
      allowedDisplay,
      allowedStorage,
      allowedComparison,
      reason: 'Provider terms prohibit brand display.',
      providerName: provider.name,
      termsProfileId: profile.id,
    };
  }

  return {
    allowed: true,
    allowedDisplay,
    allowedStorage,
    allowedComparison,
    reason: null,
    providerName: provider.name,
    termsProfileId: profile.id,
  };
}

// ============================================================================
// 3. RestaurantAuthorisationService (V-01, FR-115, AC-02, AC-15)
// ============================================================================
export function evaluateDirectAuthorisation(
  db: Database.Database,
  restaurantId: string,
  locationId: string,
  channelType: ChannelType,
  requiredAction: 'DISPLAY' | 'VERIFIED_COMPARISON',
  now: Date,
): { authorized: boolean; authorisationId: string | null; reason: string | null } {
  const rows = db.prepare(`
    SELECT * FROM restaurant_price_authorisations
    WHERE restaurant_id = ? AND location_id = ?
    ORDER BY granted_at DESC
  `).all(restaurantId, locationId) as Array<{
    id: string;
    permitted_channels: string;
    permitted_actions: string;
    effective_from: string;
    effective_to: string;
    status: AuthorisationStatus;
  }>;

  if (rows.length === 0) {
    return {
      authorized: false,
      authorisationId: null,
      reason: 'No restaurant publishing authorisation on file for this outlet.',
    };
  }

  const nowMs = now.getTime();
  for (const row of rows) {
    if (row.status !== AuthorisationStatus.ACTIVE) continue;
    const fromMs = Date.parse(row.effective_from);
    const toMs = Date.parse(row.effective_to);
    if (nowMs < fromMs || nowMs >= toMs) continue;

    const channels = JSON.parse(row.permitted_channels || '[]') as string[];
    const actions = JSON.parse(row.permitted_actions || '[]') as string[];
    if (channels.includes(channelType) && actions.includes(requiredAction)) {
      return { authorized: true, authorisationId: row.id, reason: null };
    }
  }

  const latest = rows[0];
  if (latest.status === AuthorisationStatus.WITHDRAWN) {
    return {
      authorized: false,
      authorisationId: latest.id,
      reason: 'Restaurant publishing authorisation was withdrawn.',
    };
  }
  return {
    authorized: false,
    authorisationId: latest.id,
    reason: `Active authorisation does not cover channel ${channelType} and action ${requiredAction}.`,
  };
}

// ============================================================================
// 4. ComparabilityService (V-07, V-08, V-09, V-10, V-11, FR-119)
// ============================================================================
export function areChannelsComparable(directChannel: ChannelType, comparatorChannel: ChannelType): boolean {
  if (directChannel === ChannelType.DINE_IN && comparatorChannel === ChannelType.DINE_IN) return true;
  if (directChannel === ChannelType.PICKUP && comparatorChannel === ChannelType.PICKUP) return true;
  if (directChannel === ChannelType.DIRECT_DELIVERY && comparatorChannel === ChannelType.THIRD_PARTY_DELIVERY) return true;
  return false;
}

export function isEligibilityCompatible(
  priceEligibility: EligibilityContext,
  requestedEligibility: EligibilityContext,
): boolean {
  if (priceEligibility === EligibilityContext.STANDARD_GUEST) return true;
  return priceEligibility === requestedEligibility;
}

export function checkComparability(params: {
  directLocationId: string;
  comparatorLocationId: string;
  directChannel: ChannelType;
  comparatorChannel: ChannelType;
  directQuantity: number;
  comparatorQuantity: number;
  directPortion: string;
  comparatorPortion: string;
  matchConfidence: MatchConfidence;
  directEligibility: EligibilityContext;
  comparatorEligibility: EligibilityContext;
  requestedEligibility: EligibilityContext;
}): { comparable: boolean; code: string; reason: string | null } {
  if (params.directLocationId !== params.comparatorLocationId) {
    return { comparable: false, code: 'OUTLET_MISMATCH', reason: 'Outlet/location mismatch between direct and alternate channel.' };
  }
  if (!areChannelsComparable(params.directChannel, params.comparatorChannel)) {
    return {
      comparable: false,
      code: 'CHANNEL_MISMATCH',
      reason: `Cannot compare ${params.directChannel} against ${params.comparatorChannel} (like-for-like channel required).`,
    };
  }
  if (
    params.matchConfidence === MatchConfidence.APPROXIMATE ||
    params.matchConfidence === MatchConfidence.NOT_COMPARABLE
  ) {
    return {
      comparable: false,
      code: 'MATCH_CONFIDENCE_INSUFFICIENT',
      reason: `Dish match is ${params.matchConfidence}; only EXACT or HIGH_CONFIDENCE matches support verified savings.`,
    };
  }
  if (params.directQuantity !== params.comparatorQuantity) {
    return {
      comparable: false,
      code: 'QUANTITY_MISMATCH',
      reason: `Quantity differs (${params.directQuantity} vs ${params.comparatorQuantity}).`,
    };
  }
  if (params.directPortion.trim().toLowerCase() !== params.comparatorPortion.trim().toLowerCase()) {
    return {
      comparable: false,
      code: 'PORTION_MISMATCH',
      reason: `Portion differs (${params.directPortion} vs ${params.comparatorPortion}).`,
    };
  }
  if (
    !isEligibilityCompatible(params.directEligibility, params.requestedEligibility) ||
    !isEligibilityCompatible(params.comparatorEligibility, params.requestedEligibility)
  ) {
    return {
      comparable: false,
      code: 'ELIGIBILITY_MISMATCH',
      reason: `Offer eligibility applies (${params.comparatorEligibility}) and does not match selected customer context (${params.requestedEligibility}).`,
    };
  }
  return { comparable: true, code: 'COMPARABLE', reason: null };
}

// ============================================================================
// 5. PriceFreshnessJob (V-06, FR-123, AC-07)
// ============================================================================
export function checkFreshness(params: {
  validFrom: string;
  validUntil: string;
  observedAt: string;
  maxAgeMinutes: number;
  now: Date;
}): { fresh: boolean; reason: string | null } {
  const nowMs = params.now.getTime();
  const fromMs = Date.parse(params.validFrom);
  const untilMs = Date.parse(params.validUntil);
  const observedMs = Date.parse(params.observedAt);

  if (Number.isNaN(fromMs) || Number.isNaN(untilMs) || Number.isNaN(observedMs)) {
    return { fresh: false, reason: 'Invalid freshness timestamps.' };
  }
  if (nowMs < fromMs) {
    return { fresh: false, reason: 'Price record is not yet within its effective window.' };
  }
  if (nowMs >= untilMs) {
    return { fresh: false, reason: 'Evidence or price record has expired.' };
  }
  const ageMinutes = (nowMs - observedMs) / (60 * 1000);
  if (ageMinutes > params.maxAgeMinutes) {
    return {
      fresh: false,
      reason: `Evidence exceeded source freshness window (${Math.round(ageMinutes)}m > ${params.maxAgeMinutes}m max).`,
    };
  }
  return { fresh: true, reason: null };
}

export function runFreshnessSweep(db: Database.Database, now: Date, actor: SessionUser): { expiredPrices: number; expiredEvidence: number } {
  const nowIso = now.toISOString();
  const tx = db.transaction(() => {
    const expiredPriceResult = db.prepare(`
      UPDATE channel_prices
      SET verification_status = ?
      WHERE verification_status = ? AND valid_until <= ?
    `).run(VerificationStatus.EXPIRED, VerificationStatus.VERIFIED, nowIso);

    const expiredEvidenceResult = db.prepare(`
      UPDATE price_evidence
      SET verification_status = ?
      WHERE verification_status = ? AND expires_at <= ?
    `).run(VerificationStatus.EXPIRED, VerificationStatus.VERIFIED, nowIso);

    writeAuditLog(db, {
      actor,
      action: 'RUN_FRESHNESS_SWEEP',
      entityType: 'PriceFreshnessJob',
      entityId: 'system',
      summary: `Freshness sweep at ${nowIso}: expired ${expiredPriceResult.changes} channel price(s) and ${expiredEvidenceResult.changes} evidence record(s).`,
      previousSnapshot: null,
      newSnapshot: JSON.stringify({ expiredPrices: expiredPriceResult.changes, expiredEvidence: expiredEvidenceResult.changes, clock: nowIso }),
      disclosureSnapshot: null,
    });

    return {
      expiredPrices: expiredPriceResult.changes,
      expiredEvidence: expiredEvidenceResult.changes,
    };
  });

  const result = tx();
  syncAllComparisonsToDb(db, now);
  return result;
}

// ============================================================================
// 6. DisputeAndAuditService (FR-125, FR-126, V-16, V-17, AC-14)
// ============================================================================
export function writeAuditLog(
  db: Database.Database,
  params: {
    actor: SessionUser;
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
    previousSnapshot: string | null;
    newSnapshot: string | null;
    disclosureSnapshot: string | null;
  },
): string {
  const id = `aud-${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO audit_logs(
      id, actor_id, actor_name, actor_role, action, entity_type, entity_id,
      summary, previous_snapshot, new_snapshot, disclosure_snapshot, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.actor.id,
    params.actor.name,
    params.actor.role,
    params.action,
    params.entityType,
    params.entityId,
    params.summary,
    params.previousSnapshot,
    params.newSnapshot,
    params.disclosureSnapshot,
    new Date().toISOString(),
  );
  return id;
}

// ============================================================================
// 7. Provider Adapters Registry (Section 7 — Fail Closed)
// ============================================================================
export function getAdapterDescriptors(db: Database.Database): AdapterDescriptor[] {
  const providers = db.prepare(`SELECT adapter_key, MAX(adapter_enabled) as any_enabled FROM providers GROUP BY adapter_key`).all() as Array<{
    adapter_key: string;
    any_enabled: number;
  }>;
  const enabledMap = new Map(providers.map((p) => [p.adapter_key, p.any_enabled === 1]));

  return [
    {
      key: 'RestaurantPortalAdapter',
      name: 'Restaurant Portal Direct Adapter',
      sourceType: EvidenceSourceType.RESTAURANT_ATTESTATION,
      allowedActions: ['SUBMIT_DIRECT_PRICE', 'PUBLISH_WITH_AUTHORISATION', 'WITHDRAW'],
      retentionDays: 365,
      refreshMethod: 'Restaurant-authorised portal submission',
      evidenceQuality: 'HIGH_ATTESTED',
      failClosed: true,
      enabled: true,
    },
    {
      key: 'AuthorisedProviderApiAdapter',
      name: 'Authorised Provider API Adapter',
      sourceType: EvidenceSourceType.AUTHORISED_API,
      allowedActions: ['INGEST_IF_APPROVED', 'STORE_WITH_TTL', 'COMPARE_IF_PERMITTED'],
      retentionDays: 30,
      refreshMethod: 'Scheduled authorised API sync (SAMPLE only in G1–G3)',
      evidenceQuality: 'HIGH_API',
      failClosed: true,
      enabled: enabledMap.get('AuthorisedProviderApiAdapter') ?? false,
    },
    {
      key: 'LicensedDataAdapter',
      name: 'Licensed Data Feed Adapter',
      sourceType: EvidenceSourceType.LICENSED_DATA,
      allowedActions: ['INGEST_IF_APPROVED', 'COMPARE_WITH_OPTIONAL_OMITTED_BRAND'],
      retentionDays: 14,
      refreshMethod: 'Licensed batch feed ingestion',
      evidenceQuality: 'LICENSED',
      failClosed: true,
      enabled: enabledMap.get('LicensedDataAdapter') ?? false,
    },
    {
      key: 'PermittedReceiptReviewAdapter',
      name: 'Permitted Receipt Review Adapter',
      sourceType: EvidenceSourceType.PERMITTED_RECEIPT,
      allowedActions: ['QUEUE_PENDING_REVIEW', 'REDACT_PII', 'MANUAL_VERIFICATION'],
      retentionDays: 7,
      refreshMethod: 'User consent submission -> manual reviewer verification',
      evidenceQuality: 'REVIEWED_RECEIPT',
      failClosed: true,
      enabled: enabledMap.get('PermittedReceiptReviewAdapter') ?? false,
    },
  ];
}

// ============================================================================
// 8. SavingsClaimService (V-13, V-15, FR-117, FR-121, FR-122)
// ============================================================================
function loadChannelPriceRow(db: Database.Database, id: string): (ChannelPriceRecord & { maxAgeMinutes: number }) | null {
  const row = db.prepare(`
    SELECT
      cp.*,
      mi.dish_id,
      d.name as dish_name,
      d.category as dish_category,
      p.name as provider_name,
      ds.name as source_name,
      ds.source_class,
      ds.max_age_minutes
    FROM channel_prices cp
    JOIN menu_items mi ON mi.id = cp.menu_item_id
    JOIN dishes d ON d.id = mi.dish_id
    JOIN data_sources ds ON ds.id = cp.source_id
    LEFT JOIN providers p ON p.id = cp.provider_id
    WHERE cp.id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    restaurantId: String(row.restaurant_id),
    locationId: String(row.location_id),
    menuItemId: String(row.menu_item_id),
    dishId: String(row.dish_id),
    dishName: String(row.dish_name),
    dishCategory: String(row.dish_category),
    channelType: row.channel_type as ChannelType,
    providerId: row.provider_id ? String(row.provider_id) : null,
    providerName: row.provider_name ? String(row.provider_name) : null,
    currency: 'INR',
    basePricePaise: Number(row.base_price_paise),
    discountPaise: Number(row.discount_paise),
    taxPaise: row.tax_paise === null ? null : Number(row.tax_paise),
    packagingFeePaise: row.packaging_fee_paise === null ? null : Number(row.packaging_fee_paise),
    deliveryFeePaise: row.delivery_fee_paise === null ? null : Number(row.delivery_fee_paise),
    platformFeePaise: row.platform_fee_paise === null ? null : Number(row.platform_fee_paise),
    serviceFeePaise: row.service_fee_paise === null ? null : Number(row.service_fee_paise),
    otherMandatoryFeePaise: row.other_mandatory_fee_paise === null ? null : Number(row.other_mandatory_fee_paise),
    minimumOrderShortfallPaise: row.minimum_order_shortfall_paise === null ? null : Number(row.minimum_order_shortfall_paise),
    finalTotalPaise: row.final_total_paise === null ? null : Number(row.final_total_paise),
    quantity: Number(row.quantity),
    portionDescriptor: String(row.portion_descriptor),
    availabilityStatus: row.availability_status as 'AVAILABLE' | 'OUT_OF_STOCK' | 'PAUSED',
    eligibilityContext: row.eligibility_context as EligibilityContext,
    basketMinPaise: Number(row.basket_min_paise),
    sourceId: String(row.source_id),
    sourceName: String(row.source_name),
    sourceClass: row.source_class as SourceClass,
    evidenceId: row.evidence_id ? String(row.evidence_id) : null,
    verificationStatus: row.verification_status as VerificationStatus,
    observedAt: String(row.observed_at),
    validFrom: String(row.valid_from),
    validUntil: String(row.valid_until),
    lastCheckedAt: String(row.last_checked_at),
    termsProfileId: row.terms_profile_id ? String(row.terms_profile_id) : null,
    authorisationId: row.authorisation_id ? String(row.authorisation_id) : null,
    status: row.status as 'ACTIVE' | 'SUPPRESSED' | 'ARCHIVED',
    isSample: Number(row.is_sample) === 1,
    maxAgeMinutes: Number(row.max_age_minutes),
  };
}

export interface EvaluateOptions {
  now?: Date;
  quantityMultiplier?: number;
  requestedEligibility?: EligibilityContext;
  sortBy?: 'lowest_verified_total' | 'highest_verified_saving';
  channelFilter?: ChannelType | 'ALL';
  localityFilter?: string;
  search?: string;
}

export function evaluateComparisonById(
  db: Database.Database,
  comparisonId: string,
  options: EvaluateOptions = {},
): EvaluatedComparison | null {
  const now = getEffectiveNow(db, options.now);
  const qty = options.quantityMultiplier && options.quantityMultiplier > 0 ? Math.floor(options.quantityMultiplier) : 1;
  const requestedEligibility = options.requestedEligibility ?? EligibilityContext.STANDARD_GUEST;

  const compRow = db.prepare(`
    SELECT
      pc.id,
      pc.direct_channel_price_id,
      pc.comparator_channel_price_id,
      pc.dish_match_id,
      pc.manual_suppressed,
      pc.suppression_reason,
      dm.match_confidence,
      dm.normalisation_note,
      r.name as restaurant_name,
      r.is_sponsored,
      rl.locality,
      rl.delivery_zone,
      rl.direct_order_url,
      rl.direct_order_channel_label
    FROM price_comparisons pc
    JOIN channel_prices cp_d ON cp_d.id = pc.direct_channel_price_id
    JOIN restaurants r ON r.id = cp_d.restaurant_id
    JOIN restaurant_locations rl ON rl.id = cp_d.location_id
    LEFT JOIN dish_matches dm ON dm.id = pc.dish_match_id
    WHERE pc.id = ?
  `).get(comparisonId) as Record<string, unknown> | undefined;

  if (!compRow) return null;

  const direct = loadChannelPriceRow(db, String(compRow.direct_channel_price_id));
  if (!direct) return null;

  const comparator = compRow.comparator_channel_price_id
    ? loadChannelPriceRow(db, String(compRow.comparator_channel_price_id))
    : null;

  const matchConfidence = compRow.match_confidence ? (compRow.match_confidence as MatchConfidence) : null;
  const manualSuppressed = Number(compRow.manual_suppressed) === 1;
  const manualReason = compRow.suppression_reason ? String(compRow.suppression_reason) : null;

  const disputeRow = db.prepare(`
    SELECT COUNT(*) as count FROM price_disputes
    WHERE status IN (?, ?) AND (comparison_id = ? OR channel_price_id = ? OR channel_price_id = ?)
  `).get(
    DisputeStatus.OPEN,
    DisputeStatus.UNDER_REVIEW,
    comparisonId,
    direct.id,
    comparator?.id ?? '',
  ) as { count: number };
  const activeDisputeCount = disputeRow.count;

  // Evaluate direct total
  const directCost = calculateTotalCostPaise(
    {
      basePricePaise: direct.basePricePaise,
      discountPaise: direct.discountPaise,
      taxPaise: direct.taxPaise,
      packagingFeePaise: direct.packagingFeePaise,
      deliveryFeePaise: direct.deliveryFeePaise,
      platformFeePaise: direct.platformFeePaise,
      serviceFeePaise: direct.serviceFeePaise,
      otherMandatoryFeePaise: direct.otherMandatoryFeePaise,
      minimumOrderShortfallPaise: direct.minimumOrderShortfallPaise,
    },
    qty,
  );

  // Check active restaurant authorisation (V-01)
  const directAuth = evaluateDirectAuthorisation(
    db,
    direct.restaurantId,
    direct.locationId,
    direct.channelType,
    'VERIFIED_COMPARISON',
    now,
  );
  const directDisplayAuth = evaluateDirectAuthorisation(
    db,
    direct.restaurantId,
    direct.locationId,
    direct.channelType,
    'DISPLAY',
    now,
  );

  const directFresh = checkFreshness({
    validFrom: direct.validFrom,
    validUntil: direct.validUntil,
    observedAt: direct.observedAt,
    maxAgeMinutes: direct.maxAgeMinutes,
    now,
  });

  // Evaluate comparator if present
  let comparatorCost: TotalCostResult | null = null;
  let providerPerm: PermissionCheckResult | null = null;
  let comparatorFresh: { fresh: boolean; reason: string | null } | null = null;

  if (comparator) {
    comparatorCost = calculateTotalCostPaise(
      {
        basePricePaise: comparator.basePricePaise,
        discountPaise: comparator.discountPaise,
        taxPaise: comparator.taxPaise,
        packagingFeePaise: comparator.packagingFeePaise,
        deliveryFeePaise: comparator.deliveryFeePaise,
        platformFeePaise: comparator.platformFeePaise,
        serviceFeePaise: comparator.serviceFeePaise,
        otherMandatoryFeePaise: comparator.otherMandatoryFeePaise,
        minimumOrderShortfallPaise: comparator.minimumOrderShortfallPaise,
      },
      qty,
    );

    providerPerm = evaluateProviderPermission(db, comparator.providerId, now, 'COMPARE');
    comparatorFresh = checkFreshness({
      validFrom: comparator.validFrom,
      validUntil: comparator.validUntil,
      observedAt: comparator.observedAt,
      maxAgeMinutes: comparator.maxAgeMinutes,
      now,
    });
  }

  let outcome: ComparisonOutcome = ComparisonOutcome.INSUFFICIENT_EVIDENCE;
  let comparabilityResult = 'UNAVAILABLE';
  let suppressionReason: string | null = null;
  let savingPaise: number | null = null;
  let savingPercentBasisPoints: number | null = null;

  const assumptions: string[] = [
    `Channel basis: ${direct.channelType}${comparator ? ` vs ${comparator.channelType}` : ''}`,
    `Quantity: ${qty} × ${direct.portionDescriptor}`,
    `Customer eligibility: ${requestedEligibility}`,
  ];
  if (direct.isSample || comparator?.isSample) {
    assumptions.push('SAMPLE dataset active (G1–G3 prototype/pilot mode; not live third-party pricing).');
  }
  if (compRow.normalisation_note) {
    assumptions.push(String(compRow.normalisation_note));
  }

  // Gate Evaluation Order (Strict V-01..V-16)
  if (!directDisplayAuth.authorized || !directAuth.authorized) {
    outcome = ComparisonOutcome.PERMISSION_BLOCKED;
    comparabilityResult = 'AUTHORISATION_REVOKED_OR_MISSING';
    suppressionReason = directDisplayAuth.reason ?? directAuth.reason ?? 'Restaurant authorisation inactive.';
  } else if (manualSuppressed) {
    outcome = ComparisonOutcome.INSUFFICIENT_EVIDENCE;
    comparabilityResult = 'ADMIN_SUPPRESSED';
    suppressionReason = manualReason ?? 'Suppressed by legal/admin governance.';
  } else if (activeDisputeCount > 0 || direct.verificationStatus === VerificationStatus.DISPUTED || comparator?.verificationStatus === VerificationStatus.DISPUTED) {
    outcome = ComparisonOutcome.INSUFFICIENT_EVIDENCE;
    comparabilityResult = 'DISPUTED_PENDING_REVIEW';
    suppressionReason = 'Disputed price or evidence is excluded from savings claims pending review.';
  } else if (!comparator) {
    outcome = ComparisonOutcome.INSUFFICIENT_EVIDENCE;
    comparabilityResult = 'NO_VERIFIED_COMPARATOR';
    suppressionReason = 'No verified alternate-channel evidence available for this outlet and channel.';
  } else if (providerPerm && !providerPerm.allowed) {
    outcome = ComparisonOutcome.PERMISSION_BLOCKED;
    comparabilityResult = 'PROVIDER_PERMISSION_DENIED';
    suppressionReason = providerPerm.reason ?? 'Third-party provider permission is denied by default.';
  } else if (
    direct.verificationStatus === VerificationStatus.PERMISSION_BLOCKED ||
    comparator.verificationStatus === VerificationStatus.PERMISSION_BLOCKED
  ) {
    outcome = ComparisonOutcome.PERMISSION_BLOCKED;
    comparabilityResult = 'PERMISSION_BLOCKED';
    suppressionReason = 'Record is marked PERMISSION_BLOCKED.';
  } else if (
    direct.verificationStatus === VerificationStatus.EXPIRED ||
    comparator.verificationStatus === VerificationStatus.EXPIRED ||
    !directFresh.fresh ||
    (comparatorFresh && !comparatorFresh.fresh)
  ) {
    outcome = ComparisonOutcome.STALE_OR_EXPIRED;
    comparabilityResult = 'STALE_OR_EXPIRED';
    suppressionReason = !directFresh.fresh
      ? directFresh.reason
      : comparatorFresh?.reason ?? 'Evidence expired.';
  } else if (
    direct.verificationStatus !== VerificationStatus.VERIFIED ||
    comparator.verificationStatus !== VerificationStatus.VERIFIED
  ) {
    outcome = ComparisonOutcome.INSUFFICIENT_EVIDENCE;
    comparabilityResult = 'UNVERIFIED_RECORD';
    suppressionReason = `Both channels must be VERIFIED (direct=${direct.verificationStatus}, comparator=${comparator.verificationStatus}).`;
  } else if (!directCost.calculable || !comparatorCost?.calculable) {
    outcome = ComparisonOutcome.UNKNOWN_CHARGES;
    comparabilityResult = 'UNKNOWN_MANDATORY_CHARGES';
    const unknownList = [
      ...directCost.unknownFields.map((f) => `direct:${f}`),
      ...(comparatorCost?.unknownFields ?? []).map((f) => `comparator:${f}`),
    ];
    suppressionReason = `Unknown mandatory charge(s) block savings calculation: ${unknownList.join(', ')}.`;
  } else {
    const compCheck = checkComparability({
      directLocationId: direct.locationId,
      comparatorLocationId: comparator.locationId,
      directChannel: direct.channelType,
      comparatorChannel: comparator.channelType,
      directQuantity: direct.quantity,
      comparatorQuantity: comparator.quantity,
      directPortion: direct.portionDescriptor,
      comparatorPortion: comparator.portionDescriptor,
      matchConfidence: matchConfidence ?? MatchConfidence.NOT_COMPARABLE,
      directEligibility: direct.eligibilityContext,
      comparatorEligibility: comparator.eligibilityContext,
      requestedEligibility,
    });

    if (!compCheck.comparable) {
      outcome = ComparisonOutcome.NOT_COMPARABLE;
      comparabilityResult = compCheck.code;
      suppressionReason = compCheck.reason;
    } else if (directCost.finalTotalPaise !== null && comparatorCost.finalTotalPaise !== null) {
      const calc = calculateSavings(directCost.finalTotalPaise, comparatorCost.finalTotalPaise);
      savingPaise = calc.savingPaise;
      savingPercentBasisPoints = calc.savingPercentBasisPoints;
      comparabilityResult = 'COMPARABLE';
      if (calc.savingPaise > 0) {
        outcome = ComparisonOutcome.VERIFIED_SAVING;
      } else {
        outcome = ComparisonOutcome.VERIFIED_NO_SAVING;
      }
    }
  }

  // FR-121: UI may omit competitor brand name when allowed_display is false,
  // while retaining internal comparatorSourceInternalId for auditability!
  const comparatorDisplayLabel = comparator
    ? providerPerm?.allowedDisplay && comparator.providerName
      ? `Compared with ${comparator.providerName}`
      : 'Verified alternate-channel price'
    : null;

  const showComparatorTotal =
    outcome === ComparisonOutcome.VERIFIED_SAVING || outcome === ComparisonOutcome.VERIFIED_NO_SAVING;

  const disclosure: DisclosureSnapshot = {
    comparisonBasis:
      comparator && showComparatorTotal
        ? `${direct.channelType} vs ${comparator.channelType} full payable checkout total`
        : `${direct.channelType} restaurant-provided direct price (comparison unavailable)`,
    directChannel: direct.channelType,
    comparatorChannel: comparator ? comparator.channelType : null,
    outletName: String(compRow.restaurant_name),
    locality: String(compRow.locality),
    deliveryZone: String(compRow.delivery_zone),
    quantity: qty,
    portionDescriptor: direct.portionDescriptor,
    directSourceLabel: 'Restaurant-provided price',
    comparatorDisplayLabel,
    comparatorSourceInternalId: comparator?.providerId ?? null,
    directLastCheckedAt: direct.lastCheckedAt,
    comparatorLastCheckedAt: comparator?.lastCheckedAt ?? null,
    directVerificationStatus: direct.verificationStatus,
    comparatorVerificationStatus: comparator?.verificationStatus ?? null,
    matchConfidence,
    eligibilityContext: requestedEligibility,
    assumptionsAndExclusions: assumptions,
    evidenceValidUntil: comparator ? comparator.validUntil : direct.validUntil,
    externalOrderingDisclosure: EXTERNAL_ORDERING_DISCLOSURE,
    isSample: direct.isSample || Boolean(comparator?.isSample),
    isSponsored: Number(compRow.is_sponsored) === 1,
  };

  return {
    id: comparisonId,
    dishId: direct.dishId,
    dishName: direct.dishName,
    dishCategory: direct.dishCategory,
    restaurantId: direct.restaurantId,
    restaurantName: String(compRow.restaurant_name),
    locationId: direct.locationId,
    locality: String(compRow.locality),
    deliveryZone: String(compRow.delivery_zone),
    directOrderUrl: String(compRow.direct_order_url),
    directOrderChannelLabel: String(compRow.direct_order_channel_label),
    isSponsored: Number(compRow.is_sponsored) === 1,
    isSample: direct.isSample || Boolean(comparator?.isSample),
    directPrice: {
      ...direct,
      finalTotalPaise: directDisplayAuth.authorized ? directCost.finalTotalPaise : null,
    },
    comparatorPrice:
      comparator && providerPerm?.allowed
        ? {
            ...comparator,
            // Do not leak competitor brand name to client UI if allowed_display is false;
            // internal providerId stays auditable in disclosureSnapshot & Admin API.
            providerName: providerPerm.allowedDisplay ? comparator.providerName : null,
            finalTotalPaise: comparatorCost?.finalTotalPaise ?? null,
          }
        : null,
    outcome,
    comparabilityResult,
    directTotalPaise: directDisplayAuth.authorized ? directCost.finalTotalPaise : null,
    comparatorTotalPaise: showComparatorTotal ? (comparatorCost?.finalTotalPaise ?? null) : null,
    savingPaise: outcome === ComparisonOutcome.VERIFIED_SAVING ? savingPaise : null,
    savingPercentBasisPoints: outcome === ComparisonOutcome.VERIFIED_SAVING ? savingPercentBasisPoints : null,
    suppressionReason,
    activeDisputeCount,
    disclosure,
    calculatedAt: now.toISOString(),
  };
}

export function evaluateAllComparisons(db: Database.Database, options: EvaluateOptions = {}): EvaluatedComparison[] {
  const rows = db.prepare(`SELECT id FROM price_comparisons`).all() as Array<{ id: string }>;
  let items = rows
    .map((r) => evaluateComparisonById(db, r.id, options))
    .filter((item): item is EvaluatedComparison => item !== null);

  if (options.channelFilter && options.channelFilter !== 'ALL') {
    items = items.filter((item) => item.directPrice.channelType === options.channelFilter);
  }
  if (options.localityFilter && options.localityFilter !== 'ALL') {
    items = items.filter((item) => item.locality.toLowerCase().includes(options.localityFilter!.toLowerCase()));
  }
  if (options.search && options.search.trim().length > 0) {
    const q = options.search.trim().toLowerCase();
    items = items.filter(
      (item) =>
        item.dishName.toLowerCase().includes(q) ||
        item.restaurantName.toLowerCase().includes(q) ||
        item.locality.toLowerCase().includes(q) ||
        item.dishCategory.toLowerCase().includes(q),
    );
  }

  // V-15 / AC-12: Sponsorship MUST NEVER influence lowest verified total ranking or savings math!
  if (options.sortBy === 'highest_verified_saving') {
    items.sort((a, b) => (b.savingPaise ?? -1) - (a.savingPaise ?? -1));
  } else {
    // Default: lowest verified direct total ascending (null/suppressed totals last), strictly ignoring isSponsored
    items.sort((a, b) => {
      const aVal = a.directTotalPaise ?? Number.MAX_SAFE_INTEGER;
      const bVal = b.directTotalPaise ?? Number.MAX_SAFE_INTEGER;
      if (aVal !== bVal) return aVal - bVal;
      return a.dishName.localeCompare(b.dishName);
    });
  }

  return items;
}

export function syncAllComparisonsToDb(db: Database.Database, now?: Date): void {
  const evaluated = evaluateAllComparisons(db, { now });
  const stmt = db.prepare(`
    UPDATE price_comparisons
    SET comparison_status = ?,
        comparability_result = ?,
        direct_total_paise = ?,
        comparator_total_paise = ?,
        saving_paise = ?,
        saving_percent_basis_points = ?,
        calculated_at = ?,
        evidence_valid_until = ?,
        disclosure_snapshot = ?,
        published_status = ?,
        suppression_reason = COALESCE(CASE WHEN manual_suppressed = 1 THEN suppression_reason ELSE NULL END, ?)
    WHERE id = ?
  `);

  const tx = db.transaction(() => {
    for (const item of evaluated) {
      const pubStatus =
        item.outcome === ComparisonOutcome.VERIFIED_SAVING || item.outcome === ComparisonOutcome.VERIFIED_NO_SAVING
          ? 'PUBLISHED'
          : 'SUPPRESSED';
      stmt.run(
        item.outcome,
        item.comparabilityResult,
        item.directTotalPaise,
        item.comparatorTotalPaise,
        item.savingPaise,
        item.savingPercentBasisPoints,
        item.calculatedAt,
        item.disclosure.evidenceValidUntil,
        JSON.stringify(item.disclosure),
        pubStatus,
        item.suppressionReason,
        item.id,
      );
    }
  });
  tx();
}
