import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ComponentProps } from 'svelte';
import LoginPage from './+page.svelte';

const mocks = vi.hoisted(() => ({ signOut: vi.fn(), refreshAll: vi.fn() }));

vi.mock('#lib/auth-client.js', () => ({ authClient: { signOut: mocks.signOut } }));
vi.mock('$app/navigation', () => ({ refreshAll: mocks.refreshAll }));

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

	it('lets a session that cannot receive the mail sign out and choose another method', async () => {
		mocks.signOut.mockResolvedValue({ error: null });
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

		await userEvent.click(page.getByRole('button', { name: 'ログアウトして別の方法でログイン' }));

		await expect.poll(() => mocks.refreshAll).toHaveBeenCalled();
		expect(mocks.signOut).toHaveBeenCalled();
	});
});
