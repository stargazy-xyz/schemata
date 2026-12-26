import { createRawSnippet } from 'svelte';
import { page } from 'vitest/browser';
import { expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../layout.css';
import Layout from './+layout.svelte';

vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/doc/shortcuts/') } }));

it('shows the current chapter on mobile, closes on selection and keeps desktop links visible', async () => {
	const { innerWidth, innerHeight } = window;
	onTestFinished(() => page.viewport(innerWidth, innerHeight));
	await page.viewport(320, 800);
	await render(Layout, {
		props: { data: {}, children: createRawSnippet(() => ({ render: () => '<p>本文</p>' })) },
		context: new Map([['darkMode', { isDark: false, toggle: () => {} }]])
	});
	const nav = page.getByRole('navigation', { name: 'ドキュメントの目次' });
	const toggle = nav.getByRole('button', { name: /目次.*ショートカットと操作/ });
	await expect.element(toggle).toBeVisible();
	expect(nav.getByRole('link').elements()).toHaveLength(0);
	await toggle.click();
	expect(nav.getByRole('link').elements()).toHaveLength(5);
	await expect
		.element(nav.getByRole('link', { name: 'ショートカットと操作' }))
		.toHaveAttribute('aria-current', 'page');
	const link = nav.getByRole('link', { name: 'はじめ方' });
	expect(link.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
	document.addEventListener('click', (event) => event.preventDefault(), { once: true });
	await link.click();
	expect(nav.getByRole('link').elements()).toHaveLength(0);
	await page.viewport(1280, 800);
	expect(toggle.elements()).toHaveLength(0);
	expect(nav.getByRole('link').elements()).toHaveLength(5);
});
