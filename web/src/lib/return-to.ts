export function getSafeReturnTo(returnTo: string | null, origin: string, fallback: string): string {
	if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) {
		return fallback;
	}
	try {
		const resolved = new URL(returnTo, origin);
		if (resolved.origin !== origin) return fallback;
		// 正規化でパスが「//」始まりになると別ホストへの参照として解釈されるため、解決後も確認する。
		if (resolved.pathname.startsWith('//')) return fallback;
		return `${resolved.pathname}${resolved.search}${resolved.hash}`;
	} catch {
		return fallback;
	}
}
