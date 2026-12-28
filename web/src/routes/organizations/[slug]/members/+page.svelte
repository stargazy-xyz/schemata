<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { enhance } from '$app/forms';
	import {
		canManageMembers,
		canEditMemberRole,
		canRemoveMember,
		type MemberRole
	} from '#lib/members.js';
	import { matchesSavedOrganizationName } from '#lib/organization-name.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import {
		Table,
		TableBody,
		TableCell,
		TableHead,
		TableHeader,
		TableRow
	} from '#lib/components/ui/table/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { MailPlus, UserPlus, Users } from '@lucide/svelte';

	let { data, form } = $props();

	let showAddForm = $state(false);
	let newName = $state('');
	let newEmail = $state('');
	let newRole = $state<MemberRole>('member');
	let deleteConfirmation = $state('');

	const currentUserRole = $derived((data.currentUser?.role as MemberRole) ?? 'member');
	const isManager = $derived(canManageMembers(currentUserRole));

	function canEditRoleOf(member: { id: number; role: string }): boolean {
		return canEditMemberRole(currentUserRole, member.role as MemberRole, {
			targetIsRequester: member.id === data.currentUser?.id
		});
	}

	const canDelete = $derived(
		currentUserRole === 'owner' &&
			data.org !== null &&
			matchesSavedOrganizationName(deleteConfirmation, data.org.name)
	);

	function resetForm() {
		newName = '';
		newEmail = '';
		newRole = 'member';
		showAddForm = false;
	}

	function roleLabel(role: string): string {
		switch (role) {
			case 'owner':
				return m.members_role_owner();
			case 'admin':
				return m.members_role_admin();
			case 'member':
				return m.members_role_member();
			default:
				return role;
		}
	}
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
	<PageHeader
		title={m.members_title({ organization: data.org?.name ?? m.members_default_org() })}
		description={m.members_description()}
		breadcrumbs={[{ href: '/organizations', label: m.organizations_title() }]}
	>
		{#snippet actions()}
			{#if data.org && isManager}
				<Button href="/organizations/{data.org.slug}/invitations" variant="outline">
					<MailPlus aria-hidden="true" />{m.members_invite()}
				</Button>
			{/if}
			{#if data.org && isManager && !showAddForm}
				<Button type="button" data-testid="add-member-button" onclick={() => (showAddForm = true)}>
					<UserPlus aria-hidden="true" />{m.members_add()}
				</Button>
			{/if}
		{/snippet}
	</PageHeader>

	<div class="mt-8 space-y-6">
		{#if data.error}
			<Alert variant="destructive">
				<AlertDescription>{data.error}</AlertDescription>
			</Alert>
		{/if}

		{#if form?.error}
			<Alert variant="destructive">
				<AlertDescription>{form.error}</AlertDescription>
			</Alert>
		{/if}

		{#if form?.success}
			<Alert variant="success">
				<AlertDescription>{m.members_action_done()}</AlertDescription>
			</Alert>
		{/if}

		{#if data.org}
			{#if isManager && showAddForm}
				<Card data-testid="add-member-form">
					<CardHeader>
						<CardTitle class="text-base">{m.members_add()}</CardTitle>
					</CardHeader>
					<CardContent class="pt-0">
						<form
							method="POST"
							action="?/add"
							class="space-y-4"
							use:enhance={() => {
								return async ({ update }) => {
									await update();
									if (form?.success) resetForm();
								};
							}}
						>
							<div class="grid gap-4 sm:grid-cols-2">
								<div class="space-y-1.5">
									<Label for="name">
										{m.members_name_label()} <span class="text-destructive">*</span>
									</Label>
									<Input
										id="name"
										name="name"
										type="text"
										value={newName}
										oninput={(e) => (newName = (e.target as HTMLInputElement).value)}
										required
										placeholder={m.signup_name_placeholder()}
									/>
								</div>

								<div class="space-y-1.5">
									<Label for="email">
										{m.common_email_label()} <span class="text-destructive">*</span>
									</Label>
									<Input
										id="email"
										name="email"
										type="email"
										value={newEmail}
										oninput={(e) => (newEmail = (e.target as HTMLInputElement).value)}
										required
										placeholder={m.members_email_placeholder()}
									/>
								</div>
							</div>

							<div class="space-y-1.5">
								<Label for="role">{m.members_role_label()}</Label>
								<select
									id="role"
									name="role"
									bind:value={newRole}
									aria-describedby="role-help"
									class="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
								>
									<option value="member">{m.members_role_member()}</option>
									<option value="admin" disabled>{m.members_role_admin_pending()}</option>
									{#if currentUserRole === 'owner'}
										<option value="owner" disabled>{m.members_role_owner_pending()}</option>
									{/if}
								</select>
								<p id="role-help" class="text-xs text-muted-foreground">
									{m.members_role_help()}
								</p>
							</div>

							<div class="flex justify-end gap-2 border-t border-border pt-4">
								<Button type="button" variant="outline" onclick={() => (showAddForm = false)}>
									{m.common_cancel()}
								</Button>
								<Button type="submit">{m.members_add_submit()}</Button>
							</div>
						</form>
					</CardContent>
				</Card>
			{/if}

			{#if data.members.length === 0}
				<div
					class="flex flex-col items-center justify-center rounded-xl border border-dashed border-border px-6 py-16 text-center"
				>
					<span
						class="inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
					>
						<Users class="size-5" aria-hidden="true" />
					</span>
					<p class="mt-4 text-sm text-muted-foreground">{m.members_empty()}</p>
				</div>
			{:else}
				<Card class="overflow-hidden">
					<Table data-testid="members-table">
						<TableHeader>
							<TableRow>
								<TableHead class="px-5">{m.members_name_label()}</TableHead>
								<TableHead class="px-5">{m.common_email_label()}</TableHead>
								<TableHead class="px-5">{m.members_role_label()}</TableHead>
								{#if isManager}
									<TableHead class="px-5 text-right">{m.members_column_actions()}</TableHead>
								{/if}
							</TableRow>
						</TableHeader>
						<TableBody>
							{#each data.members as member (member.id)}
								<TableRow data-testid="member-row">
									<TableCell class="px-5 py-3 font-medium">
										{member.name}
										{#if member.id === data.currentUser?.id}
											<span class="ml-1 text-xs font-normal text-muted-foreground">
												{m.members_self()}
											</span>
										{/if}
									</TableCell>
									<TableCell class="px-5 py-3 text-muted-foreground">
										{member.email}
									</TableCell>
									<TableCell class="px-5 py-3">
										{#if isManager && canEditRoleOf(member)}
											<form
												method="POST"
												action="?/updateRole"
												use:enhance={({ formElement }) =>
													async ({ result, update }) => {
														await update({ reset: false });
														// A rejected change leaves the role as it was, so the select must show it again.
														if (result.type !== 'success') {
															const roleSelect = formElement.elements.namedItem('role');
															if (roleSelect instanceof HTMLSelectElement)
																roleSelect.value = member.role;
														}
													}}
												class="inline"
											>
												<input type="hidden" name="targetUserId" value={member.id} />
												<select
													name="role"
													aria-label={m.members_role_of({ name: member.name })}
													data-testid="role-select-{member.id}"
													value={member.role}
													onchange={(e) => e.currentTarget.form?.requestSubmit()}
													class="h-8 min-w-28 rounded-md border border-input bg-background pr-8 pl-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
												>
													<option value="member">{m.members_role_member()}</option>
													<option value="admin">{m.members_role_admin()}</option>
													{#if currentUserRole === 'owner'}
														<option value="owner">{m.members_role_owner()}</option>
													{/if}
												</select>
											</form>
										{:else}
											<Badge
												variant={member.role === 'owner'
													? 'default'
													: member.role === 'admin'
														? 'secondary'
														: 'outline'}
											>
												{roleLabel(member.role)}
											</Badge>
										{/if}
									</TableCell>
									{#if isManager}
										<TableCell class="px-5 py-3 text-right">
											{#if canRemoveMember(currentUserRole, member.role as MemberRole)}
												<form method="POST" action="?/remove" use:enhance class="inline">
													<input type="hidden" name="targetUserId" value={member.id} />
													<Button
														type="submit"
														variant="ghost"
														size="sm"
														data-testid="remove-member-{member.id}"
														class="text-destructive hover:bg-destructive/10 hover:text-destructive"
													>
														{m.members_remove()}
													</Button>
												</form>
											{/if}
										</TableCell>
									{/if}
								</TableRow>
							{/each}
						</TableBody>
					</Table>
				</Card>
			{/if}

			{#if currentUserRole === 'owner'}
				<Card class="border-destructive/30" data-testid="delete-organization">
					<CardHeader>
						<CardTitle class="text-base text-destructive">{m.members_delete_org_title()}</CardTitle>
						<CardDescription>
							{m.members_delete_org_warning()}
						</CardDescription>
					</CardHeader>
					<CardContent class="pt-0">
						<form method="POST" action="?/delete" class="flex flex-col gap-3">
							<div class="space-y-2">
								<Label for="delete-confirmation">
									{m.members_delete_org_confirm({ name: data.org.name })}
								</Label>
								<Input
									id="delete-confirmation"
									value={deleteConfirmation}
									oninput={(event) => (deleteConfirmation = event.currentTarget.value)}
									autocomplete="off"
									spellcheck={false}
								/>
							</div>
							<Button type="submit" variant="destructive" class="self-start" disabled={!canDelete}>
								{m.members_delete_org()}
							</Button>
						</form>
					</CardContent>
				</Card>
			{/if}
		{/if}
	</div>
</main>
