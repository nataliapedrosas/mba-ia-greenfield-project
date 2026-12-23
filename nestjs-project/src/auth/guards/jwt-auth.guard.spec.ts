import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { OptionalAuth } from '../decorators/optional-auth.decorator';
import { Public } from '../decorators/public.decorator';
import { JwtAuthGuard } from './jwt-auth.guard';

const TEST_SECRET = 'test-secret';

const STUB_HANDLER = jest.fn();
const STUB_CLASS = class {};

class OptionalAuthOnMethod {
  @OptionalAuth()
  handler(this: void) {}
}

@OptionalAuth()
class OptionalAuthOnClass {
  handler(this: void) {}
}

class PublicAndOptionalAuth {
  @Public()
  @OptionalAuth()
  handler(this: void) {}
}

function makeContext(
  request: Record<string, unknown>,
  handler: () => void = STUB_HANDLER,
  controller: new () => unknown = STUB_CLASS,
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => controller,
  } as unknown as ExecutionContext;
}

describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let jwtService: JwtService;
  let mockReflector: { getAllAndOverride: jest.Mock };

  beforeAll(async () => {
    mockReflector = { getAllAndOverride: jest.fn() };

    const module = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: TEST_SECRET,
          signOptions: { expiresIn: '15m' },
        }),
      ],
      providers: [
        JwtAuthGuard,
        { provide: Reflector, useValue: mockReflector },
      ],
    }).compile();

    guard = module.get(JwtAuthGuard);
    jwtService = module.get(JwtService);
  });

  beforeEach(() => {
    mockReflector.getAllAndOverride.mockReturnValue(false);
  });

  it('bypasses guard on @Public() routes', async () => {
    mockReflector.getAllAndOverride.mockReturnValue(true);
    const ctx = makeContext({ headers: {} });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('passes with a valid JWT and attaches payload to request.user', async () => {
    const token = jwtService.sign({ sub: 'user-1', email: 'a@example.com' });
    const request: Record<string, unknown> = {
      headers: { authorization: `Bearer ${token}` },
    };
    const ctx = makeContext(request);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect((request.user as Record<string, unknown>)?.sub).toBe('user-1');
    expect((request.user as Record<string, unknown>)?.email).toBe(
      'a@example.com',
    );
  });

  it('throws UnauthorizedException when Authorization header is missing', async () => {
    const ctx = makeContext({ headers: {} });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('throws UnauthorizedException on malformed Bearer token', async () => {
    const ctx = makeContext({
      headers: { authorization: 'Bearer not-a-valid-jwt' },
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('throws UnauthorizedException on expired JWT', async () => {
    const expiredToken = jwtService.sign(
      { sub: 'user-1', email: 'a@example.com' },
      { expiresIn: -60 },
    );
    const ctx = makeContext({
      headers: { authorization: `Bearer ${expiredToken}` },
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  describe('on @OptionalAuth() routes', () => {
    const { handler } = OptionalAuthOnMethod.prototype;

    const contextFor = (request: Record<string, unknown>) =>
      makeContext(request, handler, OptionalAuthOnMethod);

    beforeEach(() => {
      // Real metadata lookup, so the decorator itself is exercised.
      const reflector = new Reflector();
      mockReflector.getAllAndOverride.mockImplementation(
        (...args: Parameters<Reflector['getAllAndOverride']>) =>
          reflector.getAllAndOverride<boolean>(...args),
      );
    });

    it('should let a request without Authorization header through anonymously', async () => {
      const request: Record<string, unknown> = { headers: {} };

      await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
      expect(request).not.toHaveProperty('user');
    });

    it('should honor the decorator applied to the controller class', async () => {
      const request: Record<string, unknown> = { headers: {} };
      const ctx = makeContext(
        request,
        OptionalAuthOnClass.prototype.handler,
        OptionalAuthOnClass,
      );

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(request).not.toHaveProperty('user');
    });

    it('should attach the payload to request.user with a valid token', async () => {
      const token = jwtService.sign({ sub: 'user-1', email: 'a@example.com' });
      const request: Record<string, unknown> = {
        headers: { authorization: `Bearer ${token}` },
      };

      await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
      expect(request.user).toMatchObject({
        sub: 'user-1',
        email: 'a@example.com',
      });
    });

    it('should reject an expired token', async () => {
      const token = jwtService.sign(
        { sub: 'user-1', email: 'a@example.com' },
        { expiresIn: -60 },
      );
      const ctx = contextFor({
        headers: { authorization: `Bearer ${token}` },
      });

      await expect(guard.canActivate(ctx)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it.each([
      ['an invalid token', 'Bearer not-a-valid-jwt'],
      ['a non-Bearer scheme', 'Basic dXNlcjpwYXNz'],
      ['a Bearer prefix without token', 'Bearer '],
      ['an empty value', ''],
    ])('should reject a header with %s', async (_case, authorization) => {
      const ctx = contextFor({ headers: { authorization } });

      await expect(guard.canActivate(ctx)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should not validate the token when the route is also @Public()', async () => {
      const request: Record<string, unknown> = {
        headers: { authorization: 'Bearer not-a-valid-jwt' },
      };
      const ctx = makeContext(
        request,
        PublicAndOptionalAuth.prototype.handler,
        PublicAndOptionalAuth,
      );

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(request).not.toHaveProperty('user');
    });
  });
});
