import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { validateDbml } from '../dbml-validator';
import DbmlCodeEditor from './DbmlCodeEditor.svelte';

describe('DBML editor feedback', () => {
	it('shows the error line, navigates to it and clears it on correction', async () => {
		const value = 'Table users {\n  id integer\n';
		const { rerender } = await render(DbmlCodeEditor, { value, validation: validateDbml(value) });
		const error = page.getByRole('button', { name: /3 行目/ });
		await expect.element(error).toBeVisible();
		await error.click();
		await expect.element(page.getByRole('textbox', { name: 'DBML' })).toHaveFocus();
		expect(document.querySelectorAll('.cm-dbml-error')).toHaveLength(1);
		const fixed = value + '}';
		await rerender({ value: fixed, validation: validateDbml(fixed) });
		await expect.element(error).not.toBeInTheDocument();
		expect(document.querySelectorAll('.cm-dbml-error')).toHaveLength(0);
	});

	it('retains search settings when collapsed and supports replacing all and Escape', async () => {
		const onchange = vi.fn();
		await render(DbmlCodeEditor, { value: 'id ID id', onchange });
		await page.getByRole('textbox', { name: 'DBML' }).click();
		await userEvent.keyboard(
			navigator.platform.includes('Mac') ? '{Meta>}f{/Meta}' : '{Control>}f{/Control}'
		);
		await page.getByPlaceholder('検索する文字列').fill('id');
		await page.getByRole('button', { name: '詳細' }).click();
		await page.getByLabelText('大文字と小文字を区別').click();
		await page.getByRole('button', { name: '詳細' }).click();
		await expect.element(page.getByText('大文字と小文字を区別', { exact: true })).toBeVisible();
		await page.getByPlaceholder('置換後の文字列').fill('key');
		await page.getByRole('button', { name: 'すべて置換' }).click();
		expect(onchange).toHaveBeenCalledWith('key ID key');
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByPlaceholder('検索する文字列')).not.toBeInTheDocument();
	});
});
