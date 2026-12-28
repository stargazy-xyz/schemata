<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { enhance } from '$app/forms';
	import { formatJapanDate, memberRoleLabel } from '#lib/members.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import {
		Table,
		TableBody,
		TableCell,
		TableHead,
		TableHeader,
		TableRow
	} from '#lib/components/ui/table/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { MailPlus } from '@lucide/svelte';

	let { data, form } = $props();
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
	<PageHeader
		title={m.invitations_org_title({ organization: data.org.name })}
		description={m.invitations_org_description()}
		breadcrumbs={[
			{ href: '/organizations', label: m.organizations_title() },
			{ href: `/organizations/${data.org.slug}/members`, label: m.organizations_manage_members() }
		]}
	/>

	<div class="mt-8 space-y-6">
		{#if form?.error}
			<Alert variant="destructive">
				<AlertDescription>{form.error}</AlertDescription>
			</Alert>
		{:else if form?.result === 'created'}
			<Alert variant="success">
				<AlertDescription>
					{form.emailSent ? m.invitations_org_sent() : m.invitations_org_created_no_email()}
				</AlertDescription>
			</Alert>
		{:else if form?.result === 'revoked'}
			<Alert variant="success">
				<AlertDescription>{m.invitations_org_revoked()}</AlertDescription>
			</Alert>
		{/if}

		<Card>
			<CardHeader>
				<CardTitle class="text-base">{m.invitations_org_send_title()}</CardTitle>
			</CardHeader>
			<CardContent class="pt-0">
				<form method="POST" action="?/create" use:enhance class="space-y-4">
					<div class="grid gap-4 sm:grid-cols-2">
						<div class="space-y-1.5">
							<Label for="invitation-email">
								{m.common_email_label()} <span class="text-destructive">*</span>
							</Label>
							<Input
								id="invitation-email"
								name="email"
								type="email"
								required
								placeholder={m.members_email_placeholder()}
							/>
						</div>
						<div class="space-y-1.5">
							<Label for="invitation-role">{m.members_role_label()}</Label>
							<select
								id="invitation-role"
								name="role"
								class="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
							>
								<option value="member">{m.members_role_member()}</option>
								{#if data.canInviteAdmin}
									<option value="admin">{m.members_role_admin()}</option>
								{/if}
							</select>
						</div>
					</div>
					<div class="flex justify-end border-t border-border pt-4">
						<Button type="submit"><MailPlus aria-hidden="true" />{m.invitations_org_send()}</Button>
					</div>
				</form>
			</CardContent>
		</Card>

		{#if data.invitations.length === 0}
			<p class="text-sm text-muted-foreground">{m.invitations_org_empty()}</p>
		{:else}
			<Card class="overflow-hidden">
				<Table data-testid="invitations-table">
					<TableHeader>
						<TableRow>
							<TableHead class="px-5">{m.common_email_label()}</TableHead>
							<TableHead class="px-5">{m.members_role_label()}</TableHead>
							<TableHead class="px-5">{m.invitations_org_column_inviter()}</TableHead>
							<TableHead class="px-5">{m.invitations_org_column_expires()}</TableHead>
							<TableHead class="px-5 text-right">{m.members_column_actions()}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{#each data.invitations as invitation (invitation.id)}
							<TableRow>
								<TableCell class="px-5 py-3">{invitation.email}</TableCell>
								<TableCell class="px-5 py-3">
									{memberRoleLabel(invitation.role)}
									{#if !invitation.acceptable}
										<Badge variant="outline" class="ml-1">
											{m.invitations_org_not_acceptable()}
										</Badge>
									{/if}
								</TableCell>
								<TableCell class="px-5 py-3 text-muted-foreground">
									{invitation.invitedByName}
								</TableCell>
								<TableCell class="px-5 py-3 text-muted-foreground">
									{formatJapanDate(invitation.expiresAt)}
								</TableCell>
								<TableCell class="px-5 py-3 text-right">
									<form method="POST" action="?/revoke" use:enhance class="inline">
										<input type="hidden" name="invitationId" value={invitation.id} />
										<Button
											type="submit"
											variant="outline"
											size="sm"
											aria-label={m.invitations_org_revoke_label({ email: invitation.email })}
										>
											{m.invitations_org_revoke()}
										</Button>
									</form>
								</TableCell>
							</TableRow>
						{/each}
					</TableBody>
				</Table>
			</Card>
		{/if}
	</div>
</main>
