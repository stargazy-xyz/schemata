<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { slugFromName } from '#lib/slug.js';
	import { ORGANIZATION_NAME_MAX_LENGTH } from '#lib/organization-name.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import { ArrowLeft } from '@lucide/svelte';

	let { form } = $props();

	// Values echoed back by a failed submission without JavaScript seed the fields on reload.
	// With use:enhance the fields already hold what was submitted, so later results do not reset them.
	const initialName = untrack(() => (typeof form?.name === 'string' ? form.name : ''));
	const initialSlug = untrack(() => (typeof form?.slug === 'string' ? form.slug : ''));
	let nameInput = $state(initialName);
	let slugOverride = $state(initialSlug);
	let isSlugEdited = $state(initialSlug !== '');

	let slug = $derived(isSlugEdited ? slugOverride : slugFromName(nameInput));

	function onNameInput(event: Event & { currentTarget: HTMLInputElement }) {
		nameInput = event.currentTarget.value;
	}

	function onSlugInput(event: Event & { currentTarget: HTMLInputElement }) {
		isSlugEdited = true;
		slugOverride = event.currentTarget.value;
	}
</script>

<AuthShell title={m.signup_org_title()} description={m.signup_org_description()}>
	<ol aria-label={m.signup_steps()} class="mb-6 flex items-center justify-center gap-2 text-xs">
		<li class="flex items-center gap-2" aria-current="step">
			<span
				class="inline-flex size-6 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground"
			>
				1
			</span>
			<span class="font-medium text-foreground">
				{m.signup_step_organization()}
				<span class="sr-only">{m.signup_step_current()}</span>
			</span>
			<span aria-hidden="true" class="h-px w-8 bg-border"></span>
		</li>
		<li class="flex items-center gap-2">
			<span
				class="inline-flex size-6 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground"
			>
				2
			</span>
			<span class="text-muted-foreground">{m.signup_step_account()} </span>
		</li>
	</ol>

	<a
		href="/signup"
		class="mb-4 inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
	>
		<ArrowLeft class="size-3.5" aria-hidden="true" />{m.signup_back_type()}
	</a>

	<Card>
		<CardContent class="p-6">
			{#if form?.error}
				<Alert variant="destructive" class="mb-4">
					<AlertDescription>{form.error}</AlertDescription>
				</Alert>
			{/if}

			<form method="POST" use:enhance class="space-y-4">
				<div class="space-y-1.5">
					<Label for="name">
						{m.signup_org_name_label()} <span class="text-destructive">*</span>
					</Label>
					<Input
						id="name"
						name="name"
						type="text"
						value={nameInput}
						oninput={onNameInput}
						required
						maxlength={ORGANIZATION_NAME_MAX_LENGTH}
						placeholder={m.signup_org_name_placeholder()}
					/>
				</div>

				<div class="space-y-1.5">
					<Label for="slug">
						{m.signup_org_slug_label()} <span class="text-destructive">*</span>
					</Label>
					<Input
						id="slug"
						name="slug"
						type="text"
						value={slug}
						oninput={onSlugInput}
						required
						placeholder={m.signup_org_slug_placeholder()}
						class="font-mono"
						aria-describedby="slug-help"
					/>
					<p id="slug-help" class="text-xs text-muted-foreground">
						{m.signup_org_slug_hint()}
					</p>
				</div>

				<Button type="submit" class="mt-2 w-full">{m.signup_next()}</Button>
			</form>
		</CardContent>
	</Card>
</AuthShell>
