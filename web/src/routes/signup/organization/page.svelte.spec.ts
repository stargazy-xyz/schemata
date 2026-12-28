import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Page from './+page.svelte';

describe('organization name input', () => {
	it('limits the name to 50 characters', async () => {
		// AuthShell のテーマ切替は layout が渡す context を読む。
		render(Page, {
			props: { form: null },
			context: new Map([['darkMode', { isDark: false, toggle: () => {} }]])
		});

		await expect
			.element(page.getByRole('textbox', { name: '組織名 *' }))
			.toHaveAttribute('maxlength', '50');
	});
});
