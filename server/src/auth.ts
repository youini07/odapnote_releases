// ================================================================
// auth.ts - 기존 밴드어드민 인증 서버 연동 토큰 검증 미들웨어
//
// 왜 별도 로그인 DB를 두지 않고 기존 인증 서버를 검증하는가?
// 현재 오답노트 앱은 bandadmin-auth-server의 로그인 토큰을 사용 중이므로,
// 동일한 토큰으로 추가 회원가입 없이 모든 로그인 계정이 즉시 공유 서버를 이용하도록 하기 위함
// ================================================================

import * as crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { AuthenticatedUser } from './types.js';

const AUTH_SERVER_URL = (
  process.env.AUTH_SERVER_URL || 'https://bandadmin-auth-server-production.up.railway.app'
).replace(/\/+$/, '');

// 유효 검증 완료 토큰 5분 메모리 캐시 (매 요청마다 인증 서버 왕복 부하 제거)
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 1000;
const tokenVerifyCache = new Map<string, { user: AuthenticatedUser; expiresAtMs: number }>();

export interface AuthedRequest extends Request {
  authUser?: AuthenticatedUser;
}

function decodeJwtPayload(token: string): { username?: string; role?: string } {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return {};
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(b64, 'base64').toString('utf-8');
    return JSON.parse(json);
  } catch {
    return {};
  }
}

function toDisplayName(rawUsername: string): string {
  return rawUsername.replace(/^odap_/, '') || '사용자';
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!token) {
    res.status(401).json({ error: '로그인이 필요합니다. (인증 토큰 누락)' });
    return;
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  const cached = tokenVerifyCache.get(tokenHash);
  if (cached && cached.expiresAtMs > now) {
    req.authUser = cached.user;
    next();
    return;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    // 빈 바디로 /api/ai/track 호출 시 인증 서버가 DB 변경 없이 authenticateToken(서명·만료·정지)만 즉시 검증
    const verifyRes = await fetch(`${AUTH_SERVER_URL}/api/ai/track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: '{}',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (verifyRes.status === 401 || verifyRes.status === 403) {
      let errMsg = '로그인 세션이 만료되었거나 유효하지 않습니다.';
      try {
        const body = (await verifyRes.json()) as { error?: string };
        if (body?.error) errMsg = body.error;
      } catch { /* 기본 메시지 유지 */ }
      tokenVerifyCache.delete(tokenHash);
      res.status(verifyRes.status).json({ error: errMsg });
      return;
    }

    if (!verifyRes.ok) {
      res.status(502).json({ error: `인증 서버 확인 중 오류가 발생했습니다. (HTTP ${verifyRes.status})` });
      return;
    }

    const payload = decodeJwtPayload(token);
    const rawUsername = String(payload.username || 'user');
    const authUser: AuthenticatedUser = {
      username: rawUsername,
      displayName: toDisplayName(rawUsername),
      role: String(payload.role || 'user'),
    };

    if (tokenVerifyCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = tokenVerifyCache.keys().next().value;
      if (oldestKey) tokenVerifyCache.delete(oldestKey);
    }
    tokenVerifyCache.set(tokenHash, { user: authUser, expiresAtMs: now + CACHE_TTL_MS });

    req.authUser = authUser;
    next();
  } catch (err: any) {
    console.error('[Auth] 인증 서버 검증 실패:', err?.message || err);
    res.status(503).json({ error: '인증 서버와 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.' });
  }
}
