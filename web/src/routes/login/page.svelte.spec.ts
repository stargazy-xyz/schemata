import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ComponentProps } from 'svelte';
import LoginPage from './+page.svelte';

describe('/login page', () => {
	it('asks to use a magic link without saying whether the address is registered', async () => {
		const props: ComponentProps<typeof LoginPage> = {
			data: {
				session: null,
				providers: [],
				returnTo: '/signup',
				magicLinkOnlyEmail: 'someone@example.test',
				errorMessage: undefined
			}
		};

		await render(LoginPage, {
			props,
			context: new Map([['darkMode', { isDark: false, toggle() {} }]])
		});

		await expect
			.element(
				page.getByText(
					'業務アカウントを安全に確認するため、このメールアドレス宛てのログインリンクを使ってください。'
				)
			)
			.toBeVisible();
		await expect.element(page.getByText(/登録済み/)).not.toBeInTheDocument();
	});
});
