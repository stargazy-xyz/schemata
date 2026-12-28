<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import { ArrowLeft, Check } from '@lucide/svelte';

	let { data, form } = $props();

	let nameInput = $derived((form?.name as string | undefined) || data.sessionName || '');

	let isCorporate = $derived(data.userType === 'corporate');
</script>

<AuthShell title={m.signup_account_title()} description={m.signup_account_description()}>
	{#if isCorporate}
		<ol aria-label={m.signup_steps()} class="mb-6 flex items-center justify-center gap-2 text-xs">
			<li class="flex items-center gap-2">
				<span
					class="inline-flex size-6 items-center justify-center rounded-full bg-success text-xs font-medium text-background"
				>
					<Check class="size-3.5" aria-hidden="true" />
				</span>
				<span class="text-muted-foreground">
					{m.signup_step_organization()}
					<span class="sr-only">{m.signup_step_done()}</span>
				</span>
				<span aria-hidden="true" class="h-px w-8 bg-border"></span>
			</li>
			<li class="flex items-center gap-2" aria-current="step">
				<span
					class="inline-flex size-6 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground"
				>
					2
				</span>
				<span class="font-medium text-foreground">
					{m.signup_step_account()}
					<span class="sr-only">{m.signup_step_current()}</span>
				</span>
			</li>
		</ol>
	{/if}

	{#if isCorporate}
		<a
			href="/signup/organization"
			class="mb-4 inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<ArrowLeft class="size-3.5" aria-hidden="true" />{m.signup_back_organization()}
		</a>
	{:else}
		<a
			href="/signup"
			class="mb-4 inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<ArrowLeft class="size-3.5" aria-hidden="true" />{m.signup_back_type()}
		</a>
	{/if}

	<Card>
		<CardContent class="p-6">
			{#if form?.error}
				<Alert variant="destructive" class="mb-4">
					<AlertDescription>{form.error}</AlertDescription>
				</Alert>
			{/if}

			<form method="POST" use:enhance class="space-y-4">
				<input type="hidden" name="userType" value={data.userType} />

				<div class="space-y-1.5">
					<Label for="email">{m.common_email_label()}</Label>
					<Input
						id="email"
						type="email"
						value={data.sessionEmail}
						disabled
						class="bg-muted"
						aria-describedby="email-help"
					/>
					<p id="email-help" class="text-xs text-muted-foreground">
						{m.signup_email_verified_note()}
					</p>
				</div>

				<div class="space-y-1.5">
					<Label for="name">{m.signup_name_label()} <span class="text-destructive">*</span></Label>
					<Input
						id="name"
						name="name"
						type="text"
						value={nameInput}
						oninput={(e) => (nameInput = (e.target as HTMLInputElement).value)}
						required
						placeholder={m.signup_name_placeholder()}
					/>
				</div>

				<Button type="submit" class="mt-2 w-full">{m.signup_create_account()}</Button>
			</form>
		</CardContent>
	</Card>
</AuthShell>
