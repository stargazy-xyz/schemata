// 平文のまま残っている OAuth トークンをまとめて暗号化する一回限りの処理。scripts/encrypt-oauth-tokens.ts から
// 実行し、Worker は import しない。`node` が型を取り除くだけで読めるよう、import はパッケージだけにする。
import { betterAuth } from 'better-auth';
import { decryptOAuthToken, setTokenUtil } from 'better-auth/oauth2';

const TABLE = 'auth_account';
const COLUMNS = ['access_token', 'refresh_token', 'id_token'] as const;
// better-auth が暗号文とみなす 2 形式(hex、または `$ba$<version>$<hex>`)。これ以外は平文として読まれる。
const CIPHERTEXT = /^(\$ba\$\d+\$)?(?:[0-9a-f]{2})+$/i;

// `$ba$<version>$` の版。無ければ単一鍵の形式。
const keyFormat = (value: unknown) => /^\$ba\$\d+\$/.exec(String(value))?.[0] ?? '';

export type BackfillResult = {
	// 件数はトークン単位。
	plaintext: number;
	encrypted: number;
	updated: number;
	// 読み出しと書き込みの間に変わり、そのままにした件数。
	changed: number;
	// DB が書き込みを拒否した件数。
	failed: number;
	keyCheck: 'ok' | 'failed' | 'no-sample';
	// 適用を指定したが、鍵の照合で何も書かなかった。
	refused: boolean;
};

type TokenContext = Parameters<typeof setTokenUtil>[1];

// アプリと同じ暗号化関数に渡す context。BETTER_AUTH_SECRETS は better-auth が環境変数から読む。
async function tokenContext(env: Record<string, string | undefined>) {
	if (!env.BETTER_AUTH_SECRET && !env.BETTER_AUTH_SECRETS) {
		throw new Error('BETTER_AUTH_SECRET must be the value the deployed Worker uses');
	}
	const context = await betterAuth({
		secret: env.BETTER_AUTH_SECRET,
		baseURL: 'http://localhost',
		account: { encryptOAuthTokens: true }
	}).$context;
	// 型引数の違いだけなので合わせる。
	return context as unknown as TokenContext;
}

export async function backfillOAuthTokens(
	db: D1Database,
	env: Record<string, string | undefined>,
	{ apply = false, withoutKeyCheck = false, batchSize = 500 } = {}
): Promise<BackfillResult> {
	const context = await tokenContext(env);
	const columns = COLUMNS.join(', ');

	// 違う鍵で書くと読めなくなるので、先にアプリが書いた暗号文を復号できることを確かめる。
	const recent = await db
		.prepare(`SELECT ${columns} FROM ${TABLE} ORDER BY updated_at DESC LIMIT 500`)
		.all<Record<string, string | null>>();
	const samples = recent.results
		.flatMap((row) => Object.values(row))
		.filter((value): value is string => typeof value === 'string' && CIPHERTEXT.test(value));
	// BETTER_AUTH_SECRETS があると読む鍵と書く鍵が分かれる。書き込むのと同じ形式・版の暗号文が無ければ照合できない。
	const format = keyFormat(await setTokenUtil('probe', context));
	let keyCheck: BackfillResult['keyCheck'] = samples.some((value) => keyFormat(value) === format)
		? 'ok'
		: 'no-sample';
	for (const value of samples) {
		try {
			await decryptOAuthToken(value, context);
		} catch {
			keyCheck = 'failed';
			break;
		}
	}
	const refused =
		apply && (keyCheck === 'failed' || (keyCheck === 'no-sample' && !withoutKeyCheck));
	const result: BackfillResult = {
		plaintext: 0,
		encrypted: 0,
		updated: 0,
		changed: 0,
		failed: 0,
		keyCheck,
		refused
	};

	const select = db.prepare(
		`SELECT id, ${columns} FROM ${TABLE} WHERE id > ?1 ORDER BY id LIMIT ?2`
	);
	for (let after = ''; ;) {
		const { results } = await select.bind(after, batchSize).all<Record<string, string | null>>();
		if (results.length === 0) return result;
		for (const row of results) {
			after = row.id as string;
			const plaintext: { column: string; next: unknown }[] = [];
			for (const column of COLUMNS) {
				const value = row[column];
				if (!value) continue;
				if (CIPHERTEXT.test(value)) {
					result.encrypted++;
					continue;
				}
				result.plaintext++;
				if (apply && !refused) plaintext.push({ column, next: await setTokenUtil(value, context) });
			}
			if (plaintext.length === 0) continue;
			const set = plaintext.map(({ column }, index) => `${column} = ?${index + 1}`).join(', ');
			const id = plaintext.length + 1;
			const unchanged = COLUMNS.map((column, index) => `${column} IS ?${id + 1 + index}`).join(
				' AND '
			);
			try {
				// 行のどのトークンも読んだ値のままのときだけ書く。その間のサインインや更新を上書きしない。
				const { meta } = await db
					.prepare(`UPDATE ${TABLE} SET ${set} WHERE id = ?${id} AND ${unchanged}`)
					.bind(
						...plaintext.map(({ next }) => next),
						after,
						...COLUMNS.map((column) => row[column])
					)
					.run();
				if (meta.changes > 0) result.updated += plaintext.length;
				else result.changed += plaintext.length;
			} catch {
				// エラーの内容は値を含みうるので出さない。
				result.failed += plaintext.length;
			}
		}
	}
}
