import { describe, it, expect, vi } from 'vitest';
import type { OrganizationRepository } from './organization';
import { canDeleteOrganization, deleteOrganization } from './organization';

function createMockRepo(overrides: Partial<OrganizationRepository> = {}): OrganizationRepository {
	return {
		findOrganizationById: vi.fn().mockResolvedValue(undefined),
		findUserInOrganization: vi.fn().mockResolvedValue(undefined),
		softDeleteOrganizationAndReleaseMembers: vi.fn().mockResolvedValue(undefined),
		...overrides
	};
}

describe('canDeleteOrganization', () => {
	it('owner can delete organization', () => {
		expect(canDeleteOrganization('owner')).toBe(true);
	});

	it('admin cannot delete organization', () => {
		expect(canDeleteOrganization('admin')).toBe(false);
	});

	it('member cannot delete organization', () => {
		expect(canDeleteOrganization('member')).toBe(false);
	});

	it('null role cannot delete organization', () => {
		expect(canDeleteOrganization(null)).toBe(false);
	});
});

describe('deleteOrganization', () => {
	it('should fail when organization does not exist', async () => {
		const repo = createMockRepo();

		const result = await deleteOrganization(repo, {
			organizationId: 1,
			requestingUserId: 1
		});

		expect(result.success).toBe(false);
		expect(result.error).toBe('組織が見つかりません');
	});

	it('should fail when requesting user is not in the organization', async () => {
		const repo = createMockRepo({
			findOrganizationById: vi.fn().mockResolvedValue({ id: 1 })
		});

		const result = await deleteOrganization(repo, {
			organizationId: 1,
			requestingUserId: 1
		});

		expect(result.success).toBe(false);
		expect(result.error).toBe('権限がありません');
	});

	it('should fail when admin tries to delete organization', async () => {
		const repo = createMockRepo({
			findOrganizationById: vi.fn().mockResolvedValue({ id: 1 }),
			findUserInOrganization: vi.fn().mockResolvedValue({ id: 1, role: 'admin' })
		});

		const result = await deleteOrganization(repo, {
			organizationId: 1,
			requestingUserId: 1
		});

		expect(result.success).toBe(false);
		expect(result.error).toBe('組織を削除する権限がありません');
	});

	it('should fail when member tries to delete organization', async () => {
		const repo = createMockRepo({
			findOrganizationById: vi.fn().mockResolvedValue({ id: 1 }),
			findUserInOrganization: vi.fn().mockResolvedValue({ id: 3, role: 'member' })
		});

		const result = await deleteOrganization(repo, {
			organizationId: 1,
			requestingUserId: 3
		});

		expect(result.success).toBe(false);
		expect(result.error).toBe('組織を削除する権限がありません');
	});

	it('should soft-delete the organization with its projects when the owner deletes it', async () => {
		const repo = createMockRepo({
			findOrganizationById: vi.fn().mockResolvedValue({ id: 1 }),
			findUserInOrganization: vi.fn().mockResolvedValue({ id: 1, role: 'owner' })
		});

		const result = await deleteOrganization(repo, {
			organizationId: 1,
			requestingUserId: 1
		});

		expect(result.success).toBe(true);
		expect(repo.softDeleteOrganizationAndReleaseMembers).toHaveBeenCalledWith(1, expect.any(Date));
	});

	it('should not delete anything when the requester is not the owner', async () => {
		const repo = createMockRepo({
			findOrganizationById: vi.fn().mockResolvedValue({ id: 1 }),
			findUserInOrganization: vi.fn().mockResolvedValue({ id: 2, role: 'admin' })
		});

		await deleteOrganization(repo, { organizationId: 1, requestingUserId: 2 });

		expect(repo.softDeleteOrganizationAndReleaseMembers).not.toHaveBeenCalled();
	});
});
