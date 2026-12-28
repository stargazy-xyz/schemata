import { describe, expect, it } from 'vitest';
import { getSafeReturnTo } from './return-to';

const ORIGIN = 'https://app.example.test';

describe('getSafeReturnTo', () => {
	it('keeps a path inside the application', () => {
		expect(getSafeReturnTo('/projects/1?tab=a#b', ORIGIN, '/')).toBe('/projects/1?tab=a#b');
	});

	it.each([null, '', 'projects', '//other.example.test', 'https://other.example.test/'])(
		'falls back for %s',
		(value) => {
			expect(getSafeReturnTo(value, ORIGIN, '/fallback')).toBe('/fallback');
		}
	);

	it('falls back when the normalized result would leave the application', () => {
		const result = getSafeReturnTo('/.//other.example.test', ORIGIN, '/fallback');

		expect(result).toBe('/fallback');
	});
});
