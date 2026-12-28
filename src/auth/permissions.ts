import { ForbiddenException } from '@nestjs/common';
import type { Role } from '@prisma/client';

export type Resource =
  | 'dashboard'
  | 'branches'
  | 'staff'
  | 'ministries'
  | 'sermons'
  | 'events'
  | 'news'
  | 'taxonomy'
  | 'campaigns'
  | 'donations'
  | 'requests'
  | 'media'
  | 'users'
  | 'settings'
  | 'audit'
  | 'people'
  | 'courses'
  | 'classes'
  | 'applications';

/** `publish` covers publishing, scheduling and archiving content, and enabling/disabling branches. */
export type Action = 'read' | 'create' | 'update' | 'publish' | 'delete';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Branches the user is assigned to. Only meaningful for branch-scoped roles. */
  branchIds: string[];
}

const ALL: Action[] = ['read', 'create', 'update', 'publish', 'delete'];
const EDIT: Action[] = ['read', 'create', 'update'];
const READ: Action[] = ['read'];

const everything = (actions: Action[]) =>
  Object.fromEntries(
    (
      [
        'dashboard', 'branches', 'staff', 'ministries', 'sermons', 'events', 'news', 'taxonomy',
        'campaigns', 'donations', 'requests', 'media', 'users', 'settings', 'audit',
        'people', 'courses', 'classes', 'applications',
      ] as Resource[]
    ).map((r) => [r, actions]),
  ) as Record<Resource, Action[]>;

/**
 * Role → resource → allowed actions. This table is the single source of truth for
 * authorization; the web app receives a copy only to decide which controls to show.
 */
export const PERMISSIONS: Record<Role, Partial<Record<Resource, Action[]>>> = {
  SUPER_ADMIN: everything(ALL),
  NATIONAL_ADMIN: {
    ...everything(ALL),
    users: EDIT, // cannot delete users; cannot manage super administrators (enforced in UsersController)
    audit: READ,
  },
  BRANCH_ADMIN: {
    dashboard: READ,
    branches: ['read', 'update'],
    staff: ALL,
    ministries: READ,
    sermons: ALL,
    events: ALL,
    news: ALL,
    taxonomy: ['read', 'create'],
    campaigns: ALL,
    donations: READ,
    requests: ['read', 'update'],
    media: ['read', 'create', 'update', 'delete'],
    people: ALL,
    courses: ALL,
    classes: ALL,
    applications: ALL,
  },
  // Leadership & staff profiles are edited by administrators only; others may look them up.
  PASTOR: {
    dashboard: READ,
    branches: READ,
    staff: READ,
    ministries: READ,
    sermons: EDIT,
    events: EDIT,
    news: EDIT,
    taxonomy: ['read', 'create'],
    requests: ['read', 'update'],
    media: ['read', 'create'],
    people: EDIT,
    courses: READ,
    classes: EDIT, // their own classes (see classScopeWhere)
    applications: ['read', 'update'],
  },
  CONTENT_EDITOR: {
    dashboard: READ,
    branches: READ,
    staff: READ,
    ministries: ['read', 'create', 'update', 'publish'],
    sermons: ALL,
    events: EDIT,
    news: ALL,
    taxonomy: ALL,
    media: ALL,
    requests: ['read', 'update'], // only requests assigned to them (see requestVisibilityWhere)
    courses: READ,
    classes: ['read', 'update'], // only classes they teach
  },
  ACCOUNTANT: {
    dashboard: READ,
    branches: READ,
    campaigns: READ,
    donations: EDIT,
  },
  VIEWER: {
    dashboard: READ,
    branches: READ,
    staff: READ,
    ministries: READ,
    sermons: READ,
    events: READ,
    news: READ,
    campaigns: READ,
    donations: READ,
  },
};

/** Roles limited to the branches they are assigned to. Everyone else works across the whole church. */
export const BRANCH_SCOPED_ROLES: Role[] = ['BRANCH_ADMIN', 'PASTOR'];

/** Roles that can see restricted (confidential) prayer and contact submissions. */
export const RESTRICTED_DATA_ROLES: Role[] = ['SUPER_ADMIN', 'NATIONAL_ADMIN'];

/**
 * Roles that see every incoming request and assign them. Everyone else with access to requests
 * (pastors, leaders) sees only the requests assigned to them.
 */
export const REQUEST_ADMIN_ROLES: Role[] = ['SUPER_ADMIN', 'NATIONAL_ADMIN', 'BRANCH_ADMIN'];

export function canManageRequests(user: Pick<AuthUser, 'role'>): boolean {
  return REQUEST_ADMIN_ROLES.includes(user.role);
}

/** Administrators manage every class; other teachers see the classes they teach or assist. */
export function classScopeWhere(user: AuthUser): object {
  return canManageRequests(user) ? {} : { OR: [{ teacherId: user.id }, { assistantId: user.id }] };
}

/** Prisma `where` fragments for the requests (submissions) a user may see. */
export function requestVisibilityWhere(user: AuthUser): object[] {
  if (!canManageRequests(user)) return [{ assignedToId: user.id }];
  const and: object[] = [branchScopeWhere(user)];
  if (!RESTRICTED_DATA_ROLES.includes(user.role)) and.push({ OR: [{ restricted: false }, { assignedToId: user.id }] });
  return and;
}

export function can(user: Pick<AuthUser, 'role'>, resource: Resource, action: Action): boolean {
  return PERMISSIONS[user.role]?.[resource]?.includes(action) ?? false;
}

export function assertCan(user: Pick<AuthUser, 'role'>, resource: Resource, action: Action) {
  if (!can(user, resource, action)) throw new ForbiddenException(`You do not have permission to ${action} ${resource}`);
}

/**
 * Branch administrators and pastors are limited to their assigned branches. On a single-congregation
 * site no branch is assigned (there is nothing to choose between), so they work across the whole
 * church, still within their role's permissions.
 */
export function isBranchScoped(user: Pick<AuthUser, 'role' | 'branchIds'>): boolean {
  return BRANCH_SCOPED_ROLES.includes(user.role) && user.branchIds.length > 0;
}

/** Prisma `where` fragment limiting records to the user's branches (empty for church-wide roles). */
export function branchScopeWhere(user: AuthUser, field = 'branchId'): Record<string, unknown> {
  return isBranchScoped(user) ? { [field]: { in: user.branchIds } } : {};
}

export function canAccessBranch(user: AuthUser, branchId: string | null | undefined): boolean {
  if (!isBranchScoped(user)) return true;
  // Branch-scoped users cannot touch central (church-wide) records.
  return !!branchId && user.branchIds.includes(branchId);
}

export function assertBranchAccess(user: AuthUser, branchId: string | null | undefined) {
  if (!canAccessBranch(user, branchId)) {
    throw new ForbiddenException(
      branchId ? 'You can only manage content for your assigned branches' : 'Only central administrators can manage church-wide content',
    );
  }
}

export function canSeeRestricted(user: AuthUser, submission: { restricted: boolean; assignedToId: string | null }) {
  if (!submission.restricted) return true;
  return RESTRICTED_DATA_ROLES.includes(user.role) || submission.assignedToId === user.id;
}

/** Permissions summary sent to the web app so it can hide controls the user cannot use. */
export function permissionSummary(role: Role) {
  return PERMISSIONS[role];
}
