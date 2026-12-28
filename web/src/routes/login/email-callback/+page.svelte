<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { authClient } from '#lib/auth-client.js';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import { CircleCheck } from '@lucide/svelte';

	let { data } = $props();
	let errorMessage = $state('');
	let loading = $state(false);

	const googleReady = $derived(
		data.providers.some((provider) => provider.id === 'google' && provider.ready)
	);
	const microsoftReady = $derived(
		data.providers.some((provider) => provider.id === 'microsoft' && provider.ready)
	);

	async function linkProvider(provider: 'google' | 'microsoft') {
		loading = true;
		errorMessage = '';
		try {
			const callbackURL = new URL('/login/email-callback', window.location.origin);
			callbackURL.searchParams.set('returnTo', data.returnTo);
			callbackURL.searchParams.set('linked', '1');
			const result = await authClient.linkSocial({
				provider,
				callbackURL: callbackURL.toString(),
				errorCallbackURL: '/login?error=link'
			});
			if (result.error) throw new Error('link_failed');
		} catch {
			errorMessage = m.callback_link_failed();
			loading = false;
		}
	}
</script>

<svelte:head>
	<title>{m.callback_page_title()}</title>
</svelte:head>

<AuthShell
	title={data.linked ? m.callback_title_linked() : m.callback_title_verified()}
	description={data.linked ? m.callback_description_linked() : m.callback_description_verified()}
>
	<Card>
		<CardContent class="space-y-4 p-6">
			<div class="flex justify-center">
				<span
					class="inline-flex size-10 items-center justify-center rounded-full bg-success/10 text-success"
				>
					<CircleCheck class="size-5" aria-hidden="true" />
				</span>
			</div>
			{#if errorMessage}
				<Alert variant="destructive"><AlertDescription>{errorMessage}</AlertDescription></Alert>
			{/if}
			{#if !data.linked && (googleReady || microsoftReady)}
				<p class="text-sm text-muted-foreground">
					{m.callback_link_hint()}
				</p>
				<div class="space-y-2">
					{#if googleReady}
						<Button
							class="w-full"
							variant="outline"
							disabled={loading}
							onclick={() => linkProvider('google')}
						>
							{m.callback_link_google()}
						</Button>
					{/if}
					{#if microsoftReady}
						<Button
							class="w-full"
							variant="outline"
							disabled={loading}
							onclick={() => linkProvider('microsoft')}
						>
							{m.callback_link_microsoft()}
						</Button>
					{/if}
				</div>
			{/if}
			<Button href={data.returnTo} class="w-full">
				{data.linked ? m.callback_continue() : m.callback_continue_app()}
			</Button>
		</CardContent>
	</Card>
</AuthShell>
