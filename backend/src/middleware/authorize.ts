import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedUser, UserRole } from '../types/common.js';
import type { AuthRepository } from '../modules/auth/auth.repository.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(new ForbiddenError('Insufficient permissions for this action'));
      return;
    }
    next();
  };
}

export interface CourseAccessDecision {
  restricted: boolean;
  allowedCourseIds: string[] | null;
}

export async function resolveCourseAccess(
  authRepo: Pick<AuthRepository, 'getUserCourseIds'>,
  user: AuthenticatedUser,
  requestedCourseId?: string,
): Promise<CourseAccessDecision> {
  if (user.role === 'admin') {
    return { restricted: false, allowedCourseIds: null };
  }

  const assignedCourseIds = await authRepo.getUserCourseIds(user.tenantId, user.userId);
  if (assignedCourseIds.length === 0) {
    return { restricted: false, allowedCourseIds: null };
  }

  if (requestedCourseId && !assignedCourseIds.includes(requestedCourseId)) {
    throw new ForbiddenError('Access denied for the requested course or collection');
  }

  return {
    restricted: true,
    allowedCourseIds: assignedCourseIds,
  };
}
