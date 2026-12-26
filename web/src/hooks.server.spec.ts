import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Handle } from '@sveltejs/kit/hooks';

const getSession = vi.fn();

vi.mock('#lib/server/auth.js', () => ({
	createAuth: () => ({ api: { getSession }, options: { baseURL: 'https://app.example.test' } })
}));
vi.mock('#lib/server/db/index.js', () => ({ createDb: () => ({}) }));
vi.mock('#lib/server/runtime-environment.js', () => ({ getDatabaseBinding: () => ({}) }));
// sequence() はリクエストのストアを必要とするため、認証の handle だけを呼ぶ実装に置き換える。
vi.mock('@sveltejs/kit/hooks', () => ({
	sequence:
		(...handlers: Handle[]) =>
		(input: Parameters<Handle>[0]) =>
			handlers[1]!(input)
}));

import { handle } from './hooks.server';

function createInput(response: Response) {
	const url = new URL('https://app.example.test/projects');
	return {
		event: { request: new Request(url), url, locals: {} },
		resolve: async () => response
	} as unknown as Parameters<Handle>[0];
}

function sessionResult(cookies: string[]) {
	const headers = new Headers();
	for (const cookie of cookies) headers.append('set-cookie', cookie);
	return { headers, response: null };
}

describe('handle: session cookies', () => {
	beforeEach(() => getSession.mockReset());

	it('passes cookies issued by the session lookup to the browser, before later cookies', async () => {
		getSession.mockResolvedValue(sessionResult(['session=refreshed; Path=/']));

		const response = await handle(
			createInput(new Response('page', { headers: { 'set-cookie': 'session=later; Path=/' } }))
		);

		expect(getSession).toHaveBeenCalledWith(expect.objectContaining({ returnHeaders: true }));
		expect(response.headers.getSetCookie()).toEqual([
			'session=refreshed; Path=/',
			'session=later; Path=/'
		]);
		expect(await response.text()).toBe('page');
	});

	it('leaves the response untouched when the lookup issued no cookie', async () => {
		getSession.mockResolvedValue(sessionResult([]));
		const original = new Response('page');

		expect(await handle(createInput(original))).toBe(original);
	});
});
