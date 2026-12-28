import { Parser } from '@dbml/core';

export interface ValidationResult {
	valid: boolean;
	error: string | null;
	position?: { line: number; column: number };
}

function firstDiagnostic(error: unknown): ValidationResult | undefined {
	if (!error || typeof error !== 'object' || !('diags' in error) || !Array.isArray(error.diags)) {
		return;
	}
	const diagnostic: unknown = error.diags[0];
	if (!diagnostic || typeof diagnostic !== 'object' || !('message' in diagnostic)) return;
	if (typeof diagnostic.message !== 'string' || !diagnostic.message) return;
	const result: ValidationResult = { valid: false, error: diagnostic.message };
	const location = 'location' in diagnostic && diagnostic.location;
	if (!location || typeof location !== 'object' || !('start' in location)) return result;
	const start = location.start;
	if (!start || typeof start !== 'object' || !('line' in start) || !('column' in start))
		return result;
	const { line, column } = start;
	if (
		typeof line === 'number' &&
		Number.isSafeInteger(line) &&
		line > 0 &&
		typeof column === 'number' &&
		Number.isSafeInteger(column) &&
		column > 0
	) {
		result.position = { line, column };
	}
	return result;
}

export function validateDbml(
	content: string,
	emptyContentError = 'DBMLの内容が空です'
): ValidationResult {
	if (!content.trim()) {
		return { valid: false, error: emptyContentError };
	}

	try {
		const parser = new Parser();
		parser.parse(content, 'dbmlv2');
		return { valid: true, error: null };
	} catch (error) {
		const diagnostic = firstDiagnostic(error);
		if (diagnostic) return diagnostic;
		const message = error instanceof Error ? error.message : 'Unknown parse error';
		return { valid: false, error: message };
	}
}
