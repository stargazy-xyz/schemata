import { m } from '#lib/paraglide/messages.js';
interface EmailBinding {
	send(message: {
		from: string;
		to: string;
		subject: string;
		text: string;
		html: string;
	}): Promise<unknown>;
}

function isEmailBinding(value: unknown): value is EmailBinding {
	return (
		typeof value === 'object' &&
		value !== null &&
		'send' in value &&
		typeof value.send === 'function'
	);
}

function escapeHtml(value: string): string {
	const escaped: Record<string, string> = {
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
		"'": '&#39;'
	};
	return value.replace(/[&<>"']/g, (character) => escaped[character]);
}

/**
 * Notify an invitee by email. The link only opens the invitations page; accepting still requires
 * signing in with the invited, verified address, so the email carries no token.
 * Returns false instead of throwing so a delivery failure never undoes the invitation.
 */
export async function sendOrganizationInvitationEmail(
	environment: Record<string, unknown>,
	message: { to: string; organizationName: string }
): Promise<boolean> {
	const emailBinding = environment.EMAIL;
	const from = environment.AUTH_EMAIL_FROM;
	const baseUrl = environment.BETTER_AUTH_URL;
	if (!isEmailBinding(emailBinding) || typeof from !== 'string' || typeof baseUrl !== 'string') {
		return false;
	}

	let invitationsUrl: string;
	try {
		invitationsUrl = new URL('/invitations', baseUrl).toString();
	} catch {
		return false;
	}

	try {
		await emailBinding.send({
			from,
			to: message.to,
			subject: m.invitation_email_subject({ organization: message.organizationName }),
			text: m.invitation_email_text({
				organization: message.organizationName,
				url: invitationsUrl
			}),
			html: `<p>${m.invitation_email_html_intro({ organization: escapeHtml(message.organizationName) })}</p><p>${m.invitation_email_html_instruction()}</p><p><a href="${escapeHtml(invitationsUrl)}">${m.invitation_email_html_link()}</a></p>`
		});
		return true;
	} catch {
		return false;
	}
}
