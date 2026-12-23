import { Body, Controller, Get, HttpCode, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { OriginGuard } from './origin.guard.js';
import { Public } from './public.decorator.js';
import { MfaEnrollmentRoute } from './mfa.decorator.js';
import { CookieResponse, RequestWithAuth } from './auth.types.js';
import { RateLimit } from '../common/rate-limit.decorator.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';

const COOKIE_NAME = 'vnumber_session';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @Public()
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit({ limit: 10, windowMs: 60 * 60_000 })
  register(@Body() body: unknown, @Req() request: RequestWithAuth) {
    return this.authService.register(body, request);
  }

  @Post('resend-verification')
  @HttpCode(200)
  @Public()
  @UseGuards(OriginGuard)
  resendVerification(@Body() body: unknown, @Req() request: RequestWithAuth) {
    return this.authService.resendVerification(body, request);
  }

  @Post('verify-email')
  @HttpCode(200)
  @Public()
  @UseGuards(OriginGuard)
  verifyEmail(@Body() body: unknown, @Req() request: RequestWithAuth) {
    return this.authService.verifyEmail(body, request);
  }

  @Post('request-password-reset')
  @HttpCode(200)
  @Public()
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit({ limit: 5, windowMs: 60 * 60_000 })
  requestPasswordReset(@Body() body: unknown, @Req() request: RequestWithAuth) {
    return this.authService.requestPasswordReset(body, request);
  }

  @Post('reset-password')
  @HttpCode(200)
  @Public()
  @UseGuards(OriginGuard)
  resetPassword(@Body() body: unknown, @Req() request: RequestWithAuth) {
    return this.authService.resetPassword(body, request);
  }

  @Post('login')
  @HttpCode(200)
  @Public()
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit({ limit: 15, windowMs: 5 * 60_000 })
  async login(
    @Body() body: unknown,
    @Req() request: RequestWithAuth,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    const session = await this.authService.login(body, request);
    const maxAge = Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));
    response.setHeader('Set-Cookie', sessionCookie(session.token, maxAge));
    return { status: session.status, expiresAt: session.expiresAt };
  }

  @Post('mobile/login')
  @HttpCode(200)
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 15, windowMs: 5 * 60_000 })
  async mobileLogin(@Body() body: unknown, @Req() request: RequestWithAuth) {
    const session = await this.authService.login(body, request);
    return { accessToken: session.token, status: session.status, expiresAt: session.expiresAt };
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(OriginGuard)
  @MfaEnrollmentRoute()
  async logout(@Req() request: RequestWithAuth, @Res({ passthrough: true }) response: CookieResponse) {
    await this.authService.logout(request.auth!);
    response.setHeader('Set-Cookie', sessionCookie('', 0));
    return { status: 'signed_out' };
  }

  @Post('admin-mfa/setup')
  @HttpCode(200)
  @UseGuards(OriginGuard)
  @MfaEnrollmentRoute()
  beginAdminMfaSetup(@Req() request: RequestWithAuth) {
    return this.authService.beginAdminMfaSetup(request.auth!);
  }

  @Post('admin-mfa/confirm')
  @HttpCode(200)
  @UseGuards(OriginGuard)
  @MfaEnrollmentRoute()
  confirmAdminMfaSetup(@Req() request: RequestWithAuth, @Body() body: unknown) {
    return this.authService.confirmAdminMfaSetup(request.auth!, body);
  }

  @Post('admin-mfa/verify')
  @HttpCode(200)
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit({ limit: 5, windowMs: 10 * 60_000 })
  @MfaEnrollmentRoute()
  async verifyAdminMfa(
    @Req() request: RequestWithAuth,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    const session = await this.authService.verifyAdminMfa(request.auth!, body, request);
    const maxAge = Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));
    response.setHeader('Set-Cookie', sessionCookie(session.token, maxAge));
    return { status: 'authenticated', expiresAt: session.expiresAt };
  }

  @Get('verify-email/status')
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 60, windowMs: 15 * 60_000 })
  verifyEmailStatus(@Query('token') token: unknown) {
    return this.authService.linkStatus(token, 'EMAIL_VERIFICATION');
  }

  @Get('password-reset/status')
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 60, windowMs: 15 * 60_000 })
  passwordResetStatus(@Query('token') token: unknown) {
    return this.authService.linkStatus(token, 'PASSWORD_RESET');
  }

  @Get('me')
  async me(@Req() request: RequestWithAuth) {
    return {
      user: await this.authService.getProfile(request.auth!.userId),
      activeCustomerId: request.auth!.customerId,
      roles: request.auth!.roles,
      globalRoles: request.auth!.globalRoles,
    };
  }

  @Post('select-customer')
  @HttpCode(200)
  @UseGuards(OriginGuard)
  selectCustomer(@Req() request: RequestWithAuth, @Body() body: unknown) {
    return this.authService.selectCustomer(request.auth!, body);
  }
}

function sessionCookie(token: string, maxAge: number): string {
  const isProd = process.env.NODE_ENV === 'production';
  // SameSite=None required for cross-domain cookies (web on one Render domain,
  // API on another). Secure is mandatory with SameSite=None.
  const sameSite = isProd ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return `${COOKIE_NAME}=${token}; Path=/api/v1; HttpOnly; ${sameSite}; Max-Age=${maxAge}`;
}
