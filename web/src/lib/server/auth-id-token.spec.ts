import { resolve } from 'node:path';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { authAccount, authRateLimit, authSession, authUser } from '#lib/server/db/schema.js';
import { createAuth } from './auth';
import { applyLocalD1Migrations } from './db/local-d1-migrations';

const mocks = vi.hoisted(() => ({ environment: {} as Record<string, unknown> }));

vi.mock('#lib/server/runtime-environment.js', () => ({
	getRuntimeEnvironment: () => mocks.environment,
	getDatabaseBinding: () => mocks.environment.DB
}));

const EMAIL = 'taro@example.test';
const SECRET = 'test-only-secret-with-more-than-thirty-two-characters';
const CLIENT_ID = 'test-google-client';
const ORIGIN = 'http://localhost:5173';
type Auth = ReturnType<typeof createAuth>;

let db: DbClient;
let dispose: (() => Promise<void>) | undefined;
let issuedIdToken = '';

beforeAll(async () => {
	const platform = await getPlatformProxy<{ DB: D1Database }>({
		configPath: resolve(process.cwd(), 'wrangler.jsonc'),
		persist: false,
		remoteBindings: false
	});
	dispose = platform.dispose;
	db = createDb(platform.env.DB);
	await applyLocalD1Migrations(platform.env.DB);
	Object.assign(mocks.environment, {
		DB: platform.env.DB,
		BETTER_AUTH_URL: ORIGIN,
		BETTER_AUTH_SECRET: SECRET,
		GOOGLE_CLIENT_ID: CLIENT_ID,
		GOOGLE_CLIENT_SECRET: 'test-google-secret'
	});
});

afterAll(async () => {
	await dispose?.();
});

const b64url = (value: string | ArrayBuffer) =>
	Buffer.from(value as ArrayBuffer).toString('base64url');

let keys: CryptoKeyPair;
let jwk: JsonWebKey;

beforeAll(async () => {
	keys = (await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256'
		},
		true,
		['sign', 'verify']
	)) as CryptoKeyPair;
	jwk = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as JsonWebKey;
});

async function signGoogleToken(clientId: string) {
	const now = Math.floor(Date.now() / 1000);
	const body = [
		{ alg: 'RS256', kid: 'test-key', typ: 'JWT' },
		{
			iss: 'https://accounts.google.com',
			aud: clientId,
			sub: 'google-subject',
			email: EMAIL,
			email_verified: true,
			name: 'Taro',
			iat: now,
			exp: now + 300,
			jti: crypto.randomUUID()
		}
	]
		.map((part) => b64url(new TextEncoder().encode(JSON.stringify(part)).buffer as ArrayBuffer))
		.join('.');
	const signature = await crypto.subtle.sign(
		'RSASSA-PKCS1-v1_5',
		keys.privateKey,
		new TextEncoder().encode(body)
	);
	return `${body}.${b64url(signature)}`;
}

beforeEach(async () => {
	for (const table of [authRateLimit, authSession, authAccount, authUser]) await db.delete(table);
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : input.toString());
			if (url.pathname === '/oauth2/v3/certs') {
				return Response.json({ keys: [{ ...jwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] });
			}
			if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
				const refreshing = String(init?.body).includes('grant_type=refresh_token');
				return Response.json({
					access_token: refreshing ? 'refreshed-access' : 'access',
					token_type: 'Bearer',
					expires_in: 3600,
					scope: 'openid email profile',
					...(refreshing ? {} : { id_token: issuedIdToken })
				});
			}
			throw new Error(`unexpected request: ${url.hostname}`);
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function row() {
	const rows = await db.select().from(authAccount);
	expect(rows).toHaveLength(1);
	return rows[0];
}
const storedIdToken = async () => (await row()).idToken;
const accountRowId = async () => (await row()).id;
const setRow = (values: { idToken: string }) => db.update(authAccount).set(values);

const cookiePairs = (response: Response) =>
	response.headers.getSetCookie().map((value) => value.split(';')[0]);

const buildAuth = () => createAuth({ locals: { db } } as never);

// Web のリダイレクトと同じ経路(sign-in/social → callback)でサインインする。
async function signIn(auth: Auth) {
	issuedIdToken = await signGoogleToken(CLIENT_ID);
	await db.delete(authRateLimit);
	// 未確認のメールのままだと 2 回目のサインインが拒否されるため、確認済みにしておく。
	await db.update(authUser).set({ emailVerified: true });
	const start = await auth.handler(
		new Request(`${ORIGIN}/api/auth/sign-in/social`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ provider: 'google', callbackURL: '/projects', disableRedirect: true })
		})
	);
	expect(start.status).toBe(200);
	const { url } = (await start.json()) as { url: string };
	const callback = new URL('/api/auth/callback/google', ORIGIN);
	callback.searchParams.set('code', 'test-code');
	callback.searchParams.set('state', new URL(url).searchParams.get('state') ?? '');
	const response = await auth.handler(
		new Request(callback, { headers: { origin: ORIGIN, cookie: cookiePairs(start).join('; ') } })
	);
	const cookie = cookiePairs(response).find((v) => v.includes('session_token='));
	expect(cookie).toBeDefined();
	return { token: issuedIdToken, headers: new Headers({ cookie: cookie as string }) };
}

