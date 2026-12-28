import { resolve } from 'node:path';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { authAccount, authRateLimit, authSession, authUser } from '#lib/server/db/schema.js';
import { createAuth } from './auth';
import { applyLocalD1Migrations } from './db/local-d1-migrations';
import { backfillOAuthTokens } from './oauth-token-backfill';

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
				const refreshing = (init?.body as URLSearchParams | string | undefined)
					?.toString()
					.includes('grant_type=refresh_token');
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
			adapter.incrementOne({ model: 'verification', where: missing, increment: { createdAt: 1 } })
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

describe('保存済みトークンの一括暗号化', { timeout: 30_000 }, () => {
	const secrets = { BETTER_AUTH_SECRET: SECRET };
	const database = () => mocks.environment.DB as D1Database;
	const run = (options = {}, values: Parameters<typeof backfillOAuthTokens>[1] = secrets) =>
		backfillOAuthTokens(database(), values, options);
	const stored = async () =>
		(await database()
			.prepare(
				'SELECT access_token AS accessToken, refresh_token AS refreshToken, id_token AS idToken FROM auth_account ORDER BY rowid LIMIT 1'
			)
			.first<{ accessToken: string; refreshToken: string; idToken: string }>())!;
	const write = (column: string, value: string) =>
		database().prepare(`UPDATE auth_account SET ${column} = ?1`).bind(value).run();
	// サインインが書いた暗号文(accessToken)を鍵の照合用に残し、残り 2 列を平文にする。
	async function seed() {
		const auth = buildAuth();
		const { headers } = await signIn(auth);
		await write('refresh_token', 'plain-refresh');
		await write('id_token', 'header.payload.signature');
		return { auth, headers };
	}

	it('既定は件数を返すだけで書き込まない', async () => {
		await seed();
		const before = await stored();
		expect(await run()).toEqual({
			plaintext: 2,
			encrypted: 1,
			updated: 0,
			changed: 0,
			failed: 0,
			keyCheck: 'ok',
			refused: false
		});
		expect(await stored()).toEqual(before);
	});

	it('平文だけを暗号化してアプリから読め、再実行しても変わらず、トークンをログに出さない', async () => {
		const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
			vi.spyOn(console, level).mockImplementation(() => {})
		);
		const { auth, headers } = await seed();
		const { accessToken } = await stored();
		const { internalAdapter } = await auth.$context;
		const user = await database()
			.prepare('SELECT user_id AS userId FROM auth_account')
			.first<{ userId: string }>();
		await internalAdapter.createAccount({
			userId: user!.userId,
			providerId: 'other',
			accountId: 'other-subject',
			accessToken: 'plain-access'
		});
		expect(await run({ apply: true, batchSize: 1 })).toMatchObject({
			plaintext: 3,
			updated: 3,
			changed: 0,
			failed: 0
		});
		const after = await stored();
		expect(after.accessToken).toBe(accessToken);
		expect(await symmetricDecrypt({ key: SECRET, data: after.refreshToken })).toBe('plain-refresh');
		expect(await symmetricDecrypt({ key: SECRET, data: after.idToken })).toBe(
			'header.payload.signature'
		);
		const rows = await database()
			.prepare('SELECT id FROM auth_account ORDER BY rowid')
			.all<{ id: string }>();
		expect(
			await auth.api.getAccessToken({ body: { accountId: rows.results[0].id }, headers })
		).toMatchObject({
			idToken: 'header.payload.signature'
		});
		expect(await run({ apply: true })).toMatchObject({ plaintext: 0, encrypted: 4, updated: 0 });
		expect(await stored()).toEqual(after);
		const logged = JSON.stringify(logs.map((log) => log.mock.calls));
		for (const value of ['plain-refresh', 'plain-access', 'header.payload.signature', SECRET]) {
			expect(logged).not.toContain(value);
		}
	});

	it('読み出しの後に変わった値は上書きしない', async () => {
		await seed();
		const real = database();
		const racing = {
			prepare(sql: string) {
				if (!sql.startsWith('UPDATE')) return real.prepare(sql);
				return {
					bind: (...params: unknown[]) => ({
						run: async () => {
							// 書き換える列そのものではなく、同じ行の別の列が更新された場合。
							await write('access_token', 'rotated-access');
							return real
								.prepare(sql)
								.bind(...params)
								.run();
						}
					})
				};
			}
		} as unknown as D1Database;
		expect(await backfillOAuthTokens(racing, secrets, { apply: true })).toMatchObject({
			updated: 0,
			changed: 2
		});
		expect(await stored()).toMatchObject({
			refreshToken: 'plain-refresh',
			idToken: 'header.payload.signature'
		});
	});

	it('鍵が合わない、または照合できないときは書き込まない', async () => {
		await seed();
		const before = await stored();
		// 鍵の照合を省く指定は無い。
		const skip: object = { withoutKeyCheck: true };
		const wrong = { BETTER_AUTH_SECRET: 'w'.repeat(40) };
		expect(await run({ apply: true, ...skip }, wrong)).toMatchObject({
			keyCheck: 'failed',
			refused: true
		});
		expect(await stored()).toEqual(before);
		await write('access_token', 'plain-access');
		expect(await run({ apply: true })).toMatchObject({
			keyCheck: 'no-sample',
			refused: true,
			updated: 0
		});
		expect((await stored()).accessToken).toBe('plain-access');
		expect(await run({ apply: true, ...skip })).toMatchObject({
			keyCheck: 'no-sample',
			refused: true,
			updated: 0
		});
		// 一度サインインしてアプリが現行の鍵で書いた値があれば適用できる。
		await signIn(buildAuth());
		await write('id_token', 'header.payload.signature');
		expect(await run({ apply: true })).toMatchObject({ keyCheck: 'ok', refused: false, failed: 0 });
		expect((await stored()).idToken).not.toBe('header.payload.signature');
		await expect(run({}, {})).rejects.toThrow('BETTER_AUTH_SECRET');
	});

	it('BETTER_AUTH_SECRETS があるときは現行の鍵で暗号化する', async () => {
		await seed();
		vi.stubEnv('BETTER_AUTH_SECRETS', `2:${'n'.repeat(40)}`);
		try {
			// 旧形式の暗号文しか無い間は、現行の鍵が正しいか確かめられないので書かない。
			expect(await run({ apply: true })).toMatchObject({
				updated: 0,
				keyCheck: 'no-sample',
				refused: true
			});
			const current = { keys: new Map([[2, 'n'.repeat(40)]]), currentVersion: 2 };
			await write('access_token', await symmetricEncrypt({ key: current, data: 'access' }));
			expect(await run({ apply: true })).toMatchObject({ updated: 2, keyCheck: 'ok' });
			expect((await stored()).idToken).toMatch(/^\$ba\$2\$/);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
