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
	import PageHeader from '#lib/components/PageHeader.svelte';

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

<main class="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
	<PageHeader
		title={m.organizations_new_title()}
		description={m.organizations_new_description()}
		breadcrumbs={[{ href: '/organizations', label: m.organizations_title() }]}
	/>

	<Card class="mt-8">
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

				<div class="flex justify-end gap-2 border-t border-border pt-4">
					<Button href="/organizations" variant="outline">{m.common_cancel()}</Button>
					<Button type="submit">{m.projects_create()}</Button>
				</div>
			</form>
		</CardContent>
	</Card>
</main>
