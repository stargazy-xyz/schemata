<script lang="ts">
	import ProjectEditor from './ProjectEditor.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

{#key data.project.id}
	<ProjectEditor
		project={data.project}
		access={data.access}
		shares={data.shares}
		shareError={form && 'shareError' in form ? form.shareError : null}
	/>
{/key}
