/** Counted in UTF-16 code units, the same unit as the input's `maxlength` attribute. */
export const ORGANIZATION_NAME_MAX_LENGTH = 50;

// The name goes into the invitation mail subject, so line breaks, control characters, and every
// character that changes the display direction are refused.
const FORBIDDEN_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const IGNORED_IN_CONFIRMATION = /[\s\p{Cc}\p{Bidi_Control}]/gu;

/**
 * The message for a name that must not be saved, or null. It checks the trimmed name because that
 * is what gets saved.
 */
export function organizationNameError(name: string): string | null {
	const savedName = name.trim();
	if (savedName.length > ORGANIZATION_NAME_MAX_LENGTH) {
		return `組織名は${ORGANIZATION_NAME_MAX_LENGTH}文字以内で入力してください`;
	}
	if (FORBIDDEN_CHARACTER.test(savedName)) {
		return '組織名に改行、制御文字、表示方向を変える文字は使えません';
	}
	return null;
}

/**
 * Whether the typed text confirms the saved name. A name saved before the restrictions may hold
 * characters that cannot be typed into the field, so those and whitespace are ignored for it.
 */
export function matchesSavedOrganizationName(typed: string, savedName: string): boolean {
	if (!FORBIDDEN_CHARACTER.test(savedName)) return typed === savedName;
	const comparable = (name: string) => name.replace(IGNORED_IN_CONFIRMATION, '');
	return typed !== '' && comparable(typed) === comparable(savedName);
}
