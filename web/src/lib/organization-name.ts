/** Counted in UTF-16 code units, the same unit as the input's `maxlength` attribute. */
export const ORGANIZATION_NAME_MAX_LENGTH = 50;

export const ORGANIZATION_NAME_TOO_LONG_ERROR = `組織名は${ORGANIZATION_NAME_MAX_LENGTH}文字以内で入力してください`;

/** Surrounding spaces are not counted because the name is saved trimmed. */
export function isOrganizationNameTooLong(name: string): boolean {
	return name.trim().length > ORGANIZATION_NAME_MAX_LENGTH;
}
