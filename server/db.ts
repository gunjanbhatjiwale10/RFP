import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import {
  AuthorisationStatus,
  ChannelType,
  DisputeStatus,
  EligibilityContext,
  EvidenceSourceType,
  MatchConfidence,
  ProviderRegistryStatus,
  SourceClass,
  UserRole,
  VerificationStatus,
} from '../src/shared/types.ts';

export function createDatabase(dbPath?: string): Database.Database {
  const targetPath = dbPath ?? path.resolve(process.cwd(), 'data', 'foodcompare.db');
  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(targetPath);
  db.pragma('foreign_keys = ON');
  if (targetPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }

  initSchema(db);
  return db;
}

export function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL,
      owned_restaurant_id TEXT,
      persona_label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      is_sponsored INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurant_locations (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      locality TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT 'Indore',
      delivery_zone TEXT NOT NULL,
      direct_order_url TEXT NOT NULL,
      direct_order_channel_label TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS menu_items (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      location_id TEXT NOT NULL REFERENCES restaurant_locations(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      portion_descriptor TEXT NOT NULL,
      is_veg INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      adapter_key TEXT NOT NULL,
      adapter_enabled INTEGER NOT NULL DEFAULT 0,
      registry_status TEXT NOT NULL DEFAULT 'NOT_REVIEWED',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_terms_profiles (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
      agreement_reference TEXT NOT NULL,
      allowed_collection_methods TEXT NOT NULL DEFAULT '[]',
      allowed_storage INTEGER NOT NULL DEFAULT 0,
      allowed_display INTEGER NOT NULL DEFAULT 0,
      allowed_comparison INTEGER NOT NULL DEFAULT 0,
      allowed_aggregation INTEGER NOT NULL DEFAULT 0,
      allowed_caching INTEGER NOT NULL DEFAULT 0,
      attribution_required INTEGER NOT NULL DEFAULT 1,
      retention_limit_days INTEGER NOT NULL DEFAULT 30,
      geographic_scope TEXT NOT NULL DEFAULT 'Indore, MP',
      effective_from TEXT NOT NULL,
      effective_to TEXT NOT NULL,
      legal_review_status TEXT NOT NULL DEFAULT 'NOT_REVIEWED',
      approved_by TEXT,
      status TEXT NOT NULL DEFAULT 'INACTIVE'
    );

    CREATE TABLE IF NOT EXISTS data_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source_class TEXT NOT NULL,
      evidence_source_type TEXT NOT NULL,
      provider_id TEXT REFERENCES providers(id),
      max_age_minutes INTEGER NOT NULL DEFAULT 1440,
      is_sample INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS restaurant_price_authorisations (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      location_id TEXT NOT NULL REFERENCES restaurant_locations(id) ON DELETE CASCADE,
      grantor_name TEXT NOT NULL,
      grantor_role TEXT NOT NULL,
      grantor_contact_reference TEXT NOT NULL,
      authorisation_scope TEXT NOT NULL,
      permitted_channels TEXT NOT NULL,
      permitted_content TEXT NOT NULL,
      permitted_actions TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT NOT NULL,
      evidence_document_ref TEXT NOT NULL,
      status TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      withdrawn_at TEXT,
      withdrawal_reason TEXT,
      created_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS consent_records (
      id TEXT PRIMARY KEY,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      purpose TEXT NOT NULL,
      data_categories TEXT NOT NULL,
      legal_basis TEXT NOT NULL,
      consent_text_version TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      withdrawn_at TEXT,
      retention_until TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS price_evidence (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES data_sources(id),
      source_type TEXT NOT NULL,
      provider_id TEXT REFERENCES providers(id),
      evidence_ref TEXT NOT NULL,
      raw_evidence_purged INTEGER NOT NULL DEFAULT 0,
      captured_at TEXT NOT NULL,
      observed_location_id TEXT NOT NULL REFERENCES restaurant_locations(id),
      observed_channel TEXT NOT NULL,
      menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      portion_descriptor TEXT NOT NULL,
      subtotal_paise INTEGER NOT NULL CHECK(subtotal_paise >= 0),
      fee_breakdown_json TEXT NOT NULL,
      total_paise INTEGER CHECK(total_paise IS NULL OR total_paise >= 0),
      currency TEXT NOT NULL DEFAULT 'INR',
      consent_record_id TEXT REFERENCES consent_records(id),
      reviewer_id TEXT REFERENCES users(id),
      verification_method TEXT,
      verification_status TEXT NOT NULL,
      verified_at TEXT,
      expires_at TEXT NOT NULL,
      redaction_status TEXT NOT NULL DEFAULT 'PENDING',
      permitted_use_status TEXT NOT NULL DEFAULT 'PENDING_CHECK',
      rejection_reason TEXT,
      submitted_by TEXT NOT NULL REFERENCES users(id),
      is_sample INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS channel_prices (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      location_id TEXT NOT NULL REFERENCES restaurant_locations(id) ON DELETE CASCADE,
      menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
      channel_type TEXT NOT NULL,
      provider_id TEXT REFERENCES providers(id),
      currency TEXT NOT NULL DEFAULT 'INR',
      base_price_paise INTEGER NOT NULL CHECK(base_price_paise >= 0),
      discount_paise INTEGER NOT NULL DEFAULT 0 CHECK(discount_paise >= 0),
      tax_paise INTEGER CHECK(tax_paise IS NULL OR tax_paise >= 0),
      packaging_fee_paise INTEGER CHECK(packaging_fee_paise IS NULL OR packaging_fee_paise >= 0),
      delivery_fee_paise INTEGER CHECK(delivery_fee_paise IS NULL OR delivery_fee_paise >= 0),
      platform_fee_paise INTEGER CHECK(platform_fee_paise IS NULL OR platform_fee_paise >= 0),
      service_fee_paise INTEGER CHECK(service_fee_paise IS NULL OR service_fee_paise >= 0),
      other_mandatory_fee_paise INTEGER CHECK(other_mandatory_fee_paise IS NULL OR other_mandatory_fee_paise >= 0),
      minimum_order_shortfall_paise INTEGER CHECK(minimum_order_shortfall_paise IS NULL OR minimum_order_shortfall_paise >= 0),
      final_total_paise INTEGER CHECK(final_total_paise IS NULL OR final_total_paise >= 0),
      quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity > 0),
      portion_descriptor TEXT NOT NULL,
      availability_status TEXT NOT NULL DEFAULT 'AVAILABLE',
      eligibility_context TEXT NOT NULL DEFAULT 'STANDARD_GUEST',
      basket_min_paise INTEGER NOT NULL DEFAULT 0,
      source_id TEXT NOT NULL REFERENCES data_sources(id),
      evidence_id TEXT REFERENCES price_evidence(id),
      verification_status TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      valid_from TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      last_checked_at TEXT NOT NULL,
      terms_profile_id TEXT REFERENCES provider_terms_profiles(id),
      authorisation_id TEXT REFERENCES restaurant_price_authorisations(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      is_sample INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS dish_matches (
      id TEXT PRIMARY KEY,
      direct_menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
      comparator_channel_price_id TEXT NOT NULL REFERENCES channel_prices(id),
      match_confidence TEXT NOT NULL,
      portion_normalised INTEGER NOT NULL DEFAULT 0,
      normalisation_note TEXT
    );

    CREATE TABLE IF NOT EXISTS price_comparisons (
      id TEXT PRIMARY KEY,
      direct_channel_price_id TEXT NOT NULL REFERENCES channel_prices(id) ON DELETE CASCADE,
      comparator_channel_price_id TEXT REFERENCES channel_prices(id) ON DELETE SET NULL,
      dish_match_id TEXT REFERENCES dish_matches(id) ON DELETE SET NULL,
      comparison_status TEXT NOT NULL,
      comparability_result TEXT NOT NULL,
      direct_total_paise INTEGER,
      comparator_total_paise INTEGER,
      saving_paise INTEGER,
      saving_percent_basis_points INTEGER,
      comparison_location TEXT NOT NULL,
      eligibility_context TEXT NOT NULL,
      basket_context TEXT NOT NULL,
      calculated_at TEXT NOT NULL,
      evidence_valid_until TEXT,
      disclosure_snapshot TEXT NOT NULL,
      published_status TEXT NOT NULL DEFAULT 'PUBLISHED',
      manual_suppressed INTEGER NOT NULL DEFAULT 0,
      suppression_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS price_disputes (
      id TEXT PRIMARY KEY,
      comparison_id TEXT REFERENCES price_comparisons(id) ON DELETE CASCADE,
      channel_price_id TEXT REFERENCES channel_prices(id) ON DELETE CASCADE,
      submitted_by TEXT NOT NULL REFERENCES users(id),
      dispute_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_ref TEXT,
      status TEXT NOT NULL,
      assigned_reviewer TEXT REFERENCES users(id),
      resolution TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS food_memory (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      comparison_id TEXT NOT NULL REFERENCES price_comparisons(id) ON DELETE CASCADE,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      previous_snapshot TEXT,
      new_snapshot TEXT,
      disclosure_snapshot TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_channel_prices_location ON channel_prices(location_id, channel_type);
    CREATE INDEX IF NOT EXISTS idx_channel_prices_menu ON channel_prices(menu_item_id, channel_type);
    CREATE INDEX IF NOT EXISTS idx_evidence_status ON price_evidence(verification_status);
    CREATE INDEX IF NOT EXISTS idx_disputes_status ON price_disputes(status);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
  `);
}

export function seedSampleIndoreData(db: Database.Database, referenceNowIso?: string): void {
  const existingUsers = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  if (existingUsers.count > 0) {
    return;
  }

  const now = referenceNowIso ? new Date(referenceNowIso) : new Date();
  const isoOffset = (hours: number) => new Date(now.getTime() + hours * 3600 * 1000).toISOString();

  const tx = db.transaction(() => {
    db.prepare(`INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)`).run('clock_offset_minutes', '0');

    // Users (Personas for Server-Side RBAC Demo)
    const insertUser = db.prepare(`
      INSERT INTO users(id, name, email, role, owned_restaurant_id, persona_label)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertUser.run('usr-customer-1', 'Aarav Joshi', 'aarav.indore@sample.foodcompare.in', UserRole.CUSTOMER, null, 'Customer · Indore Diner');
    insertUser.run('usr-rest-sarafa', 'Meera Maheshwari', 'meera@sarafaheritage.sample.in', UserRole.RESTAURANT_OWNER, 'rest-sarafa', 'Restaurant · Sarafa Heritage Kitchen');
    insertUser.run('usr-rest-chappan', 'Rohan Patidar', 'rohan@chappanspice.sample.in', UserRole.RESTAURANT_OWNER, 'rest-chappan', 'Restaurant · Chappan Spice House');
    insertUser.run('usr-reviewer-1', 'Priya Deshmukh', 'priya.reviewer@sample.foodcompare.in', UserRole.EVIDENCE_REVIEWER, null, 'Reviewer · Evidence Verification');
    insertUser.run('usr-admin-1', 'Vikram Tiwari', 'vikram.legal@sample.foodcompare.in', UserRole.LEGAL_ADMIN, null, 'Legal & Admin · Governance');

    // Restaurants
    const insertRest = db.prepare(`
      INSERT INTO restaurants(id, name, cuisine, is_sponsored, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    insertRest.run('rest-sarafa', 'Sarafa Heritage Kitchen', 'Indori Street & Royal Thali', 0, isoOffset(-720));
    insertRest.run('rest-chappan', 'Chappan Spice House', 'North Indian & Chaat', 0, isoOffset(-720));
    insertRest.run('rest-malwa', 'Malwa Courtyard', 'Malwa Classics & Beverages', 0, isoOffset(-720));
    insertRest.run('rest-narmada', 'Narmada Bhojanalaya', 'Traditional Thali & Sabzi', 1, isoOffset(-720));

    // Locations in Indore, Madhya Pradesh
    const insertLoc = db.prepare(`
      INSERT INTO restaurant_locations(id, restaurant_id, locality, city, delivery_zone, direct_order_url, direct_order_channel_label, is_active)
      VALUES (?, ?, ?, 'Indore', ?, ?, ?, 1)
    `);
    insertLoc.run('loc-sarafa-vn', 'rest-sarafa', 'Vijay Nagar (Scheme 54)', 'Indore-North-VN', 'https://wa.me/919826000101?text=Direct%20Order%20Sarafa%20VijayNagar', 'WhatsApp Direct Ordering', );
    insertLoc.run('loc-sarafa-rj', 'rest-sarafa', 'Rajwada & Sarafa Bazaar', 'Indore-Central-RJ', 'https://order.sarafaheritage.example.com/rajwada', 'Restaurant Direct Web Menu');
    insertLoc.run('loc-chappan-np', 'rest-chappan', 'New Palasia', 'Indore-Central-NP', 'tel:+917314001202', 'Direct Phone Order');
    insertLoc.run('loc-chappan-ab', 'rest-chappan', 'AB Road (LIG Square)', 'Indore-Central-AB', 'https://wa.me/919826000202?text=Direct%20Order%20Chappan%20ABRoad', 'WhatsApp Direct Ordering');
    insertLoc.run('loc-malwa-bk', 'rest-malwa', 'Bhawarkua Main Road', 'Indore-South-BK', 'https://order.malwacourtyard.example.com/bhawarkua', 'Restaurant Direct Web Menu');
    insertLoc.run('loc-malwa-vn', 'rest-malwa', 'Vijay Nagar (Scheme 54)', 'Indore-North-VN', 'https://wa.me/919826000303?text=Direct%20Order%20Malwa%20VN', 'WhatsApp Direct Ordering');
    insertLoc.run('loc-narmada-np', 'rest-narmada', 'New Palasia', 'Indore-Central-NP', 'https://order.narmadabhoj.example.com/palasia', 'Restaurant Direct Web Menu');

    // Dishes
    const insertDish = db.prepare(`INSERT INTO dishes(id, name, category, description) VALUES (?, ?, ?, ?)`);
    insertDish.run('dish-poha-jalebi', 'Indori Poha & Kesar Jalebi Platter', 'Breakfast', 'Steamed Indori poha with Ratlami sev, jeeravan, and hot kesar jalebi.');
    insertDish.run('dish-dal-bafla', 'Dal Bafla Royal Thali', 'Malwa Thali', 'Ghee-dipped baked bafla served with spiced tuvar dal, kadhi, churma, and chutney.');
    insertDish.run('dish-paneer-tikka', 'Paneer Tikka Masala Bowl', 'Main Course', 'Char-grilled cottage cheese cubes simmered in smoky tomato-onion gravy.');
    insertDish.run('dish-chole-bhature', 'Classic Chole Bhature', 'North Indian', 'Spiced Amritsari chickpeas with two fluffy bhature and pickled onions.');
    insertDish.run('dish-bhutte-kees', 'Bhutte Ka Kees & Sev Bowl', 'Indori Specialty', 'Grated tender corn slow-cooked in milk, mustard temper, and Indori spices.');
    insertDish.run('dish-cold-coffee', 'Special Kesar Cold Coffee', 'Beverages', 'Chilled thick cafe-style coffee finished with saffron cream.');
    insertDish.run('dish-sev-tamatar', 'Indori Sev Tamatar Combo', 'Main Course', 'Tangy tomato curry topped with crisp Ratlami sev and four tawa phulkas.');
    insertDish.run('dish-garadu', 'Garadu Chaat Special', 'Street Classic', 'Crisp fried yam tossed in tangy Indori jeeravan and fresh lime.');
    insertDish.run('dish-sabudana', 'Malwa Sabudana Khichdi', 'Breakfast', 'Steamed tapioca pearls with roasted peanuts, pomegranate, and mild spice.');

    // Menu Items
    const insertMenu = db.prepare(`
      INSERT INTO menu_items(id, restaurant_id, location_id, dish_id, portion_descriptor, is_veg)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    insertMenu.run('mi-sarafa-poha', 'rest-sarafa', 'loc-sarafa-vn', 'dish-poha-jalebi', '2 Plates (400g total)', );
    insertMenu.run('mi-sarafa-bafla', 'rest-sarafa', 'loc-sarafa-rj', 'dish-dal-bafla', '1 Full Thali (650g)');
    insertMenu.run('mi-sarafa-garadu', 'rest-sarafa', 'loc-sarafa-vn', 'dish-garadu', '1 Plate (200g)');
    insertMenu.run('mi-chappan-paneer', 'rest-chappan', 'loc-chappan-np', 'dish-paneer-tikka', '1 Bowl (350g)');
    insertMenu.run('mi-chappan-chole', 'rest-chappan', 'loc-chappan-ab', 'dish-chole-bhature', '2 Bhature + 250g Chole');
    insertMenu.run('mi-chappan-sabudana', 'rest-chappan', 'loc-chappan-np', 'dish-sabudana', '1 Bowl (300g)');
    insertMenu.run('mi-malwa-kees', 'rest-malwa', 'loc-malwa-bk', 'dish-bhutte-kees', '1 Bowl (250g)');
    insertMenu.run('mi-malwa-coffee', 'rest-malwa', 'loc-malwa-vn', 'dish-cold-coffee', '1 Bottle (350ml)');
    insertMenu.run('mi-narmada-sev', 'rest-narmada', 'loc-narmada-np', 'dish-sev-tamatar', '1 Full Combo (450g)');

    // Providers (Strict DENY-by-default; only explicitly approved SAMPLE profiles enabled)
    const insertProv = db.prepare(`
      INSERT INTO providers(id, name, adapter_key, adapter_enabled, registry_status, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertProv.run('prov-partner-a', 'Partner Delivery Feed A (Sample)', 'AuthorisedProviderApiAdapter', 1, ProviderRegistryStatus.APPROVED, isoOffset(-480));
    insertProv.run('prov-partner-b', 'Licensed Channel Feed B (Sample)', 'LicensedDataAdapter', 1, ProviderRegistryStatus.APPROVED, isoOffset(-480));
    insertProv.run('prov-unapproved-c', 'Unapproved Aggregator C (Sample)', 'AuthorisedProviderApiAdapter', 0, ProviderRegistryStatus.NOT_REVIEWED, isoOffset(-480));
    insertProv.run('prov-receipt-d', 'Permitted Receipt Channel D (Sample)', 'PermittedReceiptReviewAdapter', 1, ProviderRegistryStatus.APPROVED, isoOffset(-480));

    // Provider Terms Profiles
    const insertTerms = db.prepare(`
      INSERT INTO provider_terms_profiles(
        id, provider_id, agreement_reference, allowed_collection_methods,
        allowed_storage, allowed_display, allowed_comparison, allowed_aggregation, allowed_caching,
        attribution_required, retention_limit_days, geographic_scope,
        effective_from, effective_to, legal_review_status, approved_by, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertTerms.run(
      'ptp-partner-a', 'prov-partner-a', 'SAMPLE-AGR-2026-IND-01', JSON.stringify(['AUTHORISED_API']),
      1, 1, 1, 0, 1,
      1, 30, 'Indore, Madhya Pradesh',
      isoOffset(-240), isoOffset(720), 'APPROVED', 'usr-admin-1', 'ACTIVE'
    );
    // Partner B allows comparison & storage, but allowed_display = 0 (proves FR-121 UI name omission while retaining internal audit ID!)
    insertTerms.run(
      'ptp-partner-b', 'prov-partner-b', 'SAMPLE-LIC-2026-IND-02', JSON.stringify(['LICENSED_DATA']),
      1, 0, 1, 0, 1,
      0, 14, 'Indore, Madhya Pradesh',
      isoOffset(-240), isoOffset(720), 'APPROVED', 'usr-admin-1', 'ACTIVE'
    );
    // Unapproved Aggregator C: all permissions default DENY (0)
    insertTerms.run(
      'ptp-unapproved-c', 'prov-unapproved-c', 'PENDING-REVIEW-NONE', JSON.stringify([]),
      0, 0, 0, 0, 0,
      1, 0, 'Indore, Madhya Pradesh',
      isoOffset(-240), isoOffset(-24), 'NOT_REVIEWED', null, 'INACTIVE'
    );
    // Receipt Channel D: permitted user receipt review
    insertTerms.run(
      'ptp-receipt-d', 'prov-receipt-d', 'SAMPLE-RECEIPT-POLICY-2026', JSON.stringify(['PERMITTED_RECEIPT']),
      1, 0, 1, 0, 0,
      0, 7, 'Indore, Madhya Pradesh',
      isoOffset(-240), isoOffset(720), 'APPROVED', 'usr-admin-1', 'ACTIVE'
    );

    // Data Sources (All SAMPLE)
    const insertSource = db.prepare(`
      INSERT INTO data_sources(id, name, source_class, evidence_source_type, provider_id, max_age_minutes, is_sample)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    insertSource.run('src-direct-portal', 'Restaurant Direct Portal (SAMPLE)', SourceClass.RESTAURANT_AUTHORISED_DIRECT, EvidenceSourceType.RESTAURANT_ATTESTATION, null, 10080);
    insertSource.run('src-partner-a', 'Partner Delivery Feed A API (SAMPLE)', SourceClass.AUTHORISED_THIRD_PARTY, EvidenceSourceType.AUTHORISED_API, 'prov-partner-a', 1440);
    insertSource.run('src-partner-b', 'Licensed Channel Feed B (SAMPLE)', SourceClass.AUTHORISED_THIRD_PARTY, EvidenceSourceType.LICENSED_DATA, 'prov-partner-b', 1440);
    insertSource.run('src-unapproved-c', 'Unapproved Aggregator C (SAMPLE)', SourceClass.AUTHORISED_THIRD_PARTY, EvidenceSourceType.AUTHORISED_API, 'prov-unapproved-c', 720);
    insertSource.run('src-receipt-d', 'Verified Receipt Review (SAMPLE)', SourceClass.INDEPENDENTLY_VERIFIED_EVIDENCE, EvidenceSourceType.PERMITTED_RECEIPT, 'prov-receipt-d', 720);

    // Restaurant Price Authorisations (FR-115)
    const insertAuth = db.prepare(`
      INSERT INTO restaurant_price_authorisations(
        id, restaurant_id, location_id, grantor_name, grantor_role, grantor_contact_reference,
        authorisation_scope, permitted_channels, permitted_content, permitted_actions,
        effective_from, effective_to, evidence_document_ref, status,
        granted_at, withdrawn_at, withdrawal_reason, created_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const allChannels = JSON.stringify([ChannelType.DINE_IN, ChannelType.PICKUP, ChannelType.DIRECT_DELIVERY, ChannelType.THIRD_PARTY_DELIVERY]);
    const allContent = JSON.stringify(['MENU_ITEMS', 'PRICES', 'PROMOTIONS', 'EXTERNAL_ORDER_LINKS']);
    const allActions = JSON.stringify(['DISPLAY', 'STORE', 'VERIFIED_COMPARISON', 'EXTERNAL_REDIRECT']);

    insertAuth.run('auth-sarafa-vn', 'rest-sarafa', 'loc-sarafa-vn', 'Meera Maheshwari', 'Managing Partner', 'meera@sarafaheritage.sample.in', 'Full direct menu, channel pricing, verified comparison & WhatsApp link display', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-101.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-rest-sarafa', isoOffset(-168));
    insertAuth.run('auth-sarafa-rj', 'rest-sarafa', 'loc-sarafa-rj', 'Meera Maheshwari', 'Managing Partner', 'meera@sarafaheritage.sample.in', 'Full direct menu, channel pricing, verified comparison & web menu link', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-102.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-rest-sarafa', isoOffset(-168));
    insertAuth.run('auth-chappan-np', 'rest-chappan', 'loc-chappan-np', 'Rohan Patidar', 'Owner', 'rohan@chappanspice.sample.in', 'Pickup, direct delivery pricing & verified comparison', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-201.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-rest-chappan', isoOffset(-168));
    insertAuth.run('auth-chappan-ab', 'rest-chappan', 'loc-chappan-ab', 'Rohan Patidar', 'Owner', 'rohan@chappanspice.sample.in', 'Direct delivery pricing & verified comparison', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-202.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-rest-chappan', isoOffset(-168));
    insertAuth.run('auth-malwa-bk', 'rest-malwa', 'loc-malwa-bk', 'Sanjay Verma', 'General Manager', 'sanjay@malwacourtyard.sample.in', 'Direct delivery pricing & verified comparison', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-301.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-admin-1', isoOffset(-168));
    insertAuth.run('auth-malwa-vn', 'rest-malwa', 'loc-malwa-vn', 'Sanjay Verma', 'General Manager', 'sanjay@malwacourtyard.sample.in', 'Direct delivery pricing & verified comparison', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-302.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-admin-1', isoOffset(-168));
    insertAuth.run('auth-narmada-np', 'rest-narmada', 'loc-narmada-np', 'Kavita Joshi', 'Proprietor', 'kavita@narmadabhoj.sample.in', 'Direct delivery pricing & labelled sponsored placement', allChannels, allContent, allActions, isoOffset(-168), isoOffset(2160), 'DOC-AUTH-IND-401.pdf', AuthorisationStatus.ACTIVE, isoOffset(-168), null, null, 'usr-admin-1', isoOffset(-168));

    // Consent Records (FR-124)
    const insertConsent = db.prepare(`
      INSERT INTO consent_records(id, subject_type, subject_id, purpose, data_categories, legal_basis, consent_text_version, granted_at, withdrawn_at, retention_until)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertConsent.run('cons-1', 'USER', 'usr-customer-1', 'PRICE_VERIFICATION_EVIDENCE', JSON.stringify(['ORDER_LINE_ITEMS', 'PRICE_FEES_ONLY']), 'EXPLICIT_USER_CONSENT', 'v1.1-indore-2026', isoOffset(-3), null, isoOffset(168));
    insertConsent.run('cons-2', 'USER', 'usr-customer-1', 'PRICE_VERIFICATION_EVIDENCE', JSON.stringify(['ORDER_LINE_ITEMS', 'PRICE_FEES_ONLY']), 'EXPLICIT_USER_CONSENT', 'v1.1-indore-2026', isoOffset(-1), null, isoOffset(168));

    // Price Evidence Records (Verified + Pending User Receipts)
    const insertEv = db.prepare(`
      INSERT INTO price_evidence(
        id, source_id, source_type, provider_id, evidence_ref, raw_evidence_purged,
        captured_at, observed_location_id, observed_channel, menu_item_id,
        quantity, portion_descriptor, subtotal_paise, fee_breakdown_json, total_paise,
        currency, consent_record_id, reviewer_id, verification_method, verification_status,
        verified_at, expires_at, redaction_status, permitted_use_status, rejection_reason, submitted_by, is_sample
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    insertEv.run('ev-poha-comp', 'src-partner-a', EvidenceSourceType.AUTHORISED_API, 'prov-partner-a', 'SAMPLE-API-SNAP-9001', 0, isoOffset(-2), 'loc-sarafa-vn', ChannelType.THIRD_PARTY_DELIVERY, 'mi-sarafa-poha', 1, '2 Plates (400g total)', 15500, JSON.stringify({ basePricePaise: 15500, discountPaise: 0, taxPaise: 775, packagingFeePaise: 1500, deliveryFeePaise: 3000, platformFeePaise: 1025, serviceFeePaise: 0, otherMandatoryFeePaise: 0, minimumOrderShortfallPaise: 0 }), 21800, null, 'usr-reviewer-1', 'AUTHORISED_API_SCHEMA_CHECK', VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(22), 'REVIEWER_VERIFIED', 'ALLOWED', null, 'usr-reviewer-1');

    insertEv.run('ev-bafla-comp', 'src-partner-b', EvidenceSourceType.LICENSED_DATA, 'prov-partner-b', 'SAMPLE-LIC-FEED-9002', 0, isoOffset(-3), 'loc-sarafa-rj', ChannelType.THIRD_PARTY_DELIVERY, 'mi-sarafa-bafla', 1, '1 Full Thali (650g)', 28000, JSON.stringify({ basePricePaise: 28000, discountPaise: 2000, taxPaise: 1300, packagingFeePaise: 2000, deliveryFeePaise: 2600, platformFeePaise: 1000, serviceFeePaise: 0, otherMandatoryFeePaise: 0, minimumOrderShortfallPaise: 0 }), 32900, null, 'usr-reviewer-1', 'LICENSED_FEED_VERIFICATION', VerificationStatus.VERIFIED, isoOffset(-3), isoOffset(21), 'REVIEWER_VERIFIED', 'ALLOWED', null, 'usr-reviewer-1');

    insertEv.run('ev-paneer-comp', 'src-partner-a', EvidenceSourceType.AUTHORISED_API, 'prov-partner-a', 'SAMPLE-API-SNAP-9003', 0, isoOffset(-1), 'loc-chappan-np', ChannelType.PICKUP, 'mi-chappan-paneer', 1, '1 Bowl (350g)', 28000, JSON.stringify({ basePricePaise: 28000, discountPaise: 2000, taxPaise: 1300, packagingFeePaise: 1200, deliveryFeePaise: 0, platformFeePaise: 0, serviceFeePaise: 0, otherMandatoryFeePaise: 0, minimumOrderShortfallPaise: 0 }), 28500, null, 'usr-reviewer-1', 'AUTHORISED_API_SCHEMA_CHECK', VerificationStatus.VERIFIED, isoOffset(-1), isoOffset(23), 'REVIEWER_VERIFIED', 'ALLOWED', null, 'usr-reviewer-1');

    // Pending user receipt submissions for Flow C Reviewer Queue
    insertEv.run(
      'ev-pending-1', 'src-receipt-d', EvidenceSourceType.PERMITTED_RECEIPT, 'prov-receipt-d', 'SAMPLE-REDACTED-RECEIPT-7741', 0,
      isoOffset(-2), 'loc-sarafa-vn', ChannelType.THIRD_PARTY_DELIVERY, 'mi-sarafa-poha',
      1, '2 Plates (400g total)', 16000,
      JSON.stringify({ basePricePaise: 16000, discountPaise: 0, taxPaise: 800, packagingFeePaise: 1500, deliveryFeePaise: 3200, platformFeePaise: 1000, serviceFeePaise: 0, otherMandatoryFeePaise: 0, minimumOrderShortfallPaise: 0 }),
      22500, 'cons-1', null, null, VerificationStatus.PENDING_REVIEW, null, isoOffset(18),
      'USER_CONFIRMED', 'PENDING_CHECK', null, 'usr-customer-1'
    );

    insertEv.run(
      'ev-pending-2', 'src-receipt-d', EvidenceSourceType.PERMITTED_RECEIPT, 'prov-receipt-d', 'SAMPLE-REDACTED-RECEIPT-7742', 0,
      isoOffset(-1), 'loc-chappan-ab', ChannelType.THIRD_PARTY_DELIVERY, 'mi-chappan-chole',
      1, '2 Bhature + 250g Chole', 17000,
      JSON.stringify({ basePricePaise: 17000, discountPaise: 0, taxPaise: 850, packagingFeePaise: 1500, deliveryFeePaise: 2500, platformFeePaise: 850, serviceFeePaise: 0, otherMandatoryFeePaise: 0, minimumOrderShortfallPaise: 0 }),
      22700, 'cons-2', null, null, VerificationStatus.PENDING_REVIEW, null, isoOffset(20),
      'USER_CONFIRMED', 'PENDING_CHECK', null, 'usr-customer-1'
    );

    // Channel Prices (All integer paise; NULL for unknown mandatory fees)
    const insertPrice = db.prepare(`
      INSERT INTO channel_prices(
        id, restaurant_id, location_id, menu_item_id, channel_type, provider_id, currency,
        base_price_paise, discount_paise, tax_paise, packaging_fee_paise, delivery_fee_paise,
        platform_fee_paise, service_fee_paise, other_mandatory_fee_paise, minimum_order_shortfall_paise, final_total_paise,
        quantity, portion_descriptor, availability_status, eligibility_context, basket_min_paise,
        source_id, evidence_id, verification_status, observed_at, valid_from, valid_until, last_checked_at,
        terms_profile_id, authorisation_id, status, is_sample
      ) VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1)
    `);

    // 1. Poha & Jalebi — VERIFIED_SAVING (₹165 direct vs ₹218 Partner A -> Save ₹53 / 24.3%)
    insertPrice.run('cp-poha-direct', 'rest-sarafa', 'loc-sarafa-vn', 'mi-sarafa-poha', ChannelType.DIRECT_DELIVERY, null, 13000, 0, 650, 1000, 1850, 0, 0, 0, 0, 16500, 1, '2 Plates (400g total)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-4), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-sarafa-vn');
    insertPrice.run('cp-poha-comp', 'rest-sarafa', 'loc-sarafa-vn', 'mi-sarafa-poha', ChannelType.THIRD_PARTY_DELIVERY, 'prov-partner-a', 15500, 0, 775, 1500, 3000, 1025, 0, 0, 0, 21800, 1, '2 Plates (400g total)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-a', 'ev-poha-comp', VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(-24), isoOffset(22), isoOffset(-2), 'ptp-partner-a', null);

    // Also add an independent PICKUP price for Poha to demonstrate FR-114 channel independence (never inherited!)
    insertPrice.run('cp-poha-pickup', 'rest-sarafa', 'loc-sarafa-vn', 'mi-sarafa-poha', ChannelType.PICKUP, null, 12500, 0, 625, 800, 0, 0, 0, 0, 0, 13925, 1, '2 Plates (400g total)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-4), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-sarafa-vn');

    // 2. Dal Bafla Royal Thali — VERIFIED_SAVING with Partner B (allowed_display = 0 -> UI omits competitor brand name per FR-121!)
    insertPrice.run('cp-bafla-direct', 'rest-sarafa', 'loc-sarafa-rj', 'mi-sarafa-bafla', ChannelType.DIRECT_DELIVERY, null, 24000, 0, 1200, 1300, 1000, 0, 0, 0, 0, 27500, 1, '1 Full Thali (650g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-5), isoOffset(-24), isoOffset(168), isoOffset(-2), null, 'auth-sarafa-rj');
    insertPrice.run('cp-bafla-comp', 'rest-sarafa', 'loc-sarafa-rj', 'mi-sarafa-bafla', ChannelType.THIRD_PARTY_DELIVERY, 'prov-partner-b', 28000, 2000, 1300, 2000, 2600, 1000, 0, 0, 0, 32900, 1, '1 Full Thali (650g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-b', 'ev-bafla-comp', VerificationStatus.VERIFIED, isoOffset(-3), isoOffset(-24), isoOffset(21), isoOffset(-3), 'ptp-partner-b', null);

    // 3. Paneer Tikka Masala — VERIFIED_NO_SAVING (Pickup ₹295 direct vs ₹285 comparator)
    insertPrice.run('cp-paneer-direct', 'rest-chappan', 'loc-chappan-np', 'mi-chappan-paneer', ChannelType.PICKUP, null, 27000, 0, 1350, 1150, 0, 0, 0, 0, 0, 29500, 1, '1 Bowl (350g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-chappan-np');
    insertPrice.run('cp-paneer-comp', 'rest-chappan', 'loc-chappan-np', 'mi-chappan-paneer', ChannelType.PICKUP, 'prov-partner-a', 28000, 2000, 1300, 1200, 0, 0, 0, 0, 0, 28500, 1, '1 Bowl (350g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-a', 'ev-paneer-comp', VerificationStatus.VERIFIED, isoOffset(-1), isoOffset(-24), isoOffset(23), isoOffset(-1), 'ptp-partner-a', null);

    // 4. Chole Bhature — UNKNOWN_CHARGES (comparator platform_fee_paise is NULL!)
    insertPrice.run('cp-chole-direct', 'rest-chappan', 'loc-chappan-ab', 'mi-chappan-chole', ChannelType.DIRECT_DELIVERY, null, 15000, 0, 750, 950, 1500, 0, 0, 0, 0, 18200, 1, '2 Bhature + 250g Chole', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-3), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-chappan-ab');
    insertPrice.run('cp-chole-comp', 'rest-chappan', 'loc-chappan-ab', 'mi-chappan-chole', ChannelType.THIRD_PARTY_DELIVERY, 'prov-partner-a', 17500, 0, 875, 1500, 2500, null, 0, 0, 0, null, 1, '2 Bhature + 250g Chole', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-a', null, VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(-24), isoOffset(22), isoOffset(-2), 'ptp-partner-a', null);

    // 5. Bhutte Ka Kees — STALE_OR_EXPIRED (comparator valid_until was 6h ago)
    insertPrice.run('cp-kees-direct', 'rest-malwa', 'loc-malwa-bk', 'mi-malwa-kees', ChannelType.DIRECT_DELIVERY, null, 11000, 0, 550, 850, 1600, 0, 0, 0, 0, 14000, 1, '1 Bowl (250g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-4), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-malwa-bk');
    insertPrice.run('cp-kees-comp', 'rest-malwa', 'loc-malwa-bk', 'mi-malwa-kees', ChannelType.THIRD_PARTY_DELIVERY, 'prov-partner-a', 13500, 0, 675, 1200, 2800, 825, 0, 0, 0, 19000, 1, '1 Bowl (250g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-a', null, VerificationStatus.VERIFIED, isoOffset(-36), isoOffset(-48), isoOffset(-6), isoOffset(-36), 'ptp-partner-a', null);

    // 6. Cold Coffee — PERMISSION_BLOCKED (Unapproved Aggregator C has NOT_REVIEWED / disabled adapter)
    insertPrice.run('cp-coffee-direct', 'rest-malwa', 'loc-malwa-vn', 'mi-malwa-coffee', ChannelType.DIRECT_DELIVERY, null, 14000, 0, 700, 800, 1500, 0, 0, 0, 0, 17000, 1, '1 Bottle (350ml)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-malwa-vn');
    insertPrice.run('cp-coffee-comp', 'rest-malwa', 'loc-malwa-vn', 'mi-malwa-coffee', ChannelType.THIRD_PARTY_DELIVERY, 'prov-unapproved-c', 17500, 0, 875, 1000, 2625, 1000, 0, 0, 0, 23000, 1, '1 Bottle (350ml)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-unapproved-c', null, VerificationStatus.PERMISSION_BLOCKED, isoOffset(-1), isoOffset(-24), isoOffset(24), isoOffset(-1), 'ptp-unapproved-c', null);

    // 7. Indori Sev Tamatar Combo (Sponsored restaurant) — NOT_COMPARABLE (approximate match + portion mismatch)
    insertPrice.run('cp-sev-direct', 'rest-narmada', 'loc-narmada-np', 'mi-narmada-sev', ChannelType.DIRECT_DELIVERY, null, 20000, 0, 1000, 1000, 1500, 0, 0, 0, 0, 23500, 1, '1 Full Combo (450g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-3), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-narmada-np');
    insertPrice.run('cp-sev-comp', 'rest-narmada', 'loc-narmada-np', 'mi-narmada-sev', ChannelType.THIRD_PARTY_DELIVERY, 'prov-partner-a', 21000, 0, 1050, 1200, 2500, 950, 0, 0, 0, 26700, 1, '1 Mini Bowl (300g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-a', null, VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(-24), isoOffset(22), isoOffset(-2), 'ptp-partner-a', null);

    // 8. Garadu Chaat Special (Dine-in) — INSUFFICIENT_EVIDENCE (Direct dine-in only, no comparator)
    insertPrice.run('cp-garadu-direct', 'rest-sarafa', 'loc-sarafa-vn', 'mi-sarafa-garadu', ChannelType.DINE_IN, null, 11429, 0, 571, 0, 0, 0, 0, 0, 0, 12000, 1, '1 Plate (200g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-3), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-sarafa-vn');

    // 9. Sabudana Khichdi — DISPUTED comparator (active OPEN dispute suppresses savings claim!)
    insertPrice.run('cp-sabudana-direct', 'rest-chappan', 'loc-chappan-np', 'mi-chappan-sabudana', ChannelType.DIRECT_DELIVERY, null, 9500, 0, 475, 725, 1300, 0, 0, 0, 0, 12000, 1, '1 Bowl (300g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-direct-portal', null, VerificationStatus.VERIFIED, isoOffset(-2), isoOffset(-24), isoOffset(168), isoOffset(-1), null, 'auth-chappan-np');
    insertPrice.run('cp-sabudana-comp', 'rest-chappan', 'loc-chappan-np', 'mi-chappan-sabudana', ChannelType.THIRD_PARTY_DELIVERY, 'prov-partner-a', 12000, 0, 600, 1200, 2500, 700, 0, 0, 0, 17000, 1, '1 Bowl (300g)', 'AVAILABLE', EligibilityContext.STANDARD_GUEST, 0, 'src-partner-a', null, VerificationStatus.DISPUTED, isoOffset(-2), isoOffset(-24), isoOffset(22), isoOffset(-2), 'ptp-partner-a', null);

    // Dish Matches
    const insertMatch = db.prepare(`
      INSERT INTO dish_matches(id, direct_menu_item_id, comparator_channel_price_id, match_confidence, portion_normalised, normalisation_note)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertMatch.run('dm-poha', 'mi-sarafa-poha', 'cp-poha-comp', MatchConfidence.EXACT, 0, null);
    insertMatch.run('dm-bafla', 'mi-sarafa-bafla', 'cp-bafla-comp', MatchConfidence.HIGH_CONFIDENCE, 0, null);
    insertMatch.run('dm-paneer', 'mi-chappan-paneer', 'cp-paneer-comp', MatchConfidence.EXACT, 0, null);
    insertMatch.run('dm-chole', 'mi-chappan-chole', 'cp-chole-comp', MatchConfidence.EXACT, 0, null);
    insertMatch.run('dm-kees', 'mi-malwa-kees', 'cp-kees-comp', MatchConfidence.EXACT, 0, null);
    insertMatch.run('dm-coffee', 'mi-malwa-coffee', 'cp-coffee-comp', MatchConfidence.EXACT, 0, null);
    insertMatch.run('dm-sev', 'mi-narmada-sev', 'cp-sev-comp', MatchConfidence.APPROXIMATE, 0, 'Portion size differs: 450g full combo vs 300g mini bowl');
    insertMatch.run('dm-sabudana', 'mi-chappan-sabudana', 'cp-sabudana-comp', MatchConfidence.EXACT, 0, null);

    // Seed Price Comparisons (will be deterministically recomputed by SavingsClaimService on boot & mutations)
    const insertComp = db.prepare(`
      INSERT INTO price_comparisons(
        id, direct_channel_price_id, comparator_channel_price_id, dish_match_id,
        comparison_status, comparability_result, direct_total_paise, comparator_total_paise,
        saving_paise, saving_percent_basis_points, comparison_location, eligibility_context,
        basket_context, calculated_at, evidence_valid_until, disclosure_snapshot, published_status, manual_suppressed, suppression_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'PUBLISHED', 0, NULL)
    `);
    insertComp.run('cmp-poha-del', 'cp-poha-direct', 'cp-poha-comp', 'dm-poha', 'VERIFIED_SAVING', 'COMPARABLE', 16500, 21800, 5300, 2431, 'Vijay Nagar (Scheme 54), Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(22));
    insertComp.run('cmp-poha-pick', 'cp-poha-pickup', null, null, 'INSUFFICIENT_EVIDENCE', 'NO_COMPARATOR', 13925, null, null, null, 'Vijay Nagar (Scheme 54), Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(168));
    insertComp.run('cmp-bafla-del', 'cp-bafla-direct', 'cp-bafla-comp', 'dm-bafla', 'VERIFIED_SAVING', 'COMPARABLE', 27500, 32900, 5400, 1641, 'Rajwada & Sarafa Bazaar, Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(21));
    insertComp.run('cmp-paneer-pick', 'cp-paneer-direct', 'cp-paneer-comp', 'dm-paneer', 'VERIFIED_NO_SAVING', 'COMPARABLE', 29500, 28500, -1000, -351, 'New Palasia, Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(23));
    insertComp.run('cmp-chole-del', 'cp-chole-direct', 'cp-chole-comp', 'dm-chole', 'UNKNOWN_CHARGES', 'UNKNOWN_MANDATORY_FEE', 18200, null, null, null, 'AB Road (LIG Square), Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(22));
    insertComp.run('cmp-kees-del', 'cp-kees-direct', 'cp-kees-comp', 'dm-kees', 'STALE_OR_EXPIRED', 'EXPIRED_EVIDENCE', 14000, 19000, null, null, 'Bhawarkua Main Road, Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(-6));
    insertComp.run('cmp-coffee-del', 'cp-coffee-direct', 'cp-coffee-comp', 'dm-coffee', 'PERMISSION_BLOCKED', 'PROVIDER_DENIED', 17000, null, null, null, 'Vijay Nagar (Scheme 54), Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(24));
    insertComp.run('cmp-sev-del', 'cp-sev-direct', 'cp-sev-comp', 'dm-sev', 'NOT_COMPARABLE', 'PORTION_AND_MATCH_MISMATCH', 23500, 26700, null, null, 'New Palasia, Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(22));
    insertComp.run('cmp-garadu-dine', 'cp-garadu-direct', null, null, 'INSUFFICIENT_EVIDENCE', 'NO_COMPARATOR', 12000, null, null, null, 'Vijay Nagar (Scheme 54), Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(168));
    insertComp.run('cmp-sabudana-del', 'cp-sabudana-direct', 'cp-sabudana-comp', 'dm-sabudana', 'INSUFFICIENT_EVIDENCE', 'DISPUTED', 12000, 17000, null, null, 'New Palasia, Indore', EligibilityContext.STANDARD_GUEST, 'qty=1', isoOffset(-1), isoOffset(22));

    // Active Price Dispute on Sabudana Khichdi (FR-125)
    db.prepare(`
      INSERT INTO price_disputes(id, comparison_id, channel_price_id, submitted_by, dispute_type, reason, evidence_ref, status, assigned_reviewer, resolution, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'disp-1', 'cmp-sabudana-del', 'cp-sabudana-comp', 'usr-rest-chappan',
      'INACCURATE_PRICE', 'Comparator base price reflects festival surge menu that is no longer active at New Palasia outlet.',
      'DOC-DISPUTE-CHAPPAN-01', DisputeStatus.OPEN, 'usr-reviewer-1', null, isoOffset(-1), null
    );

    // Seed Food Memory Bookmark (P3: explicitly not a purchase)
    db.prepare(`
      INSERT INTO food_memory(id, user_id, comparison_id, note, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('fm-1', 'usr-customer-1', 'cmp-poha-del', 'Sunday breakfast plan — compare Vijay Nagar direct WhatsApp total before ordering.', isoOffset(-5));

    // Initial Audit Logs (FR-126)
    const insertAudit = db.prepare(`
      INSERT INTO audit_logs(id, actor_id, actor_name, actor_role, action, entity_type, entity_id, summary, previous_snapshot, new_snapshot, disclosure_snapshot, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertAudit.run('aud-1', 'usr-admin-1', 'Vikram Tiwari', UserRole.LEGAL_ADMIN, 'APPROVE_PROVIDER_TERMS', 'ProviderTermsProfile', 'ptp-partner-a', 'Approved SAMPLE ProviderTermsProfile for Partner Delivery Feed A (Indore, MP).', null, JSON.stringify({ allowedDisplay: true, allowedComparison: true }), null, isoOffset(-240));
    insertAudit.run('aud-2', 'usr-admin-1', 'Vikram Tiwari', UserRole.LEGAL_ADMIN, 'APPROVE_PROVIDER_TERMS', 'ProviderTermsProfile', 'ptp-partner-b', 'Approved SAMPLE ProviderTermsProfile for Licensed Channel Feed B with brand display omitted (allowed_display=false).', null, JSON.stringify({ allowedDisplay: false, allowedComparison: true }), null, isoOffset(-240));
    insertAudit.run('aud-3', 'usr-rest-sarafa', 'Meera Maheshwari', UserRole.RESTAURANT_OWNER, 'GRANT_AUTHORISATION', 'RestaurantPriceAuthorisation', 'auth-sarafa-vn', 'Granted publishing & comparison authorisation for Sarafa Heritage Kitchen — Vijay Nagar.', null, JSON.stringify({ status: 'ACTIVE', channels: ['DINE_IN', 'PICKUP', 'DIRECT_DELIVERY', 'THIRD_PARTY_DELIVERY'] }), null, isoOffset(-168));
    insertAudit.run('aud-4', 'usr-rest-chappan', 'Rohan Patidar', UserRole.RESTAURANT_OWNER, 'CREATE_DISPUTE', 'PriceDispute', 'disp-1', 'Disputed comparator price for Malwa Sabudana Khichdi; savings claim automatically suppressed pending review.', null, JSON.stringify({ disputeType: 'INACCURATE_PRICE', status: 'OPEN' }), null, isoOffset(-1));
  });

  tx();
}
