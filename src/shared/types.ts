export enum UserRole {
  CUSTOMER = 'CUSTOMER',
  RESTAURANT_OWNER = 'RESTAURANT_OWNER',
  EVIDENCE_REVIEWER = 'EVIDENCE_REVIEWER',
  LEGAL_ADMIN = 'LEGAL_ADMIN',
}

export enum ChannelType {
  DINE_IN = 'DINE_IN',
  PICKUP = 'PICKUP',
  DIRECT_DELIVERY = 'DIRECT_DELIVERY',
  THIRD_PARTY_DELIVERY = 'THIRD_PARTY_DELIVERY',
}

export enum VerificationStatus {
  DRAFT = 'DRAFT',
  PENDING_REVIEW = 'PENDING_REVIEW',
  VERIFIED = 'VERIFIED',
  DISPUTED = 'DISPUTED',
  REJECTED = 'REJECTED',
  EXPIRED = 'EXPIRED',
  WITHDRAWN = 'WITHDRAWN',
  PERMISSION_BLOCKED = 'PERMISSION_BLOCKED',
}

export enum ComparisonOutcome {
  VERIFIED_SAVING = 'VERIFIED_SAVING',
  VERIFIED_NO_SAVING = 'VERIFIED_NO_SAVING',
  NOT_COMPARABLE = 'NOT_COMPARABLE',
  INSUFFICIENT_EVIDENCE = 'INSUFFICIENT_EVIDENCE',
  UNKNOWN_CHARGES = 'UNKNOWN_CHARGES',
  STALE_OR_EXPIRED = 'STALE_OR_EXPIRED',
  PERMISSION_BLOCKED = 'PERMISSION_BLOCKED',
}

export enum SourceClass {
  RESTAURANT_AUTHORISED_DIRECT = 'RESTAURANT_AUTHORISED_DIRECT',
  AUTHORISED_THIRD_PARTY = 'AUTHORISED_THIRD_PARTY',
  INDEPENDENTLY_VERIFIED_EVIDENCE = 'INDEPENDENTLY_VERIFIED_EVIDENCE',
}

export enum EvidenceSourceType {
  RESTAURANT_ATTESTATION = 'RESTAURANT_ATTESTATION',
  AUTHORISED_API = 'AUTHORISED_API',
  LICENSED_DATA = 'LICENSED_DATA',
  PERMITTED_RECEIPT = 'PERMITTED_RECEIPT',
  MANUAL_ADMIN_VERIFICATION = 'MANUAL_ADMIN_VERIFICATION',
}

export enum ProviderRegistryStatus {
  NOT_REVIEWED = 'NOT_REVIEWED',
  APPROVED = 'APPROVED',
  RESTRICTED = 'RESTRICTED',
  EXPIRED = 'EXPIRED',
  REVOKED = 'REVOKED',
}

export enum MatchConfidence {
  EXACT = 'EXACT',
  HIGH_CONFIDENCE = 'HIGH_CONFIDENCE',
  APPROXIMATE = 'APPROXIMATE',
  NOT_COMPARABLE = 'NOT_COMPARABLE',
}

export enum AuthorisationStatus {
  ACTIVE = 'ACTIVE',
  WITHDRAWN = 'WITHDRAWN',
  EXPIRED = 'EXPIRED',
  PENDING = 'PENDING',
}

export enum DisputeStatus {
  OPEN = 'OPEN',
  UNDER_REVIEW = 'UNDER_REVIEW',
  RESOLVED_UPHELD = 'RESOLVED_UPHELD',
  RESOLVED_REJECTED = 'RESOLVED_REJECTED',
}

export enum EligibilityContext {
  STANDARD_GUEST = 'STANDARD_GUEST',
  MEMBER = 'MEMBER',
  FIRST_ORDER_PROMO = 'FIRST_ORDER_PROMO',
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  ownedRestaurantId: string | null;
  personaLabel: string;
}

export interface FeeBreakdownPaise {
  basePricePaise: number;
  discountPaise: number;
  taxPaise: number | null;
  packagingFeePaise: number | null;
  deliveryFeePaise: number | null;
  platformFeePaise: number | null;
  serviceFeePaise: number | null;
  otherMandatoryFeePaise: number | null;
  minimumOrderShortfallPaise: number | null;
}

