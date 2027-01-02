<!--
  ProfilePicture: the round picture of the signed-in person (drawing `.av`, settings.css). Used by
  the profile button top right and by Settings.
  Real data only: the account's own picture through the app's profile image service, which sends
  the sign-in and keeps the picture in memory. Without a picture the first letter of the username
  stands there, and without a username a person sign. Size comes from the parent: `--av-size`.
-->
<script lang="ts">
	import { getApiUrl } from '@openmates/ui/src/config/api';
	import { getProfileImageBlobUrl } from '@openmates/ui/src/services/profileImageService';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';

	const userId = $derived($userProfile.user_id);
	const stored = $derived($userProfile.profile_image_url);
	const letter = $derived([...($userProfile.username ?? '').trim()][0]?.toUpperCase() ?? '');
	let picture = $state<string | null>(null);

	$effect(() => {
		picture = null;
		if (!userId) return;
		// An answer for an account or picture that is no longer the current one is dropped.
		let current = true;
		getProfileImageBlobUrl(stored, getApiUrl(), userId).then(
			(url) => {
				if (current) picture = url;
			},
			(error) => console.error('[timeline] The profile picture could not be loaded:', error)
		);
		return () => {
			current = false;
		};
	});
</script>

<span class="av" aria-hidden="true" data-testid="tl-profile-picture" data-has-picture={picture !== null}>
	{#if picture}
		<img src={picture} alt="" onerror={() => (picture = null)} />
	{:else if letter}
		{letter}
	{:else}
		<svg viewBox="0 0 24 24" width="55%" height="55%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<circle cx="12" cy="8.5" r="4" /><path d="M4.500 20a7.500 7.500 0 0115 0" />
		</svg>
	{/if}
</span>

<style>
	.av {
		width: var(--av-size, 44px);
		height: var(--av-size, 44px);
		border-radius: 50%;
		flex: none;
		display: grid;
		place-items: center;
		overflow: hidden;
		background: linear-gradient(135deg, #4867cd, #8fb0ff);
		color: white;
		font: 600 calc(var(--av-size, 44px) * 0.41) 'Lexend Deca', sans-serif;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
</style>