async function decryptStored() {
	const stored = await storedIdToken();
	expect(stored).toMatch(/^[0-9a-f]+$/);
	return symmetricDecrypt({ key: SECRET, data: stored as string });
}

async function read(auth: Auth, headers: Headers) {
	return auth.api.getAccessToken({ body: { accountId: await accountRowId() }, headers });
}

describe('account.idToken の暗号化保存', { timeout: 30_000 }, () => {
	it('暗号文で保存し、get-access-token と account-info は平文を使う', async () => {
		const auth = buildAuth();
		const { token, headers } = await signIn(auth);
		expect(await decryptStored()).toBe(token);
		expect(await read(auth, headers)).toMatchObject({ idToken: token });
		const info = await auth.api.accountInfo({
			query: { accountId: await accountRowId() },
			headers
		});
		expect(info).toMatchObject({ user: { email: EMAIL } });
	});

	it('平文で保存済みの行は読め、次のサインインで暗号化する', async () => {
		const auth = buildAuth();
		const { headers } = await signIn(auth);
		await setRow({ idToken: 'header.payload.signature' });
		expect(await read(auth, headers)).toMatchObject({ idToken: 'header.payload.signature' });
		const { token } = await signIn(auth);
		expect(await decryptStored()).toBe(token);
	});

	it('アクセストークンの更新で書き戻すときも暗号文のまま', async () => {
		const auth = buildAuth();
		const { token, headers } = await signIn(auth);
		const { internalAdapter } = await auth.$context;
		await internalAdapter.updateAccount(await accountRowId(), {
			refreshToken: await symmetricEncrypt({ key: SECRET, data: 'refresh' }),
			accessTokenExpiresAt: new Date(Date.now() - 1000)
		});
		expect(await read(auth, headers)).toMatchObject({
			accessToken: 'refreshed-access',
			idToken: token
		});
		expect(await decryptStored()).toBe(token);
	});

	it('join での読み出し、updateMany、transaction も同じ扱いにする', async () => {
		const auth = buildAuth();
		const { token } = await signIn(auth);
		const { adapter, internalAdapter } = await auth.$context;
		const found = await internalAdapter.findUserByEmail(EMAIL, { includeAccounts: true });
		expect(found?.accounts[0].idToken).toBe(token);
		const where = [{ field: 'id', value: await accountRowId() }];
		await adapter.updateMany({ model: 'account', where, update: { idToken: 'a.b.c' } });
		expect(await decryptStored()).toBe('a.b.c');
		await adapter.transaction(async (trx) => {
			await trx.update({ model: 'account', where, update: { idToken: 'd.e.f' } });
			expect(await trx.findOne<{ idToken: string }>({ model: 'account', where })).toMatchObject({
				idToken: 'd.e.f'
			});
		});
		expect(await decryptStored()).toBe('d.e.f');
		// account 以外で set を省いた incrementOne も通る。
		const missing = [{ field: 'id', value: 'missing' }];
		await expect(
			adapter.incrementOne({ model: 'verification', where: missing, increment: {} })
		).resolves.toBeNull();
	});

	it('復号できない値は無いものとして扱い、サインインで書き直す', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const auth = buildAuth();
		const { headers } = await signIn(auth);
		await setRow({ idToken: 'ab'.repeat(40) });
		expect((await read(auth, headers)).idToken).toBeUndefined();
		expect(error).toHaveBeenCalled();
		const { token } = await signIn(auth);
		expect(await decryptStored()).toBe(token);
	});
});
