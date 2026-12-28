// 平文のまま残っている OAuth トークン(access / refresh / ID token)を暗号化する一回限りのスクリプト。
// 既定は件数を表示するだけで、書き込むのは --apply を付けたときだけ。暗号化済みの値は変えないので再実行できる。
//
// 手順(web/ で実行する):
//   1. ID トークンを暗号化・復号する Worker を先にデプロイする。古い Worker は暗号文の ID トークンを読めず、
//      平文も書き続ける。適用後は、この版より前の Worker へ戻さない。
//   2. デプロイ先で Google / Apple などの OAuth サインインを 1 回行う(メール・パスワードではトークンが保存されない)。
//      アプリが現行の鍵・形式・版で書いた暗号文ができ、--apply の鍵の照合に使う。
//   3. 復元点を控える: pnpm exec wrangler d1 time-travel info DB --config wrangler.production.jsonc
//   4. デプロイ先と同じ鍵を環境変数で渡す(コマンドラインやリポジトリのファイルに書かない)。
//        IFS= read -rs BETTER_AUTH_SECRET && export BETTER_AUTH_SECRET
//      Worker に BETTER_AUTH_SECRETS を設定している場合はそれも同じように渡し、していなければ unset BETTER_AUTH_SECRETS。
//   5. node scripts/encrypt-oauth-tokens.ts --remote --config wrangler.production.jsonc            # 件数の確認(keyCheck が ok であること)
//   6. node scripts/encrypt-oauth-tokens.ts --remote --config wrangler.production.jsonc --apply    # 書き込み
//   7. 5 をもう一度実行して plaintext が 0 になったことを確かめる。
//      failed は DB が書き込みを拒否した件数で、その行は平文のまま残る(次のサインインで書き直される)。
//      changed は実行中に行が変わった件数で、もう一度適用する。
//   8. unset BETTER_AUTH_SECRET BETTER_AUTH_SECRETS
// Time Travel の保持期間内の復元点や取得済みの export には平文が残る。適用前の時点へ復元したら再実行し、
// 不要な export は削除する。
//
// --apply は、直近の暗号文をすべて復号でき、書き込むのと同じ形式・版の暗号文があるときだけ書き込む。照合を省く方法は
// ない。keyCheck が no-sample なら 2 のサインインを行い、failed なら渡した鍵がデプロイ先と同じかを確かめる。
// ローカルの D1 で試すときは --remote の代わりに --local(保存先を変えるなら --persist-to <dir>)。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getPlatformProxy, unstable_readConfig } from 'wrangler';

import { backfillOAuthTokens } from '../src/lib/server/oauth-token-backfill.ts';

const { values: args } = parseArgs({
	options: {
		local: { type: 'boolean' },
		remote: { type: 'boolean' },
		env: { type: 'string' },
		config: { type: 'string', default: 'wrangler.jsonc' },
		'persist-to': { type: 'string' },
		apply: { type: 'boolean' }
	}
});
if (args.local === args.remote) {
	console.error('specify exactly one of --local or --remote');
	process.exit(1);
}

const configPath = resolve(args.config);
const config = unstable_readConfig({ config: configPath, env: args.env });
const database = config.d1_databases.find((entry) => entry.binding === 'DB');
if (!database) {
	console.error('the D1 binding DB is not configured for this environment');
	process.exit(1);
}

// D1 の binding だけを持つ設定を一時ファイルに作る。値は bind で渡り、コマンドラインや SQL の文面に出ない。
const directory = mkdtempSync(join(tmpdir(), 'oauth-token-backfill-'));
const temporaryConfig = join(directory, 'wrangler.json');
writeFileSync(
	temporaryConfig,
	JSON.stringify({
		name: 'oauth-token-backfill',
		compatibility_date: config.compatibility_date,
		d1_databases: [
			{
				binding: 'DB',
				database_name: database.database_name,
				database_id: database.database_id,
				remote: Boolean(args.remote)
			}
		]
	})
);

let dispose: (() => Promise<void>) | undefined;
try {
	console.log(
		`${args.apply ? 'APPLY' : 'DRY RUN'} on ${args.remote ? 'remote' : 'local'} D1 ${database.database_name}`
	);
	const platform = await getPlatformProxy<{ DB: D1Database }>({
		configPath: temporaryConfig,
		remoteBindings: Boolean(args.remote),
		persist: args.remote
			? false
			: {
					path: join(
						resolve(args['persist-to'] ?? join(dirname(configPath), '.wrangler/state')),
						'v3'
					)
				}
	});
	dispose = platform.dispose;
	const result = await backfillOAuthTokens(platform.env.DB, process.env, { apply: args.apply });
	console.log(result);
	if (result.refused) console.error(`nothing was written: key check ${result.keyCheck}`);
	if (result.refused || result.failed > 0) process.exitCode = 1;
} catch (error) {
	// エラーの文面は行の値を含みうるので、鍵の未指定以外は種類だけを出す。
	const known = error instanceof Error && error.message.startsWith('BETTER_AUTH_SECRET');
	console.error(
		'failed:',
		known ? error.message : error instanceof Error ? error.name : typeof error
	);
	process.exitCode = 1;
} finally {
	await dispose?.();
	rmSync(directory, { recursive: true, force: true });
}
