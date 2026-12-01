import {
  Controller,
  Post,
  Get,
  Body,
  Res,
  Req,
  HttpCode,
  UnauthorizedException,
} from '@nestjs/common';
import { Response, Request } from 'express';
import { randomBytes } from 'crypto';
import { AuthService } from './auth.service';
import { extractJwtToken } from '../middlewares/auth.middleware';

@Controller('api/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  private cookieOptions() {
    const isProd = process.env.NODE_ENV === 'production';
    return {
      secure: isProd,
      sameSite: 'lax' as const,
      path: '/',
    };
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: { email: string; password: string; role?: 'admin' | 'owner' | 'truckUser'; client?: 'mobile' },
    @Res({ passthrough: true }) res: Response,
  ) {
    const { token, user } = await this.authService.login(body.email, body.password);
    if (body.role && body.role !== user.role) throw new UnauthorizedException('These credentials do not match the selected portal.');
    if (body.client === 'mobile') return { success: true, user, accessToken: token };
    const cookieOptions = this.cookieOptions();

    // 1. Secure httpOnly Cookie
    res.cookie('coldchain_token', token, {
      httpOnly: true,
      ...cookieOptions,
      maxAge: 8 * 60 * 60 * 1000, // 8 hours
    });
    res.cookie('coldchain_csrf', randomBytes(32).toString('hex'), {
      httpOnly: false,
      ...cookieOptions,
      maxAge: 8 * 60 * 60 * 1000,
    });

    return { success: true, user };
  }

  @Post('signup')
  async signup(@Body() body: { name: string; email: string; password: string; role: 'admin' | 'owner'; adminCode?: string }) {
    return this.authService.signup(body);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    const cookieOptions = this.cookieOptions();
    res.clearCookie('coldchain_token', cookieOptions);
    res.clearCookie('coldchain_csrf', cookieOptions);
    return { success: true, message: 'Logged out.' };
  }

  @Get('me')
  async getMe(@Req() req: Request) {
    const token = extractJwtToken(req);
    if (!token) throw new UnauthorizedException('Not authenticated. No token found in cookies or headers.');

    try {
      const payload = this.authService.verifyToken(token);
      const user = await this.authService.getMe(payload.sub);
      if (!user) throw new UnauthorizedException('User not found or inactive.');
      return { success: true, user };
    } catch {
      throw new UnauthorizedException('Invalid or expired session.');
    }
  }
}
