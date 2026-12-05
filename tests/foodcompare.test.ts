import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import http from 'http';
import { createDatabase, seedSampleIndoreData } from '../server/db.ts';
import { createApiApp } from '../server/app.ts';
import { sanitizeExternalUrl } from '../server/auth.ts';
import {
  calculateSavings,
  calculateTotalCostPaise,
  checkComparability,
  checkFreshness,
  evaluateAllComparisons,
  evaluateComparisonById,
  evaluateProviderPermission,
  validateSafeCopy,
} from '../server/domain/engine.ts';
import {
  ChannelType,
  ComparisonOutcome,
  EligibilityContext,
  MatchConfidence,
  VerificationStatus,
} from '../src/shared/types.ts';

async function httpJson(
  server: http.Server,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Server not bound');
  const url = `http://127.0.0.1:${addr.port}${path}`;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
}

describe('FoodCompare v1.0 + v1.1 Domain Engine & Acceptance Criteria (AC-01 to AC-16)', () => {
  let db: Database.Database;
  let server: http.Server;
  const fixedNowIso = '2026-12-05T10:00:00.000Z';
  const fixedNow = new Date(fixedNowIso);

  beforeEach(async () => {
    db = createDatabase(':memory:');
    seedSampleIndoreData(db, fixedNowIso);
    const app = createApiApp(db);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('AC-05 / V-04: calculates exact INR integer paise totals, scales quantity without fee double-counting, and rejects floats/negatives', () => {
    const valid = calculateTotalCostPaise(
      {
        basePricePaise: 13000,
        discountPaise: 1000,
        taxPaise: 600,
        packagingFeePaise: 1000,
        deliveryFeePaise: 2000,
        platformFeePaise: 500,
        serviceFeePaise: 0,
        otherMandatoryFeePaise: 0,
        minimumOrderShortfallPaise: 0,
      },
      2,
    );
    expect(valid.calculable).toBe(true);
    // (13000-1000)*2 + 600*2 + 1000*2 + 2000 + 500 = 24000 + 1200 + 2000 + 2500 = 29700
    expect(valid.finalTotalPaise).toBe(29700);

    const savings = calculateSavings(16500, 21800);
    expect(savings.savingPaise).toBe(5300);
    expect(savings.savingPercentBasisPoints).toBe(2431);

    const floatReject = calculateTotalCostPaise({
      basePricePaise: 130.5,
      discountPaise: 0,
      taxPaise: 0,
      packagingFeePaise: 0,
      deliveryFeePaise: 0,
      platformFeePaise: 0,
      serviceFeePaise: 0,
      otherMandatoryFeePaise: 0,
      minimumOrderShortfallPaise: 0,
    });
    expect(floatReject.calculable).toBe(false);
    expect(floatReject.validationErrors.length).toBeGreaterThan(0);

    const negReject = calculateTotalCostPaise({
      basePricePaise: 10000,
      discountPaise: -500,
      taxPaise: 0,
      packagingFeePaise: 0,
      deliveryFeePaise: 0,
      platformFeePaise: 0,
      serviceFeePaise: 0,
      otherMandatoryFeePaise: 0,
      minimumOrderShortfallPaise: 0,
    });
    expect(negReject.calculable).toBe(false);
  });

  it('AC-06 / V-05: one unknown mandatory fee (null) blocks definitive total and suppresses savings', () => {
    const res = calculateTotalCostPaise({
      basePricePaise: 17500,
      discountPaise: 0,
      taxPaise: 875,
      packagingFeePaise: 1500,
      deliveryFeePaise: 2500,
      platformFeePaise: null,
      serviceFeePaise: 0,
      otherMandatoryFeePaise: 0,
      minimumOrderShortfallPaise: 0,
    });
    expect(res.calculable).toBe(false);
    expect(res.finalTotalPaise).toBeNull();
    expect(res.unknownFields).toContain('platform_fee_paise');

    const evaluated = evaluateComparisonById(db, 'cmp-chole-del', { now: fixedNow });
    expect(evaluated?.outcome).toBe(ComparisonOutcome.UNKNOWN_CHARGES);
    expect(evaluated?.savingPaise).toBeNull();
  });

  it('AC-04 / V-02: provider permission defaults to DENY for unapproved, missing, or disabled adapters', () => {
    const missing = evaluateProviderPermission(db, 'prov-does-not-exist', fixedNow, 'COMPARE');
    expect(missing.allowed).toBe(false);

    const unapproved = evaluateProviderPermission(db, 'prov-unapproved-c', fixedNow, 'COMPARE');
    expect(unapproved.allowed).toBe(false);

    const evaluated = evaluateComparisonById(db, 'cmp-coffee-del', { now: fixedNow });
    expect(evaluated?.outcome).toBe(ComparisonOutcome.PERMISSION_BLOCKED);
    expect(evaluated?.savingPaise).toBeNull();
  });

  it('AC-11 / FR-121: omits competitor brand name in UI when allowed_display is false while keeping internal source identity auditable', () => {
    const evaluated = evaluateComparisonById(db, 'cmp-bafla-del', { now: fixedNow });
    expect(evaluated?.outcome).toBe(ComparisonOutcome.VERIFIED_SAVING);
    expect(evaluated?.comparatorPrice?.providerName).toBeNull();
    expect(evaluated?.disclosure.comparatorDisplayLabel).toBe('Verified alternate-channel price');
    expect(evaluated?.disclosure.comparatorSourceInternalId).toBe('prov-partner-b');
  });

  it('AC-08 & AC-09 / V-07..V-11: rejects mismatched channel, portion, quantity, approximate match, and ineligible coupon context', () => {
    const channelMismatch = checkComparability({
      directLocationId: 'loc-1',
      comparatorLocationId: 'loc-1',
      directChannel: ChannelType.DINE_IN,
      comparatorChannel: ChannelType.THIRD_PARTY_DELIVERY,
      directQuantity: 1,
      comparatorQuantity: 1,
      directPortion: '1 Plate',
      comparatorPortion: '1 Plate',
      matchConfidence: MatchConfidence.EXACT,
      directEligibility: EligibilityContext.STANDARD_GUEST,
      comparatorEligibility: EligibilityContext.STANDARD_GUEST,
      requestedEligibility: EligibilityContext.STANDARD_GUEST,
    });
    expect(channelMismatch.comparable).toBe(false);
    expect(channelMismatch.code).toBe('CHANNEL_MISMATCH');

    const ineligibleCoupon = checkComparability({
      directLocationId: 'loc-1',
      comparatorLocationId: 'loc-1',
      directChannel: ChannelType.DIRECT_DELIVERY,
      comparatorChannel: ChannelType.THIRD_PARTY_DELIVERY,
      directQuantity: 1,
      comparatorQuantity: 1,
      directPortion: '1 Plate',
      comparatorPortion: '1 Plate',
      matchConfidence: MatchConfidence.EXACT,
      directEligibility: EligibilityContext.STANDARD_GUEST,
      comparatorEligibility: EligibilityContext.FIRST_ORDER_PROMO,
      requestedEligibility: EligibilityContext.STANDARD_GUEST,
    });
    expect(ineligibleCoupon.comparable).toBe(false);
    expect(ineligibleCoupon.code).toBe('ELIGIBILITY_MISMATCH');

    const approxSeeded = evaluateComparisonById(db, 'cmp-sev-del', { now: fixedNow });
    expect(approxSeeded?.outcome).toBe(ComparisonOutcome.NOT_COMPARABLE);
    expect(approxSeeded?.savingPaise).toBeNull();
  });

  it('AC-07 / V-06: controllable clock invalidates stale/expired records immediately', () => {
    const freshResult = checkFreshness({
      validFrom: '2026-12-05T00:00:00.000Z',
      validUntil: '2026-12-06T00:00:00.000Z',
      observedAt: '2026-12-05T08:00:00.000Z',
      maxAgeMinutes: 720,
      now: fixedNow,
    });
    expect(freshResult.fresh).toBe(true);

    const futureClock = new Date('2026-12-06T12:00:00.000Z');
    const expiredComp = evaluateComparisonById(db, 'cmp-poha-del', { now: futureClock });
    expect(expiredComp?.outcome).toBe(ComparisonOutcome.STALE_OR_EXPIRED);
    expect(expiredComp?.savingPaise).toBeNull();
  });

  it('AC-12 / V-15: sponsored placement cannot alter organic lowest-verified-total ranking or savings math', () => {
    const all = evaluateAllComparisons(db, { now: fixedNow, sortBy: 'lowest_verified_total' });
    const totals = all.map((c) => c.directTotalPaise ?? Number.MAX_SAFE_INTEGER);
    for (let i = 1; i < totals.length; i++) {
      expect(totals[i]).toBeGreaterThanOrEqual(totals[i - 1]);
    }
    const sponsoredIndex = all.findIndex((c) => c.isSponsored);
    expect(sponsoredIndex).toBeGreaterThan(0);
  });

  it('AC-02, AC-03, AC-15, V-18: RBAC enforcement, channel independence, and immediate suppression on authorisation withdrawal', async () => {
    const restA = await httpJson(server, 'POST', '/api/auth/switch-role', { userId: 'usr-rest-sarafa' });
    const tokenA = String(restA.data.token);

    const customer = await httpJson(server, 'POST', '/api/auth/switch-role', { userId: 'usr-customer-1' });
    const tokenCustomer = String(customer.data.token);

    // RBAC negative: Customer cannot access Admin Governance or Reviewer Queue
    const custAdmin = await httpJson(server, 'GET', '/api/admin/governance', undefined, tokenCustomer);
    expect(custAdmin.status).toBe(403);

    const custReviewer = await httpJson(server, 'GET', '/api/reviewer/queue', undefined, tokenCustomer);
    expect(custReviewer.status).toBe(403);

    // RBAC negative: Restaurant Owner A cannot edit Restaurant Owner B prices
    const crossTenant = await httpJson(
      server,
      'POST',
      '/api/restaurant/channel-prices',
      {
        restaurantId: 'rest-chappan',
        locationId: 'loc-chappan-np',
        menuItemId: 'mi-chappan-paneer',
        channelType: ChannelType.PICKUP,
        basePricePaise: 25000,
        discountPaise: 0,
        taxPaise: 1250,
        packagingFeePaise: 1000,
        deliveryFeePaise: 0,
      },
      tokenA,
    );
    expect(crossTenant.status).toBe(403);

    // AC-03: Update PICKUP price for Sarafa Poha -> DIRECT_DELIVERY price remains untouched!
    const beforeDelivery = evaluateComparisonById(db, 'cmp-poha-del', { now: fixedNow })?.directTotalPaise;
    const pickupUpdate = await httpJson(
      server,
      'POST',
      '/api/restaurant/channel-prices',
      {
        restaurantId: 'rest-sarafa',
        locationId: 'loc-sarafa-vn',
        menuItemId: 'mi-sarafa-poha',
        channelType: ChannelType.PICKUP,
        basePricePaise: 11000,
        discountPaise: 0,
        taxPaise: 550,
        packagingFeePaise: 500,
        deliveryFeePaise: 0,
      },
      tokenA,
    );
    expect(pickupUpdate.status).toBe(200);
    expect(pickupUpdate.data.finalTotalPaise).toBe(12050);
    const afterDelivery = evaluateComparisonById(db, 'cmp-poha-del', { now: fixedNow })?.directTotalPaise;
    expect(afterDelivery).toBe(beforeDelivery);

    // AC-15 / AC-02: Withdraw authorisation -> suppresses claim AND blocks new direct price publishing
    const withdraw = await httpJson(
      server,
      'POST',
      '/api/restaurant/authorisations/auth-sarafa-vn/withdraw',
      { reason: 'Testing revocation suppression' },
      tokenA,
    );
    expect(withdraw.status).toBe(200);

    const suppressedComp = evaluateComparisonById(db, 'cmp-poha-del', { now: fixedNow });
    expect(suppressedComp?.outcome).toBe(ComparisonOutcome.PERMISSION_BLOCKED);
    expect(suppressedComp?.savingPaise).toBeNull();

    const blockedPublish = await httpJson(
      server,
      'POST',
      '/api/restaurant/channel-prices',
      {
        restaurantId: 'rest-sarafa',
        locationId: 'loc-sarafa-vn',
        menuItemId: 'mi-sarafa-poha',
        channelType: ChannelType.DIRECT_DELIVERY,
        basePricePaise: 13000,
        discountPaise: 0,
        taxPaise: 650,
        packagingFeePaise: 1000,
        deliveryFeePaise: 1850,
      },
      tokenA,
    );
    expect(blockedPublish.status).toBe(403);
  });

  it('AC-10, AC-14, V-12: user evidence starts PENDING_REVIEW (never auto-verified) and audit logs reconstruct snapshots', async () => {
    const customer = await httpJson(server, 'POST', '/api/auth/switch-role', { userId: 'usr-customer-1' });
    const tokenCustomer = String(customer.data.token);
    const reviewer = await httpJson(server, 'POST', '/api/auth/switch-role', { userId: 'usr-reviewer-1' });
    const tokenReviewer = String(reviewer.data.token);
    const admin = await httpJson(server, 'POST', '/api/auth/switch-role', { userId: 'usr-admin-1' });
    const tokenAdmin = String(admin.data.token);

    // Reject without explicit consent + redaction
    const noConsent = await httpJson(
      server,
      'POST',
      '/api/evidence/submit',
      {
        providerId: 'prov-receipt-d',
        observedLocationId: 'loc-sarafa-vn',
        observedChannel: ChannelType.THIRD_PARTY_DELIVERY,
        menuItemId: 'mi-sarafa-poha',
        basePricePaise: 16000,
        taxPaise: 800,
        packagingFeePaise: 1500,
        deliveryFeePaise: 3000,
        platformFeePaise: 1000,
        evidenceRef: 'SAMPLE-REC-001',
        consentGranted: false,
        piiRedacted: false,
      },
      tokenCustomer,
    );
    expect(noConsent.status).toBe(400);

    // Valid submission enters PENDING_REVIEW
    const submitted = await httpJson(
      server,
      'POST',
      '/api/evidence/submit',
      {
        providerId: 'prov-receipt-d',
        observedLocationId: 'loc-sarafa-vn',
        observedChannel: ChannelType.THIRD_PARTY_DELIVERY,
        menuItemId: 'mi-sarafa-poha',
        basePricePaise: 16000,
        taxPaise: 800,
        packagingFeePaise: 1500,
        deliveryFeePaise: 3000,
        platformFeePaise: 1000,
        evidenceRef: 'SAMPLE-REC-002',
        consentGranted: true,
        piiRedacted: true,
      },
      tokenCustomer,
    );
    expect(submitted.status).toBe(201);
    expect(submitted.data.verificationStatus).toBe(VerificationStatus.PENDING_REVIEW);

    // Reviewer rejects the submitted evidence
    const reject = await httpJson(
      server,
      'POST',
      `/api/reviewer/evidence/${submitted.data.id}/decision`,
      { decision: 'REJECT', reason: 'Unclear timestamp on sample receipt' },
      tokenReviewer,
    );
    expect(reject.status).toBe(200);
    expect(reject.data.status).toBe(VerificationStatus.REJECTED);

    // Admin suppresses a claim and verifies audit disclosure snapshot exists for historical reconstruction
    const suppress = await httpJson(
      server,
      'POST',
      '/api/admin/comparisons/cmp-poha-del/suppress',
      { suppressed: true, reason: 'Audit reconstruction check' },
      tokenAdmin,
    );
    expect(suppress.status).toBe(200);

    const gov = await httpJson(server, 'GET', '/api/admin/governance', undefined, tokenAdmin);
    expect(gov.status).toBe(200);
    const logs = gov.data.auditLogs as Array<{ action: string; disclosureSnapshot: string | null }>;
    const suppressLog = logs.find((l) => l.action === 'SUPPRESS_CLAIM');
    expect(suppressLog).toBeDefined();
    expect(suppressLog?.disclosureSnapshot).toContain('Restaurant-provided price');
  });

  it('V-14 & Security: blocks prohibited blanket claims and unsafe redirect URL schemes', () => {
    expect(validateSafeCopy('Always cheaper than delivery apps').valid).toBe(false);
    expect(validateSafeCopy('Lowest in Indore guaranteed').valid).toBe(false);
    expect(validateSafeCopy('Compared with verified alternate-channel price').valid).toBe(true);

    expect(sanitizeExternalUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeExternalUrl('data:text/html,evil')).toBe('');
    expect(sanitizeExternalUrl('https://wa.me/919826000101')).toBe('https://wa.me/919826000101');
    expect(sanitizeExternalUrl('tel:+917314001202')).toBe('tel:+917314001202');
  });
});
