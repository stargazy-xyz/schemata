<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card } from '#lib/components/ui/card/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { Building2, Plus, Users } from '@lucide/svelte';
	import { memberRoleLabel } from '#lib/members.js';

	let { data } = $props();
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
	<PageHeader title={m.organizations_title()} description={m.organizations_description()}>
		{#snippet actions()}
			<Button href="/organizations/new">
				<Plus aria-hidden="true" />{m.organizations_create()}
			</Button>
		{/snippet}
	</PageHeader>

	<div class="mt-8 space-y-6">
		{#if data.pendingInvitationCount > 0}
			<Alert>
				<AlertDescription>
					{m.organizations_pending_invitations({ count: data.pendingInvitationCount })}
					<a href="/invitations" class="font-medium underline underline-offset-4">
						{m.organizations_review_invitations()}
					</a>
				</AlertDescription>
			</Alert>
		{/if}
		{#if data.organizations.length === 0}
			<div
				class="flex flex-col items-center justify-center rounded-xl border border-dashed border-border px-6 py-16 text-center"
			>
				<span
					class="inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
				>
					<Building2 class="size-5" aria-hidden="true" />
				</span>
				<h2 class="mt-4 text-sm font-semibold">{m.organizations_empty_title()}</h2>
				<p class="mt-1 text-sm text-muted-foreground">
					{m.organizations_empty_description()}
				</p>
				<Button class="mt-5" href="/organizations/new">
					<Plus aria-hidden="true" />{m.organizations_create_first()}
				</Button>
			</div>
		{:else}
			<Card class="overflow-hidden">
				<ul class="divide-y divide-border">
					{#each data.organizations as org (org.id)}
						<li class="flex items-center gap-3 px-4 py-3 sm:px-5">
							<span
								class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
							>
								<Building2 class="size-4" aria-hidden="true" />
							</span>
							<div class="min-w-0 flex-1">
								<p class="truncate font-medium">{org.name}</p>
								<p class="truncate font-mono text-xs text-muted-foreground">
									{org.slug} ・ {memberRoleLabel(org.role)}
								</p>
							</div>
							<Button href="/organizations/{org.slug}/members" variant="outline" size="sm">
								<Users aria-hidden="true" />{m.organizations_manage_members()}
							</Button>
						</li>
					{/each}
				</ul>
			</Card>
		{/if}
	</div>
</main>
