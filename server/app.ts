import crypto from 'crypto';
import express from 'express';
import type Database from 'better-sqlite3';
import {
  AuthorisationStatus,
  ChannelType,
  DisputeStatus,
  EligibilityContext,
  EvidenceSourceType,
  FeeBreakdownPaise,
  MatchConfidence,
  ProviderRegistryStatus,
  SessionUser,
  UserRole,
  VerificationStatus,
} from '../src/shared/types.ts';
import {
  AuthenticatedRequest,
  attachOptionalUser,
  canEditRestaurant,
  getUserById,
  issueSessionToken,
  requireRole,
  sanitizeExternalUrl,
} from './auth.ts';
import {
  calculateTotalCostPaise,
  evaluateAllComparisons,
  evaluateComparisonById,
  evaluateDirectAuthorisation,
  evaluateProviderPermission,
  getAdapterDescriptors,
  getEffectiveNow,
  runFreshnessSweep,
  syncAllComparisonsToDb,
  validateSafeCopy,
  writeAuditLog,
} from './domain/engine.ts';

function parseOptionalNonNegInt(val: unknown): number | null | 'INVALID' {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) return 'INVALID';
  return val;
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function createApiRouter(db: Database.Database): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  router.use(attachOptionalUser(db));

  // Ensure seeded comparisons have fresh disclosure snapshots on first load
  syncAllComparisonsToDb(db);

  // ==========================================================================
  // AUTH & PERSONA SESSION ROUTES
  // ==========================================================================
  router.get('/auth/personas', (_req, res) => {
    const rows = db.prepare(`
      SELECT id, name, email, role, owned_restaurant_id, persona_label
      FROM users ORDER BY CASE role
        WHEN 'CUSTOMER' THEN 1
        WHEN 'RESTAURANT_OWNER' THEN 2
        WHEN 'EVIDENCE_REVIEWER' THEN 3
        WHEN 'LEGAL_ADMIN' THEN 4
        ELSE 5 END, name ASC
    `).all() as Array<{
      id: string;
      name: string;
      email: string;
      role: UserRole;
      owned_restaurant_id: string | null;
      persona_label: string;
    }>;

    res.json({
      personas: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        role: r.role,
        ownedRestaurantId: r.owned_restaurant_id,
        personaLabel: r.persona_label,
      })),
    });
  });

  router.post('/auth/switch-role', (req, res) => {
    const { userId } = req.body as { userId?: string };
    if (!userId || typeof userId !== 'string') {
      res.status(400).json({ error: 'userId is required.' });
      return;
    }
    const user = getUserById(db, userId);
    if (!user) {
      res.status(404).json({ error: 'Persona not found.' });
      return;
    }
    const token = issueSessionToken(user);
    res.json({ user, token });
  });

  router.get('/auth/me', (req: AuthenticatedRequest, res) => {
    if (!req.sessionUser) {
      res.status(401).json({ error: 'No active session.' });
      return;
    }
    res.json({ user: req.sessionUser });
  });

  // ==========================================================================
  // FLOW B — CUSTOMER DISCOVERY & VERIFIED COMPARISON
  // ==========================================================================
  router.get('/comparisons', (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const locality = typeof req.query.locality === 'string' ? req.query.locality : 'ALL';
    const channelRaw = typeof req.query.channel === 'string' ? req.query.channel : 'ALL';
    const channelFilter = Object.values(ChannelType).includes(channelRaw as ChannelType)
      ? (channelRaw as ChannelType)
      : 'ALL';
    const qtyRaw = typeof req.query.qty === 'string' ? Number.parseInt(req.query.qty, 10) : 1;
    const quantityMultiplier = Number.isInteger(qtyRaw) && qtyRaw >= 1 && qtyRaw <= 10 ? qtyRaw : 1;
    const eligRaw = typeof req.query.eligibility === 'string' ? req.query.eligibility : EligibilityContext.STANDARD_GUEST;
    const requestedEligibility = Object.values(EligibilityContext).includes(eligRaw as EligibilityContext)
      ? (eligRaw as EligibilityContext)
      : EligibilityContext.STANDARD_GUEST;
    const sortBy = req.query.sortBy === 'highest_verified_saving' ? 'highest_verified_saving' : 'lowest_verified_total';

    const now = getEffectiveNow(db);
    const comparisons = evaluateAllComparisons(db, {
      now,
      quantityMultiplier,
      requestedEligibility,
      sortBy,
      channelFilter,
      localityFilter: locality,
      search,
    }).map((item) => ({
      ...item,
      directOrderUrl: sanitizeExternalUrl(item.directOrderUrl),
    }));

    const localities = (
      db.prepare(`SELECT DISTINCT locality FROM restaurant_locations WHERE is_active = 1 ORDER BY locality ASC`).all() as Array<{ locality: string }>
    ).map((r) => r.locality);

    res.json({
      comparisons,
      localities,
      effectiveClock: now.toISOString(),
      sampleNotice: 'SAMPLE DATA MODE (G1–G3): All Indore prices and provider observations are clearly marked SAMPLE records. No live third-party scraping or estimated competitor prices are used.',
    });
  });

  router.get('/comparisons/:id', (req, res) => {
    const qtyRaw = typeof req.query.qty === 'string' ? Number.parseInt(req.query.qty, 10) : 1;
    const quantityMultiplier = Number.isInteger(qtyRaw) && qtyRaw >= 1 && qtyRaw <= 10 ? qtyRaw : 1;
    const eligRaw = typeof req.query.eligibility === 'string' ? req.query.eligibility : EligibilityContext.STANDARD_GUEST;
    const requestedEligibility = Object.values(EligibilityContext).includes(eligRaw as EligibilityContext)
      ? (eligRaw as EligibilityContext)
      : EligibilityContext.STANDARD_GUEST;

    const evaluated = evaluateComparisonById(db, req.params.id, {
      quantityMultiplier,
      requestedEligibility,
    });
    if (!evaluated) {
      res.status(404).json({ error: 'Comparison not found.' });
      return;
    }
    res.json({
      comparison: {
        ...evaluated,
        directOrderUrl: sanitizeExternalUrl(evaluated.directOrderUrl),
      },
    });
  });

  router.get('/catalog/options', (_req, res) => {
    const locations = db.prepare(`
      SELECT rl.id, rl.restaurant_id, r.name as restaurant_name, rl.locality, rl.delivery_zone
      FROM restaurant_locations rl
      JOIN restaurants r ON r.id = rl.restaurant_id
      ORDER BY r.name, rl.locality
    `).all();
    const menuItems = db.prepare(`
      SELECT mi.id, mi.restaurant_id, mi.location_id, d.name as dish_name, mi.portion_descriptor
      FROM menu_items mi
      JOIN dishes d ON d.id = mi.dish_id
      ORDER BY d.name
    `).all();
    const providers = db.prepare(`
      SELECT id, name, registry_status, adapter_enabled FROM providers ORDER BY name
    `).all();
    res.json({ locations, menuItems, providers });
  });

  // ==========================================================================
  // P3 — FOOD MEMORY (Bookmarks only; click is NOT a purchase — FR-127)
  // ==========================================================================
  router.get('/food-memory', requireRole(UserRole.CUSTOMER, UserRole.RESTAURANT_OWNER, UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const rows = db.prepare(`
      SELECT
        fm.id, fm.user_id, fm.comparison_id, fm.note, fm.created_at,
        d.name as dish_name, r.name as restaurant_name, rl.locality,
        cp.channel_type, pc.direct_total_paise
      FROM food_memory fm
      JOIN price_comparisons pc ON pc.id = fm.comparison_id
      JOIN channel_prices cp ON cp.id = pc.direct_channel_price_id
      JOIN menu_items mi ON mi.id = cp.menu_item_id
      JOIN dishes d ON d.id = mi.dish_id
      JOIN restaurants r ON r.id = cp.restaurant_id
      JOIN restaurant_locations rl ON rl.id = cp.location_id
      WHERE fm.user_id = ?
      ORDER BY fm.created_at DESC
    `).all(user.id) as Array<Record<string, unknown>>;

    res.json({
      items: rows.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        comparisonId: String(r.comparison_id),
        dishName: String(r.dish_name),
        restaurantName: String(r.restaurant_name),
        locality: String(r.locality),
        channelType: r.channel_type as ChannelType,
        savedDirectTotalPaise: r.direct_total_paise === null ? null : Number(r.direct_total_paise),
        note: String(r.note),
        createdAt: String(r.created_at),
      })),
    });
  });

  router.post('/food-memory', requireRole(UserRole.CUSTOMER, UserRole.RESTAURANT_OWNER, UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { comparisonId, note } = req.body as { comparisonId?: string; note?: string };
    if (!comparisonId || typeof comparisonId !== 'string') {
      res.status(400).json({ error: 'comparisonId is required.' });
      return;
    }
    const exists = db.prepare(`SELECT id FROM price_comparisons WHERE id = ?`).get(comparisonId);
    if (!exists) {
      res.status(404).json({ error: 'Comparison not found.' });
      return;
    }
    const existingBookmark = db.prepare(`SELECT id FROM food_memory WHERE user_id = ? AND comparison_id = ?`).get(user.id, comparisonId) as { id: string } | undefined;
    if (existingBookmark) {
      res.json({ id: existingBookmark.id, alreadySaved: true });
      return;
    }
    const id = `fm-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(`INSERT INTO food_memory(id, user_id, comparison_id, note, created_at) VALUES (?, ?, ?, ?, ?)`).run(
      id,
      user.id,
      comparisonId,
      typeof note === 'string' ? note.slice(0, 240) : '',
      new Date().toISOString(),
    );
    res.status(201).json({ id, alreadySaved: false });
  });

  router.delete('/food-memory/:id', requireRole(UserRole.CUSTOMER, UserRole.RESTAURANT_OWNER, UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const result = db.prepare(`DELETE FROM food_memory WHERE id = ? AND user_id = ?`).run(req.params.id, user.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Food Memory entry not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ==========================================================================
  // FLOW A — RESTAURANT ONBOARDING, AUTHORISATION & DIRECT PRICING (V-01, V-18)
  // ==========================================================================
  router.get('/restaurant/workspace', requireRole(UserRole.RESTAURANT_OWNER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const requestedRestId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId : user.ownedRestaurantId;

    const restaurants = user.role === UserRole.LEGAL_ADMIN
      ? (db.prepare(`SELECT id, name, cuisine, is_sponsored FROM restaurants ORDER BY name`).all() as Array<Record<string, unknown>>)
      : (db.prepare(`SELECT id, name, cuisine, is_sponsored FROM restaurants WHERE id = ?`).all(user.ownedRestaurantId) as Array<Record<string, unknown>>);

    const activeRestId =
      user.role === UserRole.LEGAL_ADMIN
        ? requestedRestId || (restaurants[0]?.id ? String(restaurants[0].id) : '')
        : user.ownedRestaurantId || '';

    if (activeRestId && !canEditRestaurant(user, activeRestId)) {
      res.status(403).json({ error: 'You may only view and edit your own restaurant outlets.' });
      return;
    }

    const locations = db.prepare(`
      SELECT rl.*, r.name as restaurant_name, r.is_sponsored
      FROM restaurant_locations rl
      JOIN restaurants r ON r.id = rl.restaurant_id
      WHERE rl.restaurant_id = ?
      ORDER BY rl.locality
    `).all(activeRestId);

    const menuItems = db.prepare(`
      SELECT mi.*, d.name as dish_name, d.category as dish_category, rl.locality
      FROM menu_items mi
      JOIN dishes d ON d.id = mi.dish_id
      JOIN restaurant_locations rl ON rl.id = mi.location_id
      WHERE mi.restaurant_id = ?
      ORDER BY d.name
    `).all(activeRestId);

    const authorisations = (db.prepare(`
      SELECT a.*, r.name as restaurant_name, rl.locality
      FROM restaurant_price_authorisations a
      JOIN restaurants r ON r.id = a.restaurant_id
      JOIN restaurant_locations rl ON rl.id = a.location_id
      WHERE a.restaurant_id = ?
      ORDER BY a.granted_at DESC
    `).all(activeRestId) as Array<Record<string, unknown>>).map((a) => ({
      id: String(a.id),
      restaurantId: String(a.restaurant_id),
      restaurantName: String(a.restaurant_name),
      locationId: String(a.location_id),
      locality: String(a.locality),
      grantorName: String(a.grantor_name),
      grantorRole: String(a.grantor_role),
      grantorContactReference: String(a.grantor_contact_reference),
      authorisationScope: String(a.authorisation_scope),
      permittedChannels: JSON.parse(String(a.permitted_channels || '[]')),
      permittedContent: JSON.parse(String(a.permitted_content || '[]')),
      permittedActions: JSON.parse(String(a.permitted_actions || '[]')),
      effectiveFrom: String(a.effective_from),
      effectiveTo: String(a.effective_to),
      evidenceDocumentRef: String(a.evidence_document_ref),
      status: a.status as AuthorisationStatus,
      grantedAt: String(a.granted_at),
      withdrawnAt: a.withdrawn_at ? String(a.withdrawn_at) : null,
      withdrawalReason: a.withdrawal_reason ? String(a.withdrawal_reason) : null,
      createdBy: String(a.created_by),
      updatedAt: String(a.updated_at),
    }));

    const channelPrices = db.prepare(`
      SELECT cp.*, d.name as dish_name, rl.locality, p.name as provider_name
      FROM channel_prices cp
      JOIN menu_items mi ON mi.id = cp.menu_item_id
      JOIN dishes d ON d.id = mi.dish_id
      JOIN restaurant_locations rl ON rl.id = cp.location_id
      LEFT JOIN providers p ON p.id = cp.provider_id
      WHERE cp.restaurant_id = ?
      ORDER BY d.name, cp.channel_type
    `).all(activeRestId);

    const disputes = db.prepare(`
      SELECT pd.*, u.name as submitted_by_name, d.name as dish_name, r.name as restaurant_name
      FROM price_disputes pd
      JOIN users u ON u.id = pd.submitted_by
      LEFT JOIN channel_prices cp ON cp.id = pd.channel_price_id
      LEFT JOIN menu_items mi ON mi.id = cp.menu_item_id
      LEFT JOIN dishes d ON d.id = mi.dish_id
      LEFT JOIN restaurants r ON r.id = cp.restaurant_id
      WHERE cp.restaurant_id = ?
      ORDER BY pd.created_at DESC
    `).all(activeRestId);

    res.json({
      restaurants,
      activeRestaurantId: activeRestId,
      locations,
      menuItems,
      authorisations,
      channelPrices,
      disputes,
    });
  });

  router.post('/restaurant/authorisations', requireRole(UserRole.RESTAURANT_OWNER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const body = req.body as {
      restaurantId?: string;
      locationId?: string;
      grantorName?: string;
      grantorRole?: string;
      grantorContactReference?: string;
      authorisationScope?: string;
      permittedChannels?: ChannelType[];
      permittedContent?: string[];
      permittedActions?: string[];
      effectiveDays?: number;
      evidenceDocumentRef?: string;
    };

    if (!body.restaurantId || !body.locationId || !body.grantorName || !body.grantorRole || !body.evidenceDocumentRef) {
      res.status(400).json({ error: 'restaurantId, locationId, grantorName, grantorRole, and evidenceDocumentRef are required.' });
      return;
    }
    if (!canEditRestaurant(user, body.restaurantId)) {
      res.status(403).json({ error: 'Forbidden: restaurant users can only manage authorisations for their own restaurant.' });
      return;
    }

    const loc = db.prepare(`SELECT id FROM restaurant_locations WHERE id = ? AND restaurant_id = ?`).get(body.locationId, body.restaurantId);
    if (!loc) {
      res.status(404).json({ error: 'Outlet location not found for this restaurant.' });
      return;
    }

    const channels = Array.isArray(body.permittedChannels) && body.permittedChannels.length > 0
      ? body.permittedChannels.filter((c) => Object.values(ChannelType).includes(c))
      : [ChannelType.DIRECT_DELIVERY];
    const content = Array.isArray(body.permittedContent) && body.permittedContent.length > 0
      ? body.permittedContent
      : ['MENU_ITEMS', 'PRICES', 'EXTERNAL_ORDER_LINKS'];
    const actions = Array.isArray(body.permittedActions) && body.permittedActions.length > 0
      ? body.permittedActions
      : ['DISPLAY', 'STORE', 'VERIFIED_COMPARISON', 'EXTERNAL_REDIRECT'];

    const now = getEffectiveNow(db);
    const days = typeof body.effectiveDays === 'number' && body.effectiveDays >= 1 && body.effectiveDays <= 365 ? body.effectiveDays : 90;
    const effectiveFrom = now.toISOString();
    const effectiveTo = new Date(now.getTime() + days * 24 * 3600 * 1000).toISOString();
    const id = `auth-${crypto.randomUUID().slice(0, 8)}`;

    db.prepare(`
      INSERT INTO restaurant_price_authorisations(
        id, restaurant_id, location_id, grantor_name, grantor_role, grantor_contact_reference,
        authorisation_scope, permitted_channels, permitted_content, permitted_actions,
        effective_from, effective_to, evidence_document_ref, status,
        granted_at, withdrawn_at, withdrawal_reason, created_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
    `).run(
      id,
      body.restaurantId,
      body.locationId,
      body.grantorName.trim(),
      body.grantorRole.trim(),
      (body.grantorContactReference || user.email).trim(),
      (body.authorisationScope || 'Direct menu pricing, display & verified comparison').trim(),
      JSON.stringify(channels),
      JSON.stringify(content),
      JSON.stringify(actions),
      effectiveFrom,
      effectiveTo,
      body.evidenceDocumentRef.trim(),
      AuthorisationStatus.ACTIVE,
      effectiveFrom,
      user.id,
      effectiveFrom,
    );

    // Re-activate direct prices at this outlet if previously withdrawn
    db.prepare(`
      UPDATE channel_prices
      SET authorisation_id = ?, verification_status = ?, status = 'ACTIVE'
      WHERE restaurant_id = ? AND location_id = ? AND provider_id IS NULL AND verification_status = ?
    `).run(id, VerificationStatus.VERIFIED, body.restaurantId, body.locationId, VerificationStatus.WITHDRAWN);

    writeAuditLog(db, {
      actor: user,
      action: 'GRANT_AUTHORISATION',
      entityType: 'RestaurantPriceAuthorisation',
      entityId: id,
      summary: `Granted publishing authorisation for outlet ${body.locationId} (${channels.join(', ')}).`,
      previousSnapshot: null,
      newSnapshot: JSON.stringify({ id, channels, content, actions, effectiveTo }),
      disclosureSnapshot: null,
    });

    syncAllComparisonsToDb(db, now);
    res.status(201).json({ id, status: AuthorisationStatus.ACTIVE });
  });

  router.post('/restaurant/authorisations/:id/withdraw', requireRole(UserRole.RESTAURANT_OWNER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { reason } = req.body as { reason?: string };
    const authRow = db.prepare(`SELECT * FROM restaurant_price_authorisations WHERE id = ?`).get(req.params.id) as {
      id: string;
      restaurant_id: string;
      location_id: string;
      status: AuthorisationStatus;
    } | undefined;

    if (!authRow) {
      res.status(404).json({ error: 'Authorisation record not found.' });
      return;
    }
    if (!canEditRestaurant(user, authRow.restaurant_id)) {
      res.status(403).json({ error: 'Forbidden: cannot withdraw another restaurant authorisation.' });
      return;
    }

    const now = getEffectiveNow(db);
    const withdrawalReason = (reason && reason.trim()) || 'Withdrawn by authorised restaurant representative.';

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE restaurant_price_authorisations
        SET status = ?, withdrawn_at = ?, withdrawal_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(AuthorisationStatus.WITHDRAWN, now.toISOString(), withdrawalReason, now.toISOString(), authRow.id);

      // AC-15 / V-01: immediately suppress affected direct prices and dependent claims
      db.prepare(`
        UPDATE channel_prices
        SET verification_status = ?, status = 'SUPPRESSED'
        WHERE authorisation_id = ? OR (restaurant_id = ? AND location_id = ? AND provider_id IS NULL)
      `).run(VerificationStatus.WITHDRAWN, authRow.id, authRow.restaurant_id, authRow.location_id);

      writeAuditLog(db, {
        actor: user,
        action: 'WITHDRAW_AUTHORISATION',
        entityType: 'RestaurantPriceAuthorisation',
        entityId: authRow.id,
        summary: `Withdrew authorisation ${authRow.id}; suppressed affected direct prices and claims. Reason: ${withdrawalReason}`,
        previousSnapshot: JSON.stringify({ status: authRow.status }),
        newSnapshot: JSON.stringify({ status: AuthorisationStatus.WITHDRAWN, withdrawalReason }),
        disclosureSnapshot: null,
      });
    });

    tx();
    syncAllComparisonsToDb(db, now);
    res.json({ withdrawn: true, id: authRow.id });
  });

  router.post('/restaurant/channel-prices', requireRole(UserRole.RESTAURANT_OWNER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const body = req.body as {
      id?: string;
      restaurantId?: string;
      locationId?: string;
      menuItemId?: string;
      channelType?: ChannelType;
      basePricePaise?: number;
      discountPaise?: number;
      taxPaise?: number | null;
      packagingFeePaise?: number | null;
      deliveryFeePaise?: number | null;
      platformFeePaise?: number | null;
      serviceFeePaise?: number | null;
      otherMandatoryFeePaise?: number | null;
      minimumOrderShortfallPaise?: number | null;
      quantity?: number;
      portionDescriptor?: string;
      availabilityStatus?: 'AVAILABLE' | 'OUT_OF_STOCK' | 'PAUSED';
      eligibilityContext?: EligibilityContext;
      validDays?: number;
      note?: string;
    };

    if (!body.restaurantId || !body.locationId || !body.menuItemId || !body.channelType) {
      res.status(400).json({ error: 'restaurantId, locationId, menuItemId, and channelType are required.' });
      return;
    }
    if (!Object.values(ChannelType).includes(body.channelType)) {
      res.status(400).json({ error: 'Invalid channelType.' });
      return;
    }
    if (!canEditRestaurant(user, body.restaurantId)) {
      res.status(403).json({ error: 'Forbidden: restaurant roles can only edit their own prices (V-18).' });
      return;
    }
    if (body.note) {
      const safe = validateSafeCopy(body.note);
      if (!safe.valid) {
        res.status(400).json({ error: `Prohibited blanket claim wording detected (${safe.matchedPattern}).` });
        return;
      }
    }

    const now = getEffectiveNow(db);
    // V-01 / AC-02: Direct price cannot publish without active scoped authorisation
    const authCheck = evaluateDirectAuthorisation(db, body.restaurantId, body.locationId, body.channelType, 'DISPLAY', now);
    if (!authCheck.authorized || !authCheck.authorisationId) {
      res.status(403).json({
        error: `Cannot publish direct price without active scoped authorisation: ${authCheck.reason}`,
      });
      return;
    }

    // Strict integer paise validation (V-04, V-05)
    const base = parseOptionalNonNegInt(body.basePricePaise);
    const discount = parseOptionalNonNegInt(body.discountPaise ?? 0);
    const tax = parseOptionalNonNegInt(body.taxPaise);
    const packaging = parseOptionalNonNegInt(body.packagingFeePaise);
    const delivery = parseOptionalNonNegInt(body.deliveryFeePaise);
    const platform = parseOptionalNonNegInt(body.platformFeePaise ?? 0);
    const service = parseOptionalNonNegInt(body.serviceFeePaise ?? 0);
    const other = parseOptionalNonNegInt(body.otherMandatoryFeePaise ?? 0);
    const shortfall = parseOptionalNonNegInt(body.minimumOrderShortfallPaise ?? 0);

    if (
      base === null || base === 'INVALID' ||
      discount === null || discount === 'INVALID' ||
      tax === 'INVALID' || packaging === 'INVALID' || delivery === 'INVALID' ||
      platform === 'INVALID' || service === 'INVALID' || other === 'INVALID' || shortfall === 'INVALID'
    ) {
      res.status(400).json({ error: 'All monetary values must be non-negative integers in INR paise (or null for unknown mandatory fees).' });
      return;
    }

    const fees: FeeBreakdownPaise = {
      basePricePaise: base,
      discountPaise: discount,
      taxPaise: tax,
      packagingFeePaise: packaging,
      deliveryFeePaise: delivery,
      platformFeePaise: platform,
      serviceFeePaise: service,
      otherMandatoryFeePaise: other,
      minimumOrderShortfallPaise: shortfall,
    };

    const totalCalc = calculateTotalCostPaise(fees, 1);
    if (totalCalc.validationErrors.length > 0) {
      res.status(400).json({ error: totalCalc.validationErrors.join(' ') });
      return;
    }

    const menuItem = db.prepare(`
      SELECT id, portion_descriptor FROM menu_items WHERE id = ? AND restaurant_id = ? AND location_id = ?
    `).get(body.menuItemId, body.restaurantId, body.locationId) as { id: string; portion_descriptor: string } | undefined;

    if (!menuItem) {
      res.status(404).json({ error: 'Menu item not found at this outlet.' });
      return;
    }

    const validDays = typeof body.validDays === 'number' && body.validDays >= 1 && body.validDays <= 90 ? body.validDays : 14;
    const nowIso = now.toISOString();
    const validUntil = new Date(now.getTime() + validDays * 24 * 3600 * 1000).toISOString();
    const eligibility = body.eligibilityContext && Object.values(EligibilityContext).includes(body.eligibilityContext)
      ? body.eligibilityContext
      : EligibilityContext.STANDARD_GUEST;
    const availability = body.availabilityStatus ?? 'AVAILABLE';
    const portion = body.portionDescriptor?.trim() || menuItem.portion_descriptor;
    const quantity = typeof body.quantity === 'number' && Number.isInteger(body.quantity) && body.quantity > 0 ? body.quantity : 1;

    // FR-114 / AC-03: Strict channel independence — match ONLY (location_id, menu_item_id, channel_type) where provider_id IS NULL
    const existing = db.prepare(`
      SELECT * FROM channel_prices
      WHERE location_id = ? AND menu_item_id = ? AND channel_type = ? AND provider_id IS NULL
    `).get(body.locationId, body.menuItemId, body.channelType) as Record<string, unknown> | undefined;

    let priceId: string;
    const tx = db.transaction(() => {
      if (existing) {
        priceId = String(existing.id);
        db.prepare(`
          UPDATE channel_prices
          SET base_price_paise = ?, discount_paise = ?, tax_paise = ?, packaging_fee_paise = ?,
              delivery_fee_paise = ?, platform_fee_paise = ?, service_fee_paise = ?,
              other_mandatory_fee_paise = ?, minimum_order_shortfall_paise = ?, final_total_paise = ?,
              quantity = ?, portion_descriptor = ?, availability_status = ?, eligibility_context = ?,
              verification_status = ?, observed_at = ?, valid_from = ?, valid_until = ?, last_checked_at = ?,
              authorisation_id = ?, status = 'ACTIVE'
          WHERE id = ?
        `).run(
          fees.basePricePaise, fees.discountPaise, fees.taxPaise, fees.packagingFeePaise,
          fees.deliveryFeePaise, fees.platformFeePaise, fees.serviceFeePaise,
          fees.otherMandatoryFeePaise, fees.minimumOrderShortfallPaise, totalCalc.finalTotalPaise,
          quantity, portion, availability, eligibility,
          VerificationStatus.VERIFIED, nowIso, nowIso, validUntil, nowIso,
          authCheck.authorisationId, priceId,
        );
      } else {
        priceId = `cp-${crypto.randomUUID().slice(0, 8)}`;
        db.prepare(`
          INSERT INTO channel_prices(
            id, restaurant_id, location_id, menu_item_id, channel_type, provider_id, currency,
            base_price_paise, discount_paise, tax_paise, packaging_fee_paise, delivery_fee_paise,
            platform_fee_paise, service_fee_paise, other_mandatory_fee_paise, minimum_order_shortfall_paise, final_total_paise,
            quantity, portion_descriptor, availability_status, eligibility_context, basket_min_paise,
            source_id, evidence_id, verification_status, observed_at, valid_from, valid_until, last_checked_at,
            terms_profile_id, authorisation_id, status, is_sample
          ) VALUES (?, ?, ?, ?, ?, NULL, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'src-direct-portal', NULL, ?, ?, ?, ?, ?, NULL, ?, 'ACTIVE', 1)
        `).run(
          priceId, body.restaurantId, body.locationId, body.menuItemId, body.channelType,
          fees.basePricePaise, fees.discountPaise, fees.taxPaise, fees.packagingFeePaise,
          fees.deliveryFeePaise, fees.platformFeePaise, fees.serviceFeePaise,
          fees.otherMandatoryFeePaise, fees.minimumOrderShortfallPaise, totalCalc.finalTotalPaise,
          quantity, portion, availability, eligibility,
          VerificationStatus.VERIFIED, nowIso, nowIso, validUntil, nowIso,
          authCheck.authorisationId,
        );

        // Create a PriceComparison entry for this new channel price so it appears in Customer Discovery
        const compId = `cmp-${crypto.randomUUID().slice(0, 8)}`;
        db.prepare(`
          INSERT INTO price_comparisons(
            id, direct_channel_price_id, comparator_channel_price_id, dish_match_id,
            comparison_status, comparability_result, direct_total_paise, comparator_total_paise,
            saving_paise, saving_percent_basis_points, comparison_location, eligibility_context,
            basket_context, calculated_at, evidence_valid_until, disclosure_snapshot, published_status, manual_suppressed, suppression_reason
          ) VALUES (?, ?, NULL, NULL, 'INSUFFICIENT_EVIDENCE', 'NO_COMPARATOR', ?, NULL, NULL, NULL, ?, ?, 'qty=1', ?, ?, '{}', 'SUPPRESSED', 0, NULL)
        `).run(compId, priceId, totalCalc.finalTotalPaise, body.locationId, eligibility, nowIso, validUntil);
      }

      writeAuditLog(db, {
        actor: user,
        action: existing ? 'UPDATE_DIRECT_CHANNEL_PRICE' : 'CREATE_DIRECT_CHANNEL_PRICE',
        entityType: 'ChannelPrice',
        entityId: priceId,
        summary: `${existing ? 'Updated' : 'Published'} direct ${body.channelType} price (${totalCalc.finalTotalPaise ?? 'UNKNOWN'} paise) under authorisation ${authCheck.authorisationId}.`,
        previousSnapshot: existing ? JSON.stringify({ basePricePaise: existing.base_price_paise, finalTotalPaise: existing.final_total_paise }) : null,
        newSnapshot: JSON.stringify({ channelType: body.channelType, fees, finalTotalPaise: totalCalc.finalTotalPaise }),
        disclosureSnapshot: null,
      });
    });

    tx();
    syncAllComparisonsToDb(db, now);
    res.status(existing ? 200 : 201).json({
      id: priceId!,
      finalTotalPaise: totalCalc.finalTotalPaise,
      unknownFields: totalCalc.unknownFields,
    });
  });

  // ==========================================================================
  // DISPUTES (FR-125, V-16, AC-07)
  // ==========================================================================
  router.post('/disputes', requireRole(UserRole.RESTAURANT_OWNER, UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { comparisonId, channelPriceId, disputeType, reason, evidenceRef } = req.body as {
      comparisonId?: string;
      channelPriceId?: string;
      disputeType?: string;
      reason?: string;
      evidenceRef?: string;
    };

    if ((!comparisonId && !channelPriceId) || !reason || !reason.trim()) {
      res.status(400).json({ error: 'comparisonId or channelPriceId and a non-empty reason are required.' });
      return;
    }

    let targetPriceId = channelPriceId || null;
    if (!targetPriceId && comparisonId) {
      const comp = db.prepare(`SELECT comparator_channel_price_id, direct_channel_price_id FROM price_comparisons WHERE id = ?`).get(comparisonId) as {
        comparator_channel_price_id: string | null;
        direct_channel_price_id: string;
      } | undefined;
      if (!comp) {
        res.status(404).json({ error: 'Comparison not found.' });
        return;
      }
      targetPriceId = comp.comparator_channel_price_id || comp.direct_channel_price_id;
    }

    const priceRow = db.prepare(`SELECT id, restaurant_id, verification_status FROM channel_prices WHERE id = ?`).get(targetPriceId) as {
      id: string;
      restaurant_id: string;
      verification_status: VerificationStatus;
    } | undefined;

    if (!priceRow) {
      res.status(404).json({ error: 'Channel price not found.' });
      return;
    }

    if (user.role === UserRole.RESTAURANT_OWNER && !canEditRestaurant(user, priceRow.restaurant_id)) {
      res.status(403).json({ error: 'Forbidden: restaurant owners may only dispute prices belonging to their own outlets.' });
      return;
    }

    const id = `disp-${crypto.randomUUID().slice(0, 8)}`;
    const now = getEffectiveNow(db);
    const validType = disputeType || 'INACCURATE_PRICE';

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO price_disputes(id, comparison_id, channel_price_id, submitted_by, dispute_type, reason, evidence_ref, status, assigned_reviewer, resolution, created_at, resolved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'usr-reviewer-1', NULL, ?, NULL)
      `).run(id, comparisonId ?? null, priceRow.id, user.id, validType, reason.trim(), evidenceRef?.trim() || null, DisputeStatus.OPEN, now.toISOString());

      db.prepare(`UPDATE channel_prices SET verification_status = ? WHERE id = ?`).run(VerificationStatus.DISPUTED, priceRow.id);

      writeAuditLog(db, {
        actor: user,
        action: 'CREATE_DISPUTE',
        entityType: 'PriceDispute',
        entityId: id,
        summary: `Opened dispute (${validType}) on price ${priceRow.id}; excluded from savings claims pending review.`,
        previousSnapshot: JSON.stringify({ verificationStatus: priceRow.verification_status }),
        newSnapshot: JSON.stringify({ disputeId: id, status: DisputeStatus.OPEN, reason: reason.trim() }),
        disclosureSnapshot: null,
      });
    });

    tx();
    syncAllComparisonsToDb(db, now);
    res.status(201).json({ id, status: DisputeStatus.OPEN });
  });

  // ==========================================================================
  // FLOW C — USER EVIDENCE SUBMISSION & REVIEWER VERIFICATION QUEUE
  // ==========================================================================
  router.post('/evidence/submit', requireRole(UserRole.CUSTOMER, UserRole.RESTAURANT_OWNER, UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const body = req.body as {
      providerId?: string;
      observedLocationId?: string;
      observedChannel?: ChannelType;
      menuItemId?: string;
      quantity?: number;
      portionDescriptor?: string;
      basePricePaise?: number;
      discountPaise?: number;
      taxPaise?: number | null;
      packagingFeePaise?: number | null;
      deliveryFeePaise?: number | null;
      platformFeePaise?: number | null;
      serviceFeePaise?: number | null;
      otherMandatoryFeePaise?: number | null;
      minimumOrderShortfallPaise?: number | null;
      evidenceRef?: string;
      consentGranted?: boolean;
      piiRedacted?: boolean;
    };

    if (!body.consentGranted || !body.piiRedacted) {
      res.status(400).json({
        error: 'Explicit purpose-specific consent and PII redaction confirmation (hiding name, phone, address, card/UPI details) are mandatory (FR-124).',
      });
      return;
    }
    if (!body.providerId || !body.observedLocationId || !body.observedChannel || !body.menuItemId || !body.evidenceRef?.trim()) {
      res.status(400).json({ error: 'providerId, observedLocationId, observedChannel, menuItemId, and evidenceRef are required.' });
      return;
    }

    const base = parseOptionalNonNegInt(body.basePricePaise);
    const discount = parseOptionalNonNegInt(body.discountPaise ?? 0);
    const tax = parseOptionalNonNegInt(body.taxPaise);
    const packaging = parseOptionalNonNegInt(body.packagingFeePaise);
    const delivery = parseOptionalNonNegInt(body.deliveryFeePaise);
    const platform = parseOptionalNonNegInt(body.platformFeePaise);
    const service = parseOptionalNonNegInt(body.serviceFeePaise ?? 0);
    const other = parseOptionalNonNegInt(body.otherMandatoryFeePaise ?? 0);
    const shortfall = parseOptionalNonNegInt(body.minimumOrderShortfallPaise ?? 0);

    if (
      base === null || base === 'INVALID' || discount === null || discount === 'INVALID' ||
      tax === 'INVALID' || packaging === 'INVALID' || delivery === 'INVALID' ||
      platform === 'INVALID' || service === 'INVALID' || other === 'INVALID' || shortfall === 'INVALID'
    ) {
      res.status(400).json({ error: 'Monetary values must be non-negative integer INR paise (or null for unknown mandatory fees).' });
      return;
    }

    const fees: FeeBreakdownPaise = {
      basePricePaise: base,
      discountPaise: discount,
      taxPaise: tax,
      packagingFeePaise: packaging,
      deliveryFeePaise: delivery,
      platformFeePaise: platform,
      serviceFeePaise: service,
      otherMandatoryFeePaise: other,
      minimumOrderShortfallPaise: shortfall,
    };

    const totalCalc = calculateTotalCostPaise(fees, 1);
    if (totalCalc.validationErrors.length > 0) {
      res.status(400).json({ error: totalCalc.validationErrors.join(' ') });
      return;
    }

    const now = getEffectiveNow(db);
    const perm = evaluateProviderPermission(db, body.providerId, now, 'INGEST');
    const consentId = `cons-${crypto.randomUUID().slice(0, 8)}`;
    const evidenceId = `ev-${crypto.randomUUID().slice(0, 8)}`;
    const retentionUntil = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
    const expiresAt = new Date(now.getTime() + 24 * 3600 * 1000).toISOString();

    const menuItem = db.prepare(`SELECT portion_descriptor FROM menu_items WHERE id = ?`).get(body.menuItemId) as { portion_descriptor: string } | undefined;
    if (!menuItem) {
      res.status(404).json({ error: 'Menu item not found.' });
      return;
    }

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO consent_records(id, subject_type, subject_id, purpose, data_categories, legal_basis, consent_text_version, granted_at, withdrawn_at, retention_until)
        VALUES (?, 'USER', ?, 'PRICE_VERIFICATION_EVIDENCE', ?, 'EXPLICIT_USER_CONSENT', 'v1.1-indore-2026', ?, NULL, ?)
      `).run(consentId, user.id, JSON.stringify(['ORDER_LINE_ITEMS', 'PRICE_FEES_ONLY']), now.toISOString(), retentionUntil);

      // AC-10 / V-12: ALWAYS starts PENDING_REVIEW; never auto-verified!
      db.prepare(`
        INSERT INTO price_evidence(
          id, source_id, source_type, provider_id, evidence_ref, raw_evidence_purged,
          captured_at, observed_location_id, observed_channel, menu_item_id,
          quantity, portion_descriptor, subtotal_paise, fee_breakdown_json, total_paise,
          currency, consent_record_id, reviewer_id, verification_method, verification_status,
          verified_at, expires_at, redaction_status, permitted_use_status, rejection_reason, submitted_by, is_sample
        ) VALUES (?, 'src-receipt-d', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, NULL, NULL, ?, NULL, ?, 'USER_CONFIRMED', ?, NULL, ?, 1)
      `).run(
        evidenceId,
        EvidenceSourceType.PERMITTED_RECEIPT,
        body.providerId,
        body.evidenceRef!.trim().slice(0, 120),
        now.toISOString(),
        body.observedLocationId,
        body.observedChannel,
        body.menuItemId,
        body.quantity && Number.isInteger(body.quantity) && body.quantity > 0 ? body.quantity : 1,
        body.portionDescriptor?.trim() || menuItem.portion_descriptor,
        totalCalc.subtotalAfterDiscountPaise,
        JSON.stringify(fees),
        totalCalc.finalTotalPaise,
        consentId,
        VerificationStatus.PENDING_REVIEW,
        expiresAt,
        perm.allowed ? 'ALLOWED' : 'DENIED',
        user.id,
      );

      writeAuditLog(db, {
        actor: user,
        action: 'SUBMIT_USER_EVIDENCE',
        entityType: 'PriceEvidence',
        entityId: evidenceId,
        summary: `Submitted redacted receipt evidence (${VerificationStatus.PENDING_REVIEW}; no public claim created).`,
        previousSnapshot: null,
        newSnapshot: JSON.stringify({ evidenceId, verificationStatus: VerificationStatus.PENDING_REVIEW, totalPaise: totalCalc.finalTotalPaise }),
        disclosureSnapshot: null,
      });
    });

    tx();
    res.status(201).json({
      id: evidenceId,
      verificationStatus: VerificationStatus.PENDING_REVIEW,
      permittedUseStatus: perm.allowed ? 'ALLOWED' : 'DENIED',
      message: 'Evidence recorded as PENDING_REVIEW. No public savings claim will be shown until independently verified.',
    });
  });

  router.get('/reviewer/queue', requireRole(UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (_req, res) => {
    const now = getEffectiveNow(db);
    const rows = db.prepare(`
      SELECT
        pe.*,
        r.name as restaurant_name,
        rl.locality,
        d.name as dish_name,
        p.name as provider_name,
        c.granted_at as consent_granted_at,
        u.name as submitted_by_name
      FROM price_evidence pe
      JOIN restaurant_locations rl ON rl.id = pe.observed_location_id
      JOIN restaurants r ON r.id = rl.restaurant_id
      JOIN menu_items mi ON mi.id = pe.menu_item_id
      JOIN dishes d ON d.id = mi.dish_id
      JOIN users u ON u.id = pe.submitted_by
      LEFT JOIN providers p ON p.id = pe.provider_id
      LEFT JOIN consent_records c ON c.id = pe.consent_record_id
      ORDER BY CASE pe.verification_status WHEN 'PENDING_REVIEW' THEN 1 WHEN 'DISPUTED' THEN 2 ELSE 3 END, pe.captured_at DESC
    `).all() as Array<Record<string, unknown>>;

    const evidence = rows.map((r) => {
      const feeBreakdown = JSON.parse(String(r.fee_breakdown_json || '{}')) as FeeBreakdownPaise;
      const perm = evaluateProviderPermission(db, r.provider_id ? String(r.provider_id) : null, now, 'COMPARE');

      // V-16: Detect conflicting existing verified comparator prices for same outlet/item/channel
      const existingVerified = db.prepare(`
        SELECT final_total_paise FROM channel_prices
        WHERE location_id = ? AND menu_item_id = ? AND channel_type = ? AND provider_id IS NOT NULL AND verification_status = ?
        LIMIT 1
      `).get(String(r.observed_location_id), String(r.menu_item_id), String(r.observed_channel), VerificationStatus.VERIFIED) as { final_total_paise: number | null } | undefined;

      const conflictDetected = Boolean(
        existingVerified &&
        existingVerified.final_total_paise !== null &&
        r.total_paise !== null &&
        existingVerified.final_total_paise !== Number(r.total_paise),
      );

      return {
        id: String(r.id),
        sourceId: String(r.source_id),
        sourceType: r.source_type as EvidenceSourceType,
        providerId: r.provider_id ? String(r.provider_id) : null,
        providerName: r.provider_name ? String(r.provider_name) : null,
        evidenceRef: String(r.evidence_ref),
        rawEvidencePurged: Number(r.raw_evidence_purged) === 1,
        capturedAt: String(r.captured_at),
        observedLocationId: String(r.observed_location_id),
        restaurantName: String(r.restaurant_name),
        locality: String(r.locality),
        observedChannel: r.observed_channel as ChannelType,
        menuItemId: String(r.menu_item_id),
        dishName: String(r.dish_name),
        quantity: Number(r.quantity),
        portionDescriptor: String(r.portion_descriptor),
        subtotalPaise: Number(r.subtotal_paise),
        feeBreakdown,
        totalPaise: r.total_paise === null ? null : Number(r.total_paise),
        currency: 'INR' as const,
        consentRecordId: r.consent_record_id ? String(r.consent_record_id) : null,
        consentGrantedAt: r.consent_granted_at ? String(r.consent_granted_at) : null,
        reviewerId: r.reviewer_id ? String(r.reviewer_id) : null,
        verificationMethod: r.verification_method ? String(r.verification_method) : null,
        verificationStatus: r.verification_status as VerificationStatus,
        verifiedAt: r.verified_at ? String(r.verified_at) : null,
        expiresAt: String(r.expires_at),
        redactionStatus: r.redaction_status as 'USER_CONFIRMED' | 'REVIEWER_VERIFIED' | 'PENDING',
        permittedUseStatus: perm.allowed ? 'ALLOWED' : 'DENIED',
        rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
        conflictDetected,
        submittedByName: String(r.submitted_by_name),
        isSample: Number(r.is_sample) === 1,
      };
    });

    const disputes = (db.prepare(`
      SELECT
        pd.*, u.name as submitted_by_name,
        COALESCE(d.name, 'Comparison Record') as dish_name,
        COALESCE(r.name, 'Indore Outlet') as restaurant_name
      FROM price_disputes pd
      JOIN users u ON u.id = pd.submitted_by
      LEFT JOIN channel_prices cp ON cp.id = pd.channel_price_id
      LEFT JOIN menu_items mi ON mi.id = cp.menu_item_id
      LEFT JOIN dishes d ON d.id = mi.dish_id
      LEFT JOIN restaurants r ON r.id = cp.restaurant_id
      ORDER BY CASE pd.status WHEN 'OPEN' THEN 1 WHEN 'UNDER_REVIEW' THEN 2 ELSE 3 END, pd.created_at DESC
    `).all() as Array<Record<string, unknown>>).map((d) => ({
      id: String(d.id),
      comparisonId: d.comparison_id ? String(d.comparison_id) : null,
      channelPriceId: d.channel_price_id ? String(d.channel_price_id) : null,
      restaurantName: String(d.restaurant_name),
      dishName: String(d.dish_name),
      submittedBy: String(d.submitted_by),
      submittedByName: String(d.submitted_by_name),
      disputeType: d.dispute_type,
      reason: String(d.reason),
      evidenceRef: d.evidence_ref ? String(d.evidence_ref) : null,
      status: d.status as DisputeStatus,
      assignedReviewer: d.assigned_reviewer ? String(d.assigned_reviewer) : null,
      resolution: d.resolution ? String(d.resolution) : null,
      createdAt: String(d.created_at),
      resolvedAt: d.resolved_at ? String(d.resolved_at) : null,
    }));

    res.json({ evidence, disputes });
  });

  router.post('/reviewer/evidence/:id/decision', requireRole(UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { decision, reason, expiresInHours, forceConflictDispute } = req.body as {
      decision?: 'APPROVE' | 'REJECT' | 'DISPUTE';
      reason?: string;
      expiresInHours?: number;
      forceConflictDispute?: boolean;
    };

    if (!decision || !['APPROVE', 'REJECT', 'DISPUTE'].includes(decision)) {
      res.status(400).json({ error: 'decision must be APPROVE, REJECT, or DISPUTE.' });
      return;
    }

    const ev = db.prepare(`SELECT * FROM price_evidence WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
    if (!ev) {
      res.status(404).json({ error: 'Evidence record not found.' });
      return;
    }

    const now = getEffectiveNow(db);
    const nowIso = now.toISOString();

    if (decision === 'APPROVE') {
      const perm = evaluateProviderPermission(db, ev.provider_id ? String(ev.provider_id) : null, now, 'COMPARE');
      if (!perm.allowed) {
        res.status(403).json({ error: `Cannot approve evidence: ${perm.reason}` });
        return;
      }

      const fees = JSON.parse(String(ev.fee_breakdown_json || '{}')) as FeeBreakdownPaise;
      const calc = calculateTotalCostPaise(fees, 1);

      // V-16: Check if conflicting verified comparator exists and escalate to dispute instead of silently picking cheaper
      const existingComp = db.prepare(`
        SELECT id, final_total_paise FROM channel_prices
        WHERE location_id = ? AND menu_item_id = ? AND channel_type = ? AND provider_id IS NOT NULL AND verification_status = ?
        LIMIT 1
      `).get(String(ev.observed_location_id), String(ev.menu_item_id), String(ev.observed_channel), VerificationStatus.VERIFIED) as { id: string; final_total_paise: number | null } | undefined;

      if (
        forceConflictDispute &&
        existingComp &&
        existingComp.final_total_paise !== null &&
        calc.finalTotalPaise !== null &&
        existingComp.final_total_paise !== calc.finalTotalPaise
      ) {
        const dispId = `disp-${crypto.randomUUID().slice(0, 8)}`;
        const tx = db.transaction(() => {
          db.prepare(`UPDATE price_evidence SET verification_status = ?, reviewer_id = ? WHERE id = ?`).run(VerificationStatus.DISPUTED, user.id, String(ev.id));
          db.prepare(`UPDATE channel_prices SET verification_status = ? WHERE id = ?`).run(VerificationStatus.DISPUTED, existingComp.id);
          db.prepare(`
            INSERT INTO price_disputes(id, comparison_id, channel_price_id, submitted_by, dispute_type, reason, evidence_ref, status, assigned_reviewer, resolution, created_at, resolved_at)
            VALUES (?, NULL, ?, ?, 'CONFLICTING_EVIDENCE', ?, ?, ?, ?, NULL, ?, NULL)
          `).run(dispId, existingComp.id, user.id, `Conflicting evidence totals (${existingComp.final_total_paise} vs ${calc.finalTotalPaise} paise). Escalated per V-16.`, String(ev.evidence_ref), DisputeStatus.OPEN, user.id, nowIso);

          writeAuditLog(db, {
            actor: user,
            action: 'ESCALATE_CONFLICT_DISPUTE',
            entityType: 'PriceEvidence',
            entityId: String(ev.id),
            summary: `Conflicting evidence detected; escalated to dispute ${dispId} and suppressed claims instead of selecting cheaper value.`,
            previousSnapshot: JSON.stringify({ existingTotal: existingComp.final_total_paise }),
            newSnapshot: JSON.stringify({ disputeId: dispId, incomingTotal: calc.finalTotalPaise }),
            disclosureSnapshot: null,
          });
        });
        tx();
        syncAllComparisonsToDb(db, now);
        res.json({ status: VerificationStatus.DISPUTED, disputeId: dispId });
        return;
      }

      const ttlHours = typeof expiresInHours === 'number' && expiresInHours >= 1 && expiresInHours <= 72 ? expiresInHours : 24;
      const expiresAt = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();

      const tx = db.transaction(() => {
        db.prepare(`
          UPDATE price_evidence
          SET verification_status = ?, reviewer_id = ?, verification_method = 'MANUAL_REVIEWER_VERIFICATION',
              verified_at = ?, expires_at = ?, redaction_status = 'REVIEWER_VERIFIED', permitted_use_status = 'ALLOWED', rejection_reason = NULL
          WHERE id = ?
        `).run(VerificationStatus.VERIFIED, user.id, nowIso, expiresAt, String(ev.id));

        // Update or insert comparator channel price and wire into comparison if direct price exists
        const locRow = db.prepare(`SELECT restaurant_id FROM restaurant_locations WHERE id = ?`).get(String(ev.observed_location_id)) as { restaurant_id: string };
        const existingTarget = db.prepare(`
          SELECT id FROM channel_prices
          WHERE location_id = ? AND menu_item_id = ? AND channel_type = ? AND provider_id IS NOT NULL
          LIMIT 1
        `).get(String(ev.observed_location_id), String(ev.menu_item_id), String(ev.observed_channel)) as { id: string } | undefined;

        let compPriceId: string;
        if (existingTarget) {
          compPriceId = existingTarget.id;
          db.prepare(`
            UPDATE channel_prices
            SET provider_id = ?, base_price_paise = ?, discount_paise = ?, tax_paise = ?, packaging_fee_paise = ?,
                delivery_fee_paise = ?, platform_fee_paise = ?, service_fee_paise = ?,
                other_mandatory_fee_paise = ?, minimum_order_shortfall_paise = ?, final_total_paise = ?,
                evidence_id = ?, verification_status = ?, observed_at = ?, valid_from = ?, valid_until = ?, last_checked_at = ?,
                terms_profile_id = ?, status = 'ACTIVE'
            WHERE id = ?
          `).run(
            String(ev.provider_id), fees.basePricePaise, fees.discountPaise, fees.taxPaise, fees.packagingFeePaise,
            fees.deliveryFeePaise, fees.platformFeePaise, fees.serviceFeePaise,
            fees.otherMandatoryFeePaise, fees.minimumOrderShortfallPaise, calc.finalTotalPaise,
            String(ev.id), VerificationStatus.VERIFIED, String(ev.captured_at), nowIso, expiresAt, nowIso,
            perm.termsProfileId, compPriceId,
          );
        } else {
          compPriceId = `cp-ev-${crypto.randomUUID().slice(0, 8)}`;
          db.prepare(`
            INSERT INTO channel_prices(
              id, restaurant_id, location_id, menu_item_id, channel_type, provider_id, currency,
              base_price_paise, discount_paise, tax_paise, packaging_fee_paise, delivery_fee_paise,
              platform_fee_paise, service_fee_paise, other_mandatory_fee_paise, minimum_order_shortfall_paise, final_total_paise,
              quantity, portion_descriptor, availability_status, eligibility_context, basket_min_paise,
              source_id, evidence_id, verification_status, observed_at, valid_from, valid_until, last_checked_at,
              terms_profile_id, authorisation_id, status, is_sample
            ) VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', 'STANDARD_GUEST', 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ACTIVE', 1)
          `).run(
            compPriceId, locRow.restaurant_id, String(ev.observed_location_id), String(ev.menu_item_id), String(ev.observed_channel), String(ev.provider_id),
            fees.basePricePaise, fees.discountPaise, fees.taxPaise, fees.packagingFeePaise,
            fees.deliveryFeePaise, fees.platformFeePaise, fees.serviceFeePaise,
            fees.otherMandatoryFeePaise, fees.minimumOrderShortfallPaise, calc.finalTotalPaise,
            Number(ev.quantity), String(ev.portion_descriptor), String(ev.source_id), String(ev.id),
            VerificationStatus.VERIFIED, String(ev.captured_at), nowIso, expiresAt, nowIso, perm.termsProfileId,
          );

          // Link to matching direct comparison if present
          const directComp = db.prepare(`
            SELECT pc.id FROM price_comparisons pc
            JOIN channel_prices cp ON cp.id = pc.direct_channel_price_id
            WHERE cp.menu_item_id = ? AND cp.location_id = ?
            LIMIT 1
          `).get(String(ev.menu_item_id), String(ev.observed_location_id)) as { id: string } | undefined;
          if (directComp) {
            const dmId = `dm-${crypto.randomUUID().slice(0, 8)}`;
            db.prepare(`INSERT INTO dish_matches(id, direct_menu_item_id, comparator_channel_price_id, match_confidence, portion_normalised, normalisation_note) VALUES (?, ?, ?, ?, 0, NULL)`).run(
              dmId, String(ev.menu_item_id), compPriceId, MatchConfidence.EXACT,
            );
            db.prepare(`UPDATE price_comparisons SET comparator_channel_price_id = ?, dish_match_id = ? WHERE id = ?`).run(compPriceId, dmId, directComp.id);
          }
        }

        writeAuditLog(db, {
          actor: user,
          action: 'APPROVE_EVIDENCE',
          entityType: 'PriceEvidence',
          entityId: String(ev.id),
          summary: `Verified evidence ${ev.id} (total ${calc.finalTotalPaise ?? 'UNKNOWN'} paise, valid until ${expiresAt}).`,
          previousSnapshot: JSON.stringify({ verificationStatus: ev.verification_status }),
          newSnapshot: JSON.stringify({ verificationStatus: VerificationStatus.VERIFIED, expiresAt, linkedPriceId: compPriceId }),
          disclosureSnapshot: null,
        });
      });

      tx();
      syncAllComparisonsToDb(db, now);
      res.json({ status: VerificationStatus.VERIFIED, expiresAt });
      return;
    }

    const nextStatus = decision === 'REJECT' ? VerificationStatus.REJECTED : VerificationStatus.DISPUTED;
    db.prepare(`
      UPDATE price_evidence
      SET verification_status = ?, reviewer_id = ?, rejection_reason = ?
      WHERE id = ?
    `).run(nextStatus, user.id, (reason && reason.trim()) || `Marked ${nextStatus} by reviewer.`, String(ev.id));

    writeAuditLog(db, {
      actor: user,
      action: decision === 'REJECT' ? 'REJECT_EVIDENCE' : 'DISPUTE_EVIDENCE',
      entityType: 'PriceEvidence',
      entityId: String(ev.id),
      summary: `Marked evidence ${ev.id} as ${nextStatus}. Reason: ${(reason && reason.trim()) || 'No reason provided'}`,
      previousSnapshot: JSON.stringify({ verificationStatus: ev.verification_status }),
      newSnapshot: JSON.stringify({ verificationStatus: nextStatus, reason }),
      disclosureSnapshot: null,
    });

    syncAllComparisonsToDb(db, now);
    res.json({ status: nextStatus });
  });

  router.post('/reviewer/evidence/:id/purge-raw', requireRole(UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const ev = db.prepare(`SELECT id, evidence_ref FROM price_evidence WHERE id = ?`).get(req.params.id) as { id: string; evidence_ref: string } | undefined;
    if (!ev) {
      res.status(404).json({ error: 'Evidence record not found.' });
      return;
    }
    db.prepare(`
      UPDATE price_evidence
      SET raw_evidence_purged = 1, evidence_ref = '[PURGED_PER_RETENTION_POLICY]'
      WHERE id = ?
    `).run(ev.id);

    writeAuditLog(db, {
      actor: user,
      action: 'PURGE_RAW_EVIDENCE',
      entityType: 'PriceEvidence',
      entityId: ev.id,
      summary: `Purged raw evidence payload for ${ev.id} per retention policy; retained minimal audit record.`,
      previousSnapshot: JSON.stringify({ rawEvidencePurged: false }),
      newSnapshot: JSON.stringify({ rawEvidencePurged: true }),
      disclosureSnapshot: null,
    });

    res.json({ purged: true });
  });

  router.post('/reviewer/disputes/:id/resolve', requireRole(UserRole.EVIDENCE_REVIEWER, UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { outcome, resolution } = req.body as { outcome?: 'UPHOLD' | 'REJECT'; resolution?: string };
    if (!outcome || !['UPHOLD', 'REJECT'].includes(outcome) || !resolution?.trim()) {
      res.status(400).json({ error: 'outcome (UPHOLD or REJECT) and resolution text are required.' });
      return;
    }

    const dispute = db.prepare(`SELECT * FROM price_disputes WHERE id = ?`).get(req.params.id) as {
      id: string;
      channel_price_id: string | null;
      status: DisputeStatus;
    } | undefined;
    if (!dispute) {
      res.status(404).json({ error: 'Dispute not found.' });
      return;
    }

    const now = getEffectiveNow(db);
    const nextStatus = outcome === 'UPHOLD' ? DisputeStatus.RESOLVED_UPHELD : DisputeStatus.RESOLVED_REJECTED;

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE price_disputes
        SET status = ?, assigned_reviewer = ?, resolution = ?, resolved_at = ?
        WHERE id = ?
      `).run(nextStatus, user.id, resolution.trim(), now.toISOString(), dispute.id);

      if (dispute.channel_price_id) {
        db.prepare(`UPDATE channel_prices SET verification_status = ? WHERE id = ?`).run(
          outcome === 'UPHOLD' ? VerificationStatus.REJECTED : VerificationStatus.VERIFIED,
          dispute.channel_price_id,
        );
      }

      writeAuditLog(db, {
        actor: user,
        action: 'RESOLVE_DISPUTE',
        entityType: 'PriceDispute',
        entityId: dispute.id,
        summary: `Resolved dispute ${dispute.id} as ${nextStatus}: ${resolution.trim()}`,
        previousSnapshot: JSON.stringify({ status: dispute.status }),
        newSnapshot: JSON.stringify({ status: nextStatus, resolution: resolution.trim() }),
        disclosureSnapshot: null,
      });
    });

    tx();
    syncAllComparisonsToDb(db, now);
    res.json({ status: nextStatus });
  });

  // ==========================================================================
  // FLOW D — LEGAL & ADMIN GOVERNANCE (LEGAL_ADMIN ONLY — V-02, V-17, V-18)
  // ==========================================================================
  router.get('/admin/governance', requireRole(UserRole.LEGAL_ADMIN), (_req, res) => {
    const now = getEffectiveNow(db);
    const offsetRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'clock_offset_minutes'`).get() as { value: string } | undefined;
    const clockOffsetMinutes = offsetRow ? Number.parseInt(offsetRow.value, 10) : 0;

    const profiles = (db.prepare(`
      SELECT
        ptp.*,
        p.name as provider_name,
        p.registry_status,
        p.adapter_key,
        p.adapter_enabled
      FROM provider_terms_profiles ptp
      JOIN providers p ON p.id = ptp.provider_id
      ORDER BY p.name
    `).all() as Array<Record<string, unknown>>).map((p) => ({
      id: String(p.id),
      providerId: String(p.provider_id),
      providerName: String(p.provider_name),
      registryStatus: p.registry_status as ProviderRegistryStatus,
      adapterKey: String(p.adapter_key),
      adapterEnabled: Number(p.adapter_enabled) === 1,
      agreementReference: String(p.agreement_reference),
      allowedCollectionMethods: JSON.parse(String(p.allowed_collection_methods || '[]')),
      allowedStorage: Number(p.allowed_storage) === 1,
      allowedDisplay: Number(p.allowed_display) === 1,
      allowedComparison: Number(p.allowed_comparison) === 1,
      allowedAggregation: Number(p.allowed_aggregation) === 1,
      allowedCaching: Number(p.allowed_caching) === 1,
      attributionRequired: Number(p.attribution_required) === 1,
      retentionLimitDays: Number(p.retention_limit_days),
      geographicScope: String(p.geographic_scope),
      effectiveFrom: String(p.effective_from),
      effectiveTo: String(p.effective_to),
      legalReviewStatus: p.legal_review_status,
      approvedBy: p.approved_by ? String(p.approved_by) : null,
      status: p.status,
    }));

    const claims = evaluateAllComparisons(db, { now });
    const adapters = getAdapterDescriptors(db);

    const auditLogs = (db.prepare(`
      SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100
    `).all() as Array<Record<string, unknown>>).map((a) => ({
      id: String(a.id),
      actorId: String(a.actor_id),
      actorName: String(a.actor_name),
      actorRole: a.actor_role as UserRole,
      action: String(a.action),
      entityType: String(a.entity_type),
      entityId: String(a.entity_id),
      summary: String(a.summary),
      previousSnapshot: a.previous_snapshot ? String(a.previous_snapshot) : null,
      newSnapshot: a.new_snapshot ? String(a.new_snapshot) : null,
      disclosureSnapshot: a.disclosure_snapshot ? String(a.disclosure_snapshot) : null,
      createdAt: String(a.created_at),
    }));

    res.json({
      effectiveClock: now.toISOString(),
      clockOffsetMinutes,
      providerTermsProfiles: profiles,
      adapters,
      claims,
      auditLogs,
    });
  });

  router.patch('/admin/providers/:providerId/terms', requireRole(UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const providerId = req.params.providerId;
    const body = req.body as {
      registryStatus?: ProviderRegistryStatus;
      adapterEnabled?: boolean;
      allowedStorage?: boolean;
      allowedDisplay?: boolean;
      allowedComparison?: boolean;
      allowedAggregation?: boolean;
      allowedCaching?: boolean;
      legalReviewStatus?: 'NOT_REVIEWED' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'REVOKED';
      status?: 'ACTIVE' | 'INACTIVE' | 'REVOKED';
      agreementReference?: string;
      validDays?: number;
    };

    const existing = db.prepare(`
      SELECT p.name, p.registry_status, p.adapter_enabled, ptp.*
      FROM providers p
      JOIN provider_terms_profiles ptp ON ptp.provider_id = p.id
      WHERE p.id = ?
      LIMIT 1
    `).get(providerId) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Provider terms profile not found.' });
      return;
    }

    const now = getEffectiveNow(db);
    const nextRegistry = body.registryStatus ?? (existing.registry_status as ProviderRegistryStatus);
    const nextAdapter = typeof body.adapterEnabled === 'boolean' ? (body.adapterEnabled ? 1 : 0) : Number(existing.adapter_enabled);
    const nextStorage = typeof body.allowedStorage === 'boolean' ? (body.allowedStorage ? 1 : 0) : Number(existing.allowed_storage);
    const nextDisplay = typeof body.allowedDisplay === 'boolean' ? (body.allowedDisplay ? 1 : 0) : Number(existing.allowed_display);
    const nextComparison = typeof body.allowedComparison === 'boolean' ? (body.allowedComparison ? 1 : 0) : Number(existing.allowed_comparison);
    const nextAggregation = typeof body.allowedAggregation === 'boolean' ? (body.allowedAggregation ? 1 : 0) : Number(existing.allowed_aggregation);
    const nextCaching = typeof body.allowedCaching === 'boolean' ? (body.allowedCaching ? 1 : 0) : Number(existing.allowed_caching);
    const nextLegal = body.legalReviewStatus ?? String(existing.legal_review_status);
    const nextStatus = body.status ?? String(existing.status);
    const nextMethods = nextLegal === 'APPROVED' && nextStorage === 1
      ? JSON.stringify(['AUTHORISED_API', 'LICENSED_DATA', 'PERMITTED_RECEIPT'])
      : String(existing.allowed_collection_methods);

    let nextEffectiveTo = String(existing.effective_to);
    if (typeof body.validDays === 'number' && body.validDays >= 1) {
      nextEffectiveTo = new Date(now.getTime() + body.validDays * 24 * 3600 * 1000).toISOString();
    } else if (nextLegal === 'APPROVED' && Date.parse(nextEffectiveTo) <= now.getTime()) {
      nextEffectiveTo = new Date(now.getTime() + 90 * 24 * 3600 * 1000).toISOString();
    }

    const tx = db.transaction(() => {
      db.prepare(`UPDATE providers SET registry_status = ?, adapter_enabled = ? WHERE id = ?`).run(nextRegistry, nextAdapter, providerId);
      db.prepare(`
        UPDATE provider_terms_profiles
        SET agreement_reference = ?, allowed_collection_methods = ?, allowed_storage = ?, allowed_display = ?,
            allowed_comparison = ?, allowed_aggregation = ?, allowed_caching = ?,
            effective_to = ?, legal_review_status = ?, approved_by = ?, status = ?
        WHERE id = ?
      `).run(
        body.agreementReference?.trim() || String(existing.agreement_reference),
        nextMethods,
        nextStorage,
        nextDisplay,
        nextComparison,
        nextAggregation,
        nextCaching,
        nextEffectiveTo,
        nextLegal,
        nextLegal === 'APPROVED' ? user.id : null,
        nextStatus,
        String(existing.id),
      );

      writeAuditLog(db, {
        actor: user,
        action: 'UPDATE_PROVIDER_TERMS',
        entityType: 'ProviderTermsProfile',
        entityId: String(existing.id),
        summary: `Updated terms for ${existing.name}: registry=${nextRegistry}, adapter=${nextAdapter === 1 ? 'ENABLED' : 'DISABLED'}, display=${nextDisplay === 1}, compare=${nextComparison === 1}.`,
        previousSnapshot: JSON.stringify({ registryStatus: existing.registry_status, adapterEnabled: Number(existing.adapter_enabled) === 1, allowedComparison: Number(existing.allowed_comparison) === 1 }),
        newSnapshot: JSON.stringify({ registryStatus: nextRegistry, adapterEnabled: nextAdapter === 1, allowedDisplay: nextDisplay === 1, allowedComparison: nextComparison === 1, legalReviewStatus: nextLegal }),
        disclosureSnapshot: null,
      });
    });

    tx();
    syncAllComparisonsToDb(db, now);
    res.json({ updated: true });
  });

  router.post('/admin/providers/:providerId/kill-switch', requireRole(UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { enabled, reason } = req.body as { enabled?: boolean; reason?: string };
    const provider = db.prepare(`SELECT id, name, adapter_enabled FROM providers WHERE id = ?`).get(req.params.providerId) as {
      id: string;
      name: string;
      adapter_enabled: number;
    } | undefined;
    if (!provider) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }

    const nextEnabled = enabled ? 1 : 0;
    const now = getEffectiveNow(db);
    db.prepare(`UPDATE providers SET adapter_enabled = ? WHERE id = ?`).run(nextEnabled, provider.id);

    writeAuditLog(db, {
      actor: user,
      action: nextEnabled === 0 ? 'DISABLE_PROVIDER_ADAPTER' : 'ENABLE_PROVIDER_ADAPTER',
      entityType: 'Provider',
      entityId: provider.id,
      summary: `${nextEnabled === 0 ? 'Disabled (fail-closed)' : 'Enabled'} adapter for ${provider.name}. ${reason ? `Reason: ${reason}` : ''}`,
      previousSnapshot: JSON.stringify({ adapterEnabled: provider.adapter_enabled === 1 }),
      newSnapshot: JSON.stringify({ adapterEnabled: nextEnabled === 1 }),
      disclosureSnapshot: null,
    });

    syncAllComparisonsToDb(db, now);
    res.json({ adapterEnabled: nextEnabled === 1 });
  });

  router.post('/admin/comparisons/:id/suppress', requireRole(UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { suppressed, reason } = req.body as { suppressed?: boolean; reason?: string };
    const comp = evaluateComparisonById(db, req.params.id);
    if (!comp) {
      res.status(404).json({ error: 'Comparison not found.' });
      return;
    }

    const now = getEffectiveNow(db);
    const nextSuppressed = suppressed ? 1 : 0;
    const suppReason = nextSuppressed === 1 ? (reason?.trim() || 'Manually suppressed by Legal/Admin.') : null;

    db.prepare(`
      UPDATE price_comparisons
      SET manual_suppressed = ?, suppression_reason = ?
      WHERE id = ?
    `).run(nextSuppressed, suppReason, req.params.id);

    writeAuditLog(db, {
      actor: user,
      action: nextSuppressed === 1 ? 'SUPPRESS_CLAIM' : 'UNSUPPRESS_CLAIM',
      entityType: 'PriceComparison',
      entityId: req.params.id,
      summary: `${nextSuppressed === 1 ? 'Suppressed' : 'Restored'} comparison ${req.params.id} (${comp.dishName}). ${suppReason ?? ''}`,
      previousSnapshot: JSON.stringify({ outcome: comp.outcome, savingPaise: comp.savingPaise }),
      newSnapshot: JSON.stringify({ manualSuppressed: nextSuppressed === 1, suppressionReason: suppReason }),
      disclosureSnapshot: JSON.stringify(comp.disclosure),
    });

    syncAllComparisonsToDb(db, now);
    res.json({ suppressed: nextSuppressed === 1 });
  });

  router.post('/admin/freshness/run', requireRole(UserRole.LEGAL_ADMIN), (req: AuthenticatedRequest, res) => {
    const user = req.sessionUser!;
    const { clockOffsetMinutes } = req.body as { clockOffsetMinutes?: number };
    if (typeof clockOffsetMinutes === 'number' && Number.isInteger(clockOffsetMinutes) && clockOffsetMinutes >= 0 && clockOffsetMinutes <= 43200) {
      db.prepare(`INSERT OR REPLACE INTO app_settings(key, value) VALUES ('clock_offset_minutes', ?)`).run(String(clockOffsetMinutes));
    }
    const now = getEffectiveNow(db);
    const result = runFreshnessSweep(db, now, user);
    res.json({ ...result, effectiveClock: now.toISOString() });
  });

  router.get('/admin/audit/export', requireRole(UserRole.LEGAL_ADMIN), (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const logs = db.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;

    if (format === 'csv') {
      const headers = ['id', 'created_at', 'actor_name', 'actor_role', 'action', 'entity_type', 'entity_id', 'summary'];
      const lines = [
        headers.join(','),
        ...logs.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(',')),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="foodcompare-audit-trail.csv"');
      res.send(lines.join('\n'));
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="foodcompare-audit-trail.json"');
    res.json({ exportedAt: new Date().toISOString(), count: logs.length, logs });
  });

  return router;
}

export function createApiApp(db: Database.Database): express.Express {
  const app = express();
  app.use('/api', createApiRouter(db));
  return app;
}
