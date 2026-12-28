import { page } from 'vitest/browser';
import { expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../layout.css';
import Projects from './+page.svelte';

it.each([true, false])(
	'shows one creation entry and restores its focus (empty: %s)',
	async (empty) => {
		const { innerWidth, innerHeight } = window;
		await page.viewport(empty ? 320 : 1280, 800);
		onTestFinished(() => page.viewport(innerWidth, innerHeight));
		const projects = empty
			? []
			: [
					{
						id: 1,
						name: '注文管理',
						userId: 1,
						dbmlContent: '',
						createdAt: new Date(),
						updatedAt: new Date(),
						deletedAt: null
					}
				];
		await render(Projects, {
			props: {
				data: { session: null, user: { id: 1, name: '山田' }, projects, sharedProjects: [] },
				form: null
			}
		});
		const trigger = page.getByRole('button', {
			name: empty ? '最初のプロジェクトを作成' : '新規プロジェクト'
		});
		await expect.element(trigger).toBeVisible();
		expect(page.getByRole('button', { name: '新規プロジェクト' }).elements().length).toBe(
			empty ? 0 : 1
		);
		await trigger.click();
		await expect.element(page.getByRole('textbox', { name: 'プロジェクト名' })).toHaveFocus();
		await expect.element(trigger).not.toBeInTheDocument();
		await expect.element(page.getByText('プロジェクトがまだありません')).not.toBeInTheDocument();
		if (empty) {
			for (const button of page.getByRole('button').elements()) {
				expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
			}
		} else {
			await expect.element(page.getByRole('link', { name: /注文管理/ })).toBeVisible();
		}
		await page.getByRole('button', { name: 'キャンセル' }).click();
		await expect.element(trigger).toHaveFocus();
	}
);

it('asks for confirmation with the project name before deleting and can be cancelled', async () => {
	await render(Projects, {
		props: {
			data: {
				session: null,
				user: { id: 1, name: '山田' },
				sharedProjects: [],
				projects: [
					{
						id: 7,
						name: '注文管理',
						userId: 1,
						dbmlContent: '',
						createdAt: new Date(),
						updatedAt: new Date(),
						deletedAt: null
					}
				]
			},
			form: null
		}
	});
	await page.getByRole('button', { name: '注文管理を削除' }).click();
	const dialog = page.getByRole('dialog', { name: 'プロジェクトを削除' });
	await expect.element(dialog).toBeVisible();
	await expect.element(dialog.getByText('注文管理')).toBeVisible();
	await expect.element(dialog.getByRole('button', { name: '削除する' })).toBeVisible();
	await dialog.getByRole('button', { name: 'キャンセル' }).click();
	await expect.element(dialog).not.toBeInTheDocument();
});

it('sends the id of the project whose delete button was pressed', async () => {
	const fetchSpy = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(
			new Response(JSON.stringify({ type: 'success', status: 200 }), { status: 200 })
		);
	onTestFinished(() => fetchSpy.mockRestore());
	const base = {
		userId: 1,
		dbmlContent: '',
		createdAt: new Date(),
		updatedAt: new Date(),
		deletedAt: null
	};
	await render(Projects, {
		props: {
			data: {
				session: null,
				user: { id: 1, name: '山田' },
				sharedProjects: [],
				projects: [
					{ ...base, id: 7, name: '注文管理' },
					{ ...base, id: 8, name: '在庫管理' }
				]
			},
			form: null
		}
	});
	await page.getByRole('button', { name: '在庫管理を削除' }).click();
	const dialog = page.getByRole('dialog', { name: 'プロジェクトを削除' });
	await expect.element(dialog.getByText('在庫管理')).toBeVisible();
	await dialog.getByRole('button', { name: '削除する' }).click();
	await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
	const body = fetchSpy.mock.calls[0]?.[1]?.body;
	expect((body as FormData).get('projectId')).toBe('8');
});
