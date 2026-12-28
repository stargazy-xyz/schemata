import type { RequestEvent } from '@sveltejs/kit';
import type { Handle, ResolveOptions } from '@sveltejs/kit/hooks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	workerEnvironment: {} as Record<string, unknown>,
	building: false,
	createAuth: vi.fn(),
	getSession: vi.fn(),
	svelteKitHandler: vi.fn(),
	createDb: vi.fn(),
	insideParaglide: false
}));

vi.mock('#lib/server/runtime-environment.js', () => ({
	getRuntimeEnvironment: () => mocks.workerEnvironment,
	getDatabaseBinding: () => mocks.workerEnvironment.DB
}));
vi.mock('$app/env', () => ({
	get building() {
		return mocks.building;
	}
}));
vi.mock('#lib/server/auth.js', () => ({ createAuth: mocks.createAuth }));
vi.mock('#lib/server/db/index.js', () => ({ createDb: mocks.createDb }));
vi.mock('better-auth/svelte-kit', () => ({ svelteKitHandler: mocks.svelteKitHandler }));
// SvelteKit の sequence は起動中のサーバにしかない request store を必要とするため、
// 同じ順序でハンドラを合成する最小実装に置き換える。
vi.mock('@sveltejs/kit/hooks', () => ({
	sequence:
		(...handlers: Handle[]): Handle =>
		({ event, resolve }) => {
			const run = async (
				index: number,
				current: RequestEvent,
				options?: ResolveOptions
			): Promise<Response> =>
				index === handlers.length
					? resolve(current, options)
					: handlers[index]({
							event: current,
							resolve: (next, nextOptions) => run(index + 1, next, nextOptions)
						});
			return run(0, event);
		}
}));
vi.mock('#lib/paraglide/server.js', () => ({
	paraglideMiddleware: (
		request: Request,
		next: (context: { request: Request; locale: string }) => Promise<Response>
	) => {
		mocks.insideParaglide = true;
		return next({ request, locale: 'ja' }).finally(() => {
			mocks.insideParaglide = false;
		});
	}
}));

const { handle } = await import('./hooks.server');

const database = { name: 'test database' };
const databaseBinding = { name: 'test D1 binding' };
const authInstance = { api: { getSession: mocks.getSession } };

function sessionResult(session: unknown, cookies: string[] = []) {
	const headers = new Headers();
	for (const cookie of cookies) headers.append('set-cookie', cookie);
	return { headers, response: session };
}

function createEvent(env: Record<string, unknown> = { DB: databaseBinding }) {
	// handle はこのイベントスタブの request と locals だけを読む。D1 binding は cloudflare:workers の env から読む。
	for (const key of Object.keys(mocks.workerEnvironment)) delete mocks.workerEnvironment[key];
	Object.assign(mocks.workerEnvironment, env);
	return {
		request: new Request('https://example.test/projects', {
			headers: { cookie: 'better-auth.session_token=cookie-value' }
		}),
		locals: {}
	} as unknown as RequestEvent;
}

async function runHandle(event: RequestEvent) {
	const resolve = vi.fn(async (_event: RequestEvent, _options?: ResolveOptions) => {
		return new Response('ok');
	});
	const response = await handle({ event, resolve });
	return { response, resolve };
}

describe('server hooks session boundary', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.building = false;
		mocks.createDb.mockReturnValue(database);
		mocks.createAuth.mockReturnValue(authInstance);
		mocks.svelteKitHandler.mockImplementation(
			({ event, resolve }: { event: RequestEvent; resolve: (event: RequestEvent) => unknown }) =>
				resolve(event)
		);
	});

	it('maps a session that Better Auth validated into locals.session', async () => {
		mocks.getSession.mockResolvedValue(
			sessionResult({
				user: {
					id: 'auth-user-1',
					email: 'owner@example.test',
					name: 'Owner',
					emailVerified: true
				},
				session: { sessionEpoch: 3 }
			})
		);
		const event = createEvent();

		const { response } = await runHandle(event);

		expect(response.status).toBe(200);
		expect(mocks.getSession).toHaveBeenCalledWith({
			headers: event.request.headers,
			returnHeaders: true
		});
		expect(event.locals.session).toEqual({
			uid: 'auth-user-1',
			email: 'owner@example.test',
			name: 'Owner',
			emailVerified: true,
			sessionEpoch: 3
		});
		expect(event.locals.db).toBe(database);
		expect(mocks.createDb).toHaveBeenCalledWith(databaseBinding);
		expect(mocks.svelteKitHandler).toHaveBeenCalledWith(
			expect.objectContaining({ auth: authInstance, event, building: false })
		);
	});

	it('treats a cookie that Better Auth rejects as signed out', async () => {
		mocks.getSession.mockResolvedValue(sessionResult(null));
		const event = createEvent();

		await runHandle(event);

		expect(event.locals.session).toBeNull();
		expect(mocks.svelteKitHandler).toHaveBeenCalledOnce();
	});

	it('sends cookies issued by the session lookup ahead of the cookies of the response', async () => {
		mocks.getSession.mockResolvedValue(sessionResult(null, ['session=refreshed; Path=/']));
		mocks.svelteKitHandler.mockResolvedValue(
			new Response('page', { headers: { 'set-cookie': 'session=later; Path=/' } })
		);

		const { response } = await runHandle(createEvent());

		expect(response.headers.getSetCookie()).toEqual([
			'session=refreshed; Path=/',
			'session=later; Path=/'
		]);
		expect(await response.text()).toBe('page');
	});

	it('leaves the response untouched when the lookup issued no cookie', async () => {
		mocks.getSession.mockResolvedValue(sessionResult(null));
		const original = new Response('page');
		mocks.svelteKitHandler.mockResolvedValue(original);

		const { response } = await runHandle(createEvent());

		expect(response).toBe(original);
	});

	it('treats a session lookup failure as signed out instead of failing the request', async () => {
		mocks.getSession.mockRejectedValue(new Error('D1 unavailable'));
		const event = createEvent();

		const { response } = await runHandle(event);

		expect(response.status).toBe(200);
		expect(event.locals.session).toBeNull();
	});

	it('keeps the app reachable as signed out when Better Auth is not configured', async () => {
		mocks.createAuth.mockImplementation(() => {
			throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
		});
		const event = createEvent();

		const { response, resolve } = await runHandle(event);

		expect(response.status).toBe(200);
		expect(event.locals.session).toBeNull();
		expect(mocks.getSession).not.toHaveBeenCalled();
		expect(mocks.svelteKitHandler).not.toHaveBeenCalled();
		expect(resolve).toHaveBeenCalledOnce();
	});

	it('handles Better Auth requests inside the Paraglide locale context', async () => {
		let insideParaglide = false;
		mocks.svelteKitHandler.mockImplementation(
			({ event, resolve }: { event: RequestEvent; resolve: (event: RequestEvent) => unknown }) => {
				insideParaglide = mocks.insideParaglide;
				return resolve(event);
			}
		);
		mocks.getSession.mockResolvedValue(sessionResult(null));

		await runHandle(createEvent());

		expect(insideParaglide).toBe(true);
	});

	it('skips session resolution while building', async () => {
		mocks.building = true;
		const event = createEvent();

		await runHandle(event);

		expect(mocks.createAuth).not.toHaveBeenCalled();
		expect(event.locals.session).toBeUndefined();
	});

	it('fails the request when the D1 binding is missing', async () => {
		const event = createEvent({});

		await expect(runHandle(event)).rejects.toThrow('D1 binding is not available');
		expect(mocks.createAuth).not.toHaveBeenCalled();
	});
});