export interface TotalCostResult {
  calculable: boolean;
  finalTotalPaise: number | null;
  subtotalAfterDiscountPaise: number;
  unknownFields: string[];
  validationErrors: string[];
}

export interface RestaurantLocation {
  id: string;
  restaurantId: string;
  restaurantName: string;
  locality: string;
  city: string;
  deliveryZone: string;
  directOrderUrl: string;
  directOrderChannelLabel: string;
  isSponsored: boolean;
}

export interface RestaurantAuthorisation {
  id: string;
  restaurantId: string;
  restaurantName?: string;
  locationId: string;
  locality?: string;
  grantorName: string;
  grantorRole: string;
  grantorContactReference: string;
  authorisationScope: string;
  permittedChannels: ChannelType[];
  permittedContent: string[];
  permittedActions: string[];
  effectiveFrom: string;
  effectiveTo: string;
  evidenceDocumentRef: string;
  status: AuthorisationStatus;
  grantedAt: string;
  withdrawnAt: string | null;
  withdrawalReason: string | null;
  createdBy: string;
  updatedAt: string;
}

export interface ChannelPriceRecord {
  id: string;
  restaurantId: string;
  locationId: string;
  menuItemId: string;
  dishId: string;
  dishName: string;
  dishCategory: string;
  channelType: ChannelType;
  providerId: string | null;
  providerName: string | null;
  currency: 'INR';
  basePricePaise: number;
  discountPaise: number;
  taxPaise: number | null;
  packagingFeePaise: number | null;
  deliveryFeePaise: number | null;
  platformFeePaise: number | null;
  serviceFeePaise: number | null;
  otherMandatoryFeePaise: number | null;
  minimumOrderShortfallPaise: number | null;
  finalTotalPaise: number | null;
  quantity: number;
  portionDescriptor: string;
  availabilityStatus: 'AVAILABLE' | 'OUT_OF_STOCK' | 'PAUSED';
  eligibilityContext: EligibilityContext;
  basketMinPaise: number;
  sourceId: string;
  sourceName: string;
  sourceClass: SourceClass;
  evidenceId: string | null;
  verificationStatus: VerificationStatus;
  observedAt: string;
  validFrom: string;
  validUntil: string;
  lastCheckedAt: string;
  termsProfileId: string | null;
  authorisationId: string | null;
  status: 'ACTIVE' | 'SUPPRESSED' | 'ARCHIVED';
  isSample: boolean;
}

export interface DisclosureSnapshot {
  comparisonBasis: string;
  directChannel: ChannelType;
  comparatorChannel: ChannelType | null;
  outletName: string;
  locality: string;
  deliveryZone: string;
  quantity: number;
  portionDescriptor: string;
  directSourceLabel: string;
  comparatorDisplayLabel: string | null;
  comparatorSourceInternalId: string | null;
  directLastCheckedAt: string;
  comparatorLastCheckedAt: string | null;
  directVerificationStatus: VerificationStatus;
  comparatorVerificationStatus: VerificationStatus | null;
  matchConfidence: MatchConfidence | null;
  eligibilityContext: EligibilityContext;
  assumptionsAndExclusions: string[];
  evidenceValidUntil: string | null;
  externalOrderingDisclosure: string;
  isSample: boolean;
  isSponsored: boolean;
}

export interface EvaluatedComparison {
  id: string;
  dishId: string;
  dishName: string;
  dishCategory: string;
  restaurantId: string;
  restaurantName: string;
  locationId: string;
  locality: string;
  deliveryZone: string;
  directOrderUrl: string;
  directOrderChannelLabel: string;
  isSponsored: boolean;
  isSample: boolean;
  directPrice: ChannelPriceRecord;
  comparatorPrice: ChannelPriceRecord | null;
  outcome: ComparisonOutcome;
  comparabilityResult: string;
  directTotalPaise: number | null;
  comparatorTotalPaise: number | null;
  savingPaise: number | null;
  savingPercentBasisPoints: number | null;
  suppressionReason: string | null;
  activeDisputeCount: number;
  disclosure: DisclosureSnapshot;
  calculatedAt: string;
}

