// better-auth の `account.encryptOAuthTokens` は access / refresh token だけが対象で、account.idToken
// (IdP の利用者識別子・メールアドレス・氏名を含む JWT)は平文のまま読み書きする。databaseHooks は読み出しに
// 介入できないので、DB アダプタで書き込み時に暗号化し、読み出し時に復号する。鍵と方式は better-auth 自身の
// もの(BETTER_AUTH_SECRET / BETTER_AUTH_SECRETS)。平文で保存されている行はそのまま読める。
import type { BetterAuthPlugin } from 'better-auth';
import { decryptOAuthToken, setTokenUtil } from 'better-auth/oauth2';

type AuthContext = Parameters<NonNullable<BetterAuthPlugin['init']>>[0];
type Adapter = AuthContext['adapter'];
type Row = Record<string, unknown>;

export function encryptedIdToken(): BetterAuthPlugin {
	return {
		id: 'encrypted-id-token',
		init(context) {
			encryptAdapter(context.adapter, context);
		}
	};
}

const wrapped = new WeakSet<object>();

// internalAdapter もスキーマ検査の登録もアダプタのオブジェクトを指すので、作り直さずにメソッドを差し替える。
function encryptAdapter(adapter: Adapter, context: AuthContext) {
	// 同じアダプタを二重に包むと二重に暗号化するので 1 回だけにする。
	if (wrapped.has(adapter)) return;
	wrapped.add(adapter);
	const inner = { ...adapter };

	const encrypt = async <T>(model: string, data: T): Promise<T> => {
		// incrementOne の set は省略できる。
		const idToken = (data as Row | undefined)?.idToken;
		if (model !== 'account' || typeof idToken !== 'string') return data;
		return { ...data, idToken: await setTokenUtil(idToken, context) };
	};

	const decryptAccount = async (account: Row): Promise<Row> => {
		if (typeof account.idToken !== 'string') return account;
		try {
			// 暗号文らしくない値(平文の JWT)はそのまま返る。
			return { ...account, idToken: await decryptOAuthToken(account.idToken, context) };
		} catch (error) {
			// 鍵を差し替えた行でサインインを含む読み出し全体を失敗させない。次のサインインで書き直す。
			console.error(
				'failed to decrypt account.idToken',
				error instanceof Error ? error.name : typeof error
			);
			return { ...account, idToken: null };
		}
	};

	// result は account の行か、account を join した別モデルの行。
	const decrypt = async <T>(model: string, result: T): Promise<T> => {
		if (!result) return result;
		if (model === 'account') return (await decryptAccount(result as Row)) as T;
		const joined = (result as Row).account as Row | Row[] | null | undefined;
		if (!joined) return result;
		const account = Array.isArray(joined)
			? await Promise.all(joined.map(decryptAccount))
			: await decryptAccount(joined);
		return { ...result, account };
	};

	const encrypted: Omit<
		Adapter,
		'id' | 'count' | 'delete' | 'deleteMany' | 'createSchema' | 'options'
	> = {
		create: async (args) =>
			decrypt(
				args.model,
				await inner.create({ ...args, data: await encrypt(args.model, args.data) })
			),
		update: async (args) =>
			decrypt(
				args.model,
				await inner.update({ ...args, update: await encrypt(args.model, args.update) })
			),
		updateMany: async (args) =>
			inner.updateMany({ ...args, update: await encrypt(args.model, args.update) }),
		incrementOne: async (args) =>
			decrypt(
				args.model,
				await inner.incrementOne({ ...args, set: await encrypt(args.model, args.set) })
			),
		consumeOne: async (args) => decrypt(args.model, await inner.consumeOne(args)),
		findOne: async (args) => decrypt(args.model, await inner.findOne(args)),
		findMany: async <T>(args: Parameters<Adapter['findMany']>[0]) =>
			Promise.all((await inner.findMany<T>(args)).map((row) => decrypt(args.model, row))),
		transaction: (callback) =>
			inner.transaction((trx) => {
				// D1 はトランザクションが無く trx は adapter 自身。別のアダプタを渡す構成でも素通しにしない。
				encryptAdapter(trx as Adapter, context);
				return callback(trx);
			})
	};
	Object.assign(adapter, encrypted);
}
