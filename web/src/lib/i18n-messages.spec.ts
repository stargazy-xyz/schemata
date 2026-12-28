import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const LOCALES = ['ja', 'en', 'es'] as const;

function readMessages(locale: string): Record<string, string> {
	const parsed: unknown = JSON.parse(
		readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), 'utf8')
	);
	if (typeof parsed !== 'object' || parsed === null) throw new Error(`invalid ${locale}.json`);
	return Object.fromEntries(
		Object.entries(parsed).filter(
			(entry): entry is [string, string] => entry[0] !== '$schema' && typeof entry[1] === 'string'
		)
	);
}

function placeholders(message: string): string[] {
	return [...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

describe('messages', () => {
	const catalogs = Object.fromEntries(LOCALES.map((locale) => [locale, readMessages(locale)]));

	it.each(LOCALES)('%s has no empty message', (locale) => {
		for (const [key, value] of Object.entries(catalogs[locale])) {
			expect(value.trim(), key).not.toBe('');
		}
	});

	it.each(LOCALES.filter((locale) => locale !== 'ja'))('%s has the same keys as ja', (locale) => {
		expect(Object.keys(catalogs[locale]).sort()).toEqual(Object.keys(catalogs.ja).sort());
	});

	it.each(LOCALES.filter((locale) => locale !== 'ja'))(
		'%s uses the same placeholders as ja',
		(locale) => {
			for (const [key, value] of Object.entries(catalogs.ja)) {
				expect(placeholders(catalogs[locale][key] ?? ''), key).toEqual(placeholders(value));
			}
		}
	);
});
