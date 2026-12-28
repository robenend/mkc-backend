import { ForbiddenException } from '@nestjs/common';
import { assertBranchAccess, AuthUser, branchScopeWhere, can, canAccessBranch, canManageRequests, canSeeRestricted, isBranchScoped, requestVisibilityWhere } from './permissions';

const user = (role: AuthUser['role'], branchIds: string[] = []): AuthUser => ({
  id: 'u1',
  email: 'u@example.org',
  name: 'U',
  role,
  branchIds,
});

describe('role permissions', () => {
  it('gives super administrators full access', () => {
    expect(can(user('SUPER_ADMIN'), 'users', 'delete')).toBe(true);
    expect(can(user('SUPER_ADMIN'), 'settings', 'update')).toBe(true);
  });

  it('keeps national administrators from deleting users', () => {
    expect(can(user('NATIONAL_ADMIN'), 'users', 'delete')).toBe(false);
    expect(can(user('NATIONAL_ADMIN'), 'settings', 'update')).toBe(true);
  });

  it('lets pastors draft but not publish', () => {
    const pastor = user('PASTOR', ['b1']);
    expect(can(pastor, 'sermons', 'create')).toBe(true);
    expect(can(pastor, 'sermons', 'publish')).toBe(false);
    expect(can(pastor, 'campaigns', 'read')).toBe(false);
  });

  it('limits accountants to giving', () => {
    const acct = user('ACCOUNTANT');
    expect(can(acct, 'donations', 'update')).toBe(true);
    expect(can(acct, 'sermons', 'read')).toBe(false);
    expect(can(acct, 'requests', 'read')).toBe(false);
  });

  it('keeps viewers read-only', () => {
    const viewer = user('VIEWER');
    expect(can(viewer, 'sermons', 'read')).toBe(true);
    for (const action of ['create', 'update', 'publish', 'delete'] as const) {
      expect(can(viewer, 'sermons', action)).toBe(false);
    }
  });

  it('never lets non-admins manage settings or users', () => {
    for (const role of ['BRANCH_ADMIN', 'PASTOR', 'CONTENT_EDITOR', 'ACCOUNTANT', 'VIEWER'] as const) {
      expect(can(user(role), 'settings', 'update')).toBe(false);
      expect(can(user(role), 'users', 'read')).toBe(false);
    }
  });
});

describe('branch scope', () => {
  const admin = user('BRANCH_ADMIN', ['b1', 'b2']);

  it('restricts branch administrators to their branches', () => {
    expect(canAccessBranch(admin, 'b1')).toBe(true);
    expect(canAccessBranch(admin, 'b3')).toBe(false);
    expect(branchScopeWhere(admin)).toEqual({ branchId: { in: ['b1', 'b2'] } });
  });

  it('forbids branch administrators from central content', () => {
    expect(canAccessBranch(admin, null)).toBe(false);
    expect(() => assertBranchAccess(admin, null)).toThrow(ForbiddenException);
  });

  it('lets unassigned pastors work church-wide on a single-congregation site', () => {
    const pastor = user('PASTOR');
    expect(isBranchScoped(pastor)).toBe(false);
    expect(canAccessBranch(pastor, null)).toBe(true);
    expect(branchScopeWhere(pastor)).toEqual({});
  });

  it('does not scope church-wide roles', () => {
    const national = user('NATIONAL_ADMIN');
    expect(canAccessBranch(national, null)).toBe(true);
    expect(canAccessBranch(national, 'b9')).toBe(true);
    expect(branchScopeWhere(national)).toEqual({});
  });
});

describe('restricted submissions', () => {
  it('hides restricted submissions from branch staff unless assigned', () => {
    const pastor = user('PASTOR', ['b1']);
    expect(canSeeRestricted(pastor, { restricted: true, assignedToId: null })).toBe(false);
    expect(canSeeRestricted(pastor, { restricted: true, assignedToId: 'u1' })).toBe(true);
    expect(canSeeRestricted(pastor, { restricted: false, assignedToId: null })).toBe(true);
    expect(canSeeRestricted(user('NATIONAL_ADMIN'), { restricted: true, assignedToId: null })).toBe(true);
  });
});

describe('leadership & staff profiles', () => {
  it('are edited by administrators only, and viewable by pastors and leaders', () => {
    expect(can(user('SUPER_ADMIN'), 'staff', 'update')).toBe(true);
    expect(can(user('NATIONAL_ADMIN'), 'staff', 'update')).toBe(true);
    expect(can(user('BRANCH_ADMIN'), 'staff', 'update')).toBe(true);
    for (const role of ['PASTOR', 'CONTENT_EDITOR', 'VIEWER'] as const) {
      expect(can(user(role), 'staff', 'read')).toBe(true);
      for (const action of ['create', 'update', 'publish', 'delete'] as const) expect(can(user(role), 'staff', action)).toBe(false);
    }
    expect(can(user('ACCOUNTANT'), 'staff', 'read')).toBe(false);
  });
});

describe('request visibility', () => {
  it('lets administrators see and assign incoming requests', () => {
    expect(canManageRequests(user('NATIONAL_ADMIN'))).toBe(true);
    expect(canManageRequests(user('BRANCH_ADMIN'))).toBe(true);
    expect(requestVisibilityWhere(user('SUPER_ADMIN'))).toEqual([{}]);
    // Office administrators do not see confidential requests unless assigned.
    expect(requestVisibilityWhere(user('BRANCH_ADMIN'))).toEqual([{}, { OR: [{ restricted: false }, { assignedToId: 'u1' }] }]);
  });

  it('shows pastors and leaders only what is assigned to them', () => {
    for (const role of ['PASTOR', 'CONTENT_EDITOR'] as const) {
      expect(canManageRequests(user(role))).toBe(false);
      expect(can(user(role), 'requests', 'read')).toBe(true);
      expect(requestVisibilityWhere(user(role))).toEqual([{ assignedToId: 'u1' }]);
    }
  });
});
