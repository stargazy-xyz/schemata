import { page } from 'vitest/browser';
import { expect, it, onTestFinished } from 'vitest';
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
		expect(page.getByRole('button').elements()).toHaveLength(1);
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
