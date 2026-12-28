import { m } from '#lib/paraglide/messages.js';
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
		return m.organizations_name_too_long({ max: ORGANIZATION_NAME_MAX_LENGTH });
	}
	if (FORBIDDEN_CHARACTER.test(savedName)) {
		return m.organizations_name_forbidden_chars();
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