export interface ProviderTermsProfile {
  id: string;
  providerId: string;
  providerName: string;
  registryStatus: ProviderRegistryStatus;
  adapterKey: string;
  adapterEnabled: boolean;
  agreementReference: string;
  allowedCollectionMethods: string[];
  allowedStorage: boolean;
  allowedDisplay: boolean;
  allowedComparison: boolean;
  allowedAggregation: boolean;
  allowedCaching: boolean;
  attributionRequired: boolean;
  retentionLimitDays: number;
  geographicScope: string;
  effectiveFrom: string;
  effectiveTo: string;
  legalReviewStatus: 'NOT_REVIEWED' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'REVOKED';
  approvedBy: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'REVOKED';
}

export interface PriceEvidenceRecord {
  id: string;
  sourceId: string;
  sourceType: EvidenceSourceType;
  providerId: string | null;
  providerName: string | null;
  evidenceRef: string;
  rawEvidencePurged: boolean;
  capturedAt: string;
  observedLocationId: string;
  restaurantName: string;
  locality: string;
  observedChannel: ChannelType;
  menuItemId: string;
  dishName: string;
  quantity: number;
  portionDescriptor: string;
  subtotalPaise: number;
  feeBreakdown: FeeBreakdownPaise;
  totalPaise: number | null;
  currency: 'INR';
  consentRecordId: string | null;
  consentGrantedAt: string | null;
  reviewerId: string | null;
  verificationMethod: string | null;
  verificationStatus: VerificationStatus;
  verifiedAt: string | null;
  expiresAt: string;
  redactionStatus: 'USER_CONFIRMED' | 'REVIEWER_VERIFIED' | 'PENDING';
  permittedUseStatus: 'ALLOWED' | 'DENIED' | 'PENDING_CHECK';
  rejectionReason: string | null;
  conflictDetected: boolean;
  submittedByName: string;
  isSample: boolean;
}

export interface PriceDisputeRecord {
  id: string;
  comparisonId: string | null;
  channelPriceId: string | null;
  restaurantName: string;
  dishName: string;
  submittedBy: string;
  submittedByName: string;
  disputeType: 'INACCURATE_PRICE' | 'WRONG_CHANNEL' | 'PORTION_MISMATCH' | 'CONFLICTING_EVIDENCE' | 'PERMISSION_CONCERN';
  reason: string;
  evidenceRef: string | null;
  status: DisputeStatus;
  assignedReviewer: string | null;
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AuditLogRecord {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  previousSnapshot: string | null;
  newSnapshot: string | null;
  disclosureSnapshot: string | null;
  createdAt: string;
}

export interface FoodMemoryItem {
  id: string;
  userId: string;
  comparisonId: string;
  dishName: string;
  restaurantName: string;
  locality: string;
  channelType: ChannelType;
  savedDirectTotalPaise: number | null;
  note: string;
  createdAt: string;
}

export interface AdapterDescriptor {
  key: string;
  name: string;
  sourceType: EvidenceSourceType;
  allowedActions: string[];
  retentionDays: number;
  refreshMethod: string;
  evidenceQuality: 'HIGH_ATTESTED' | 'HIGH_API' | 'LICENSED' | 'REVIEWED_RECEIPT';
  failClosed: boolean;
  enabled: boolean;
}

export function formatPaiseToInr(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) {
    return 'Unknown';
  }
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const remPaise = abs % 100;
  const formattedRupees = rupees.toLocaleString('en-IN');
  return remPaise === 0
    ? `${sign}₹${formattedRupees}`
    : `${sign}₹${formattedRupees}.${remPaise.toString().padStart(2, '0')}`;
}

export function formatBasisPointsToPercent(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) {
    return '—';
  }
  const pct = bps / 100;
  return `${pct.toFixed(1)}%`;
}

export function formatChannelLabel(channel: ChannelType): string {
  switch (channel) {
    case ChannelType.DINE_IN:
      return 'Dine-in';
    case ChannelType.PICKUP:
      return 'Pickup';
    case ChannelType.DIRECT_DELIVERY:
      return 'Direct delivery';
    case ChannelType.THIRD_PARTY_DELIVERY:
      return 'Third-party delivery';
  }
}

export function formatEligibilityLabel(ctx: EligibilityContext): string {
  switch (ctx) {
    case EligibilityContext.STANDARD_GUEST:
      return 'Standard guest';
    case EligibilityContext.MEMBER:
      return 'Member eligible';
    case EligibilityContext.FIRST_ORDER_PROMO:
      return 'First-order promo';
  }
}
