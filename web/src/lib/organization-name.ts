/** Counted in UTF-16 code units, the same unit as the input's `maxlength` attribute. */
export const ORGANIZATION_NAME_MAX_LENGTH = 50;

// The name goes into the invitation mail subject, so line breaks and control characters are refused.
const LINE_BREAK_OR_CONTROL_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/**
 * The message for a name that must not be saved, or null. It checks the trimmed name because that
 * is what gets saved.
 */
export function organizationNameError(name: string): string | null {
	const savedName = name.trim();
	if (savedName.length > ORGANIZATION_NAME_MAX_LENGTH) {
		return `組織名は${ORGANIZATION_NAME_MAX_LENGTH}文字以内で入力してください`;
	}
	if (LINE_BREAK_OR_CONTROL_CHARACTER.test(savedName)) return '組織名に改行や制御文字は使えません';
	return null;
}
