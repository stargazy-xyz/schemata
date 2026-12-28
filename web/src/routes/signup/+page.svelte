<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { goto } from '$app/navigation';
	import { authClient } from '#lib/auth-client.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import { Building2, ChevronRight, User } from '@lucide/svelte';
	let { data } = $props();
	let sending = $state(false);
	let emailSent = $state(false);
	let sendError = $state('');

	function selectPersonal() {
		goto('/signup/account?userType=personal');
	}

	function selectCorporate() {
		goto('/signup/organization');
	}

	async function sendVerificationLink() {
		if (!data.userEmail || sending) return;
		sending = true;
		sendError = '';
		try {
			const callbackURL = new URL('/login/email-callback', window.location.origin);
			callbackURL.searchParams.set('returnTo', '/signup');
			const result = await authClient.signIn.magicLink({
				email: data.userEmail,
				callbackURL: callbackURL.toString(),
				errorCallbackURL: '/login?error=magic-link'
			});
			if (result.error) throw new Error('send_failed');
			emailSent = true;
		} catch {
			sendError = m.signup_send_failed();
		} finally {
			sending = false;
		}
	}
</script>

<AuthShell
	title={m.signup_title()}
	description={m.signup_description()}
	wide={Boolean(data.emailVerified && !data.requiresMagicLink)}
>
	{#if !data.emailVerified}
		<Alert variant="warning" class="p-4 text-center">
			<AlertDescription>
				<p>
					{data.error ?? m.signup_verify_first()}
				</p>
				{#if emailSent}
					<p class="mt-3">{m.signup_link_sent()}</p>
				{:else if data.emailProviderReady}
					<Button class="mt-4" type="button" disabled={sending} onclick={sendVerificationLink}>
						{sending ? m.signup_sending() : m.signup_send_link()}
					</Button>
				{:else}
					<p class="mt-3">
						{m.signup_email_unavailable()}
					</p>
				{/if}
				{#if sendError}<p class="mt-3 text-destructive">{sendError}</p>{/if}
			</AlertDescription>
		</Alert>
	{:else if data.requiresMagicLink}
		<Alert variant="warning" class="p-4 text-center">
			<AlertDescription>
				{m.signup_existing_member_before()}
				<a
					class="rounded-sm font-semibold underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					href="/login?returnTo=/signup"
				>
					{m.signup_existing_member_link()}
				</a>
				{m.signup_existing_member_after()}
			</AlertDescription>
		</Alert>
	{:else}
		<div class="grid gap-3 sm:grid-cols-2">
			<button
				type="button"
				onclick={selectPersonal}
				class="group flex flex-col rounded-xl border border-border bg-card p-5 text-left shadow-xs transition hover:border-primary/50 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
			>
				<span
					class="mb-4 inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
				>
					<User class="size-5" aria-hidden="true" />
				</span>
				<span class="flex items-center justify-between gap-2 font-medium">
					{m.signup_personal()}
					<ChevronRight
						class="size-4 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-foreground"
						aria-hidden="true"
					/>
				</span>
				<span class="mt-1 text-sm text-muted-foreground">
					{m.signup_personal_description()}
				</span>
			</button>

			<button
				type="button"
				onclick={selectCorporate}
				class="group flex flex-col rounded-xl border border-border bg-card p-5 text-left shadow-xs transition hover:border-primary/50 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
			>
				<span
					class="mb-4 inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
				>
					<Building2 class="size-5" aria-hidden="true" />
				</span>
				<span class="flex items-center justify-between gap-2 font-medium">
					{m.signup_corporate()}
					<ChevronRight
						class="size-4 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-foreground"
						aria-hidden="true"
					/>
				</span>
				<span class="mt-1 text-sm text-muted-foreground">
					{m.signup_corporate_description()}
				</span>
			</button>
		</div>
	{/if}
</AuthShell>
