import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import LocaleSwitcher from './LocaleSwitcher.svelte';

describe('LocaleSwitcher', () => {
	it('lists every locale and shows the current one as selected', async () => {
		await render(LocaleSwitcher);

		const select = page.getByRole('combobox', { name: '言語' });
		await expect.element(select).toHaveValue('ja');
		await expect.element(page.getByRole('option', { name: 'English' })).toBeInTheDocument();
		await expect.element(page.getByRole('option', { name: 'Español' })).toBeInTheDocument();
	});
});
