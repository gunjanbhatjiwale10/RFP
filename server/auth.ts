import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import { SessionUser, UserRole } from '../src/shared/types.ts';

const SIGNING_SECRET = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
  ? process.env.SESSION_SECRET
  : crypto.randomBytes(32).toString('hex');

interface TokenPayload {
  uid: string;
  role: UserRole;
  exp: number;
}

export function issueSessionToken(user: SessionUser): string {
  const payload: TokenPayload = {
    uid: user.id,
    role: user.role,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.uid || !parsed.role || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getUserById(db: Database.Database, userId: string): SessionUser | null {
  const row = db.prepare(`
    SELECT id, name, email, role, owned_restaurant_id, persona_label
    FROM users WHERE id = ?
  `).get(userId) as {
    id: string;
    name: string;
    email: string;
    role: UserRole;
    owned_restaurant_id: string | null;
    persona_label: string;
  } | undefined;

  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    ownedRestaurantId: row.owned_restaurant_id,
    personaLabel: row.persona_label,
  };
}

export interface AuthenticatedRequest extends Request {
  sessionUser?: SessionUser;
}

export function attachOptionalUser(db: Database.Database) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const verified = verifySessionToken(token);
      if (verified) {
        const user = getUserById(db, verified.uid);
        if (user) {
          req.sessionUser = user;
        }
      }
    }
    next();
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.sessionUser) {
      res.status(401).json({ error: 'Authentication required. Select a session persona to continue.' });
      return;
    }
    if (!allowedRoles.includes(req.sessionUser.role)) {
      res.status(403).json({
        error: `Access denied for role ${req.sessionUser.role}. Required role: ${allowedRoles.join(' or ')}.`,
      });
      return;
    }
    next();
  };
}

export function canEditRestaurant(user: SessionUser, restaurantId: string): boolean {
  if (user.role === UserRole.LEGAL_ADMIN) return true;
  if (user.role === UserRole.RESTAURANT_OWNER && user.ownedRestaurantId === restaurantId) return true;
  return false;
}

export function sanitizeExternalUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^tel:\+?[0-9\-\s]{7,20}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Fall through to safe fallback
  }
  return '';
}
