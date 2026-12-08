import type { NextFunction, Request, Response } from 'express';
import type { AuthService } from './auth.service.js';
import type { CreateTenantUserInput, LoginInput, LogoutInput, RefreshInput, RegisterInput } from './auth.validation.js';

export class AuthController {
  constructor(private readonly authService: AuthService) {}

  register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.authService.register(req.body as RegisterInput, req.ip);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  };

  createUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const actor = req.user!;
      const result = await this.authService.createUserInTenant(
        actor.tenantId,
        actor.userId,
        req.body as CreateTenantUserInput,
        req.ip,
      );
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  };

  login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.authService.login(req.body as LoginInput, req.ip);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  };

  refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { refreshToken } = req.body as RefreshInput;
      const tokens = await this.authService.refresh(refreshToken, req.ip);
      res.status(200).json({ success: true, data: { tokens } });
    } catch (err) {
      next(err);
    }
  };

  logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { refreshToken } = req.body as LogoutInput;
      await this.authService.logout(
        refreshToken,
        req.user ? { tenantId: req.user.tenantId, userId: req.user.userId } : undefined,
        req.ip,
      );
      res.status(200).json({ success: true, data: { message: 'Logged out successfully' } });
    } catch (err) {
      next(err);
    }
  };
}
