import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ComponentProps } from 'svelte';
import type { ActionResult, SubmitFunction } from '$app/forms';
import MembersPage from './+page.svelte';

const nextResult = vi.hoisted(() => ({
	current: {
		type: 'success',
		status: 200,
		location: '/organizations/example/members'
	} as ActionResult
}));

// The real enhance posts with fetch and decodes the response with the client app's transport,
// which is not initialised in an isolated component render. This stub hands the page's submit
// callback a fixed ActionResult so the callback's own handling can be checked.
vi.mock('$app/forms', () => ({
	enhance: (formElement: HTMLFormElement, submit: SubmitFunction) => {
		const onSubmit = async (event: SubmitEvent) => {
			event.preventDefault();
			const controller = new AbortController();
			const callback = await submit({
				action: new URL(formElement.action),
				formData: new FormData(formElement),
				formElement,
				controller,
				submitter: event.submitter,
				cancel: () => controller.abort()
			});
			if (typeof callback === 'function') {
				await callback({
					action: new URL(formElement.action),
					formData: new FormData(formElement),
					formElement,
					result: nextResult.current,
					update: async () => {}
				});
			}
		};
		formElement.addEventListener('submit', onSubmit);
		return { destroy: () => formElement.removeEventListener('submit', onSubmit) };
	}
}));

type MembersPageProps = ComponentProps<typeof MembersPage>;

function renderAsOwner(name = '株式会社サンプル') {
	const props: MembersPageProps = {
		data: {
			session: null,
			org: {
				id: 1,
				name,
				slug: 'sample',
				createdAt: new Date('2026-01-01T00:00:00Z'),
				deletedAt: null
			},
			members: [
				{ id: 1, name: '山田 太郎', email: 'taro@example.com', role: 'owner' },
				{ id: 2, name: '佐藤 花子', email: 'hanako@example.com', role: 'member' }
			],
			currentUser: { id: 1, name: '山田 太郎', email: 'taro@example.com', role: 'owner' }
		},
		form: null
	};
	return render(MembersPage, props);
}

describe('/organizations/[slug]/members page', () => {
	it('labels each role select with the member name and shows the current role', async () => {
		await renderAsOwner();

		await expect
			.element(page.getByRole('combobox', { name: '佐藤 花子の権限' }))
			.toHaveValue('member');
	});

	it('puts the role select back to the current role when the update is rejected', async () => {
		nextResult.current = {
			type: 'failure',
			status: 403,
			location: '/organizations/example/members',
			data: { error: '権限がありません' }
		};
		await renderAsOwner();
		const roleSelect = page.getByRole('combobox', { name: '佐藤 花子の権限' });

		await userEvent.selectOptions(roleSelect, 'admin');

		await expect.element(roleSelect).toHaveValue('member');
	});

	it('keeps the chosen role when the update succeeds', async () => {
		nextResult.current = {
			type: 'success',
			status: 200,
			location: '/organizations/example/members'
		};
		await renderAsOwner();
		const roleSelect = page.getByRole('combobox', { name: '佐藤 花子の権限' });

		await userEvent.selectOptions(roleSelect, 'admin');

		await expect.element(roleSelect).toHaveValue('admin');
	});

	// 入力値ごとにテストを分け、各テストの操作を1回の入力に抑える。
	function deletionControls() {
		return {
			confirmation: page.getByLabelText(/確認のため組織名/),
			deleteButton: page.getByRole('button', { name: '組織を削除' })
		};
	}

	it('keeps deletion disabled before anything is typed', async () => {
		await renderAsOwner();

		await expect.element(deletionControls().deleteButton).toBeDisabled();
	});

	it.each(['株式会社', ' 株式会社サンプル '])(
		'keeps deletion disabled when %j is typed instead of the exact name',
		async (typedName) => {
			await renderAsOwner();
			const { confirmation, deleteButton } = deletionControls();

			await userEvent.fill(confirmation, typedName);

			await expect.element(deleteButton).toBeDisabled();
		}
	);

	// 以前に保存された名前には、入力欄に打ち込めない文字が含まれることがある。
	it.each([
		['a\nb', 'a b'],
		['a\r\nb', 'ab'],
		['a\tb', 'a b'],
		['a\u2028b', 'ab'],
		['a\u202eb', 'ab']
	])('enables deletion of an organization saved as %j when %j is typed', async (name, typed) => {
		await renderAsOwner(name);
		const { confirmation, deleteButton } = deletionControls();

		await userEvent.fill(confirmation, typed);

		await expect.element(deleteButton).toBeEnabled();
	});

	it('keeps deletion disabled for a different name even when the saved name has a line break', async () => {
		await renderAsOwner('a\nb');
		const { confirmation, deleteButton } = deletionControls();

		await userEvent.fill(confirmation, 'a');

		await expect.element(deleteButton).toBeDisabled();
	});

	it('enables deletion once the exact organization name is typed', async () => {
		await renderAsOwner();
		const { confirmation, deleteButton } = deletionControls();

		await userEvent.fill(confirmation, '株式会社サンプル');

		await expect.element(deleteButton).toBeEnabled();
	});
});
