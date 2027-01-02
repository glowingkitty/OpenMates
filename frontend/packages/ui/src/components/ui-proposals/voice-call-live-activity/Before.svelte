<!--
  Proposal "before": today's native call Live Activity (apple/OpenMatesWidget/NativeVoiceCallLiveActivityWidget.swift).
  Mate name, timer and a red Hang up pill; it only appears in the native interface, not in web mode.
-->
<script lang="ts">
	const mateName = 'Sophia';
</script>

<section class="review" aria-label="Current call Live Activity" data-testid="call-activity-before">
	<h2>Today (native interface only)</h2>
	<p class="note">Web mode, the default in TestFlight, shows no Live Activity during a call.</p>
	<section class="surface" aria-label="Lock Screen">
		<h3>Lock Screen</h3>
		<div class="lock-screen">
			<div class="copy"><span class="title">{mateName}</span><span class="timer">4:12</span></div>
			<span class="hangup-pill">Hang up</span>
		</div>
	</section>
	<section class="surface" aria-label="Compact Dynamic Island">
		<h3>Compact Island</h3>
		<div class="island compact"><span class="phone" aria-hidden="true"></span><span class="sensor"></span><span class="timer">4:12</span></div>
	</section>
	<section class="surface" aria-label="Expanded Dynamic Island">
		<h3>Expanded Island</h3>
		<div class="island expanded">
			<div class="row"><span>{mateName}</span><span class="timer">4:12</span></div>
			<span class="hangup-pill">Hang up</span>
		</div>
	</section>
</section>

<style>
	.review {
		--island-background: #09090a; /* Fixed iOS system surface */
		--island-text: #f5f5f7; /* Fixed system foreground on the Island */
		box-sizing: border-box; width: 100%; max-width: 420px; margin-inline: auto; padding: 14px 12px 20px;
		color: var(--color-font-primary); font-family: var(--font-primary, system-ui, sans-serif);
	}
	h2 { margin: 0 0 6px; font-size: 1.25rem; }
	h3 { margin: 0 0 5px; font-size: 0.75rem; font-weight: 600; color: var(--color-font-tertiary); }
	.note { margin: 0; font-size: 0.75rem; color: var(--color-font-tertiary); }
	.surface { margin-top: 14px; }
	.lock-screen { box-sizing: border-box; width: min(100%, 371px); display: flex; align-items: center; gap: 12px; padding: 12px 16px; border: 1px solid var(--color-grey-30); border-radius: 23px; background: var(--color-grey-0); }
	.copy { flex: 1; display: grid; gap: 4px; }
	.title { font-size: var(--font-size-p); font-weight: 500; }
	.timer { font-size: var(--font-size-small); font-variant-numeric: tabular-nums; }
	.hangup-pill { padding: 6px 12px; border-radius: 999px; background: var(--color-error); color: var(--color-font-button); font-size: var(--font-size-small); }
	.island { background: var(--island-background); color: var(--island-text); }
	.compact { width: 200px; height: 36.67px; display: flex; align-items: center; justify-content: space-between; padding-inline: 14px; border-radius: 999px; box-sizing: border-box; }
	.sensor { width: 72px; height: 18px; border-radius: 999px; background: color-mix(in srgb, var(--island-text) 6%, var(--island-background)); }
	.phone { width: 16px; height: 16px; background: var(--color-button-primary); mask: url('@openmates/ui/static/icons/audiocall.svg') center / contain no-repeat; }
	.expanded { box-sizing: border-box; width: min(100%, 371px); display: grid; justify-items: center; gap: 10px; padding: 14px 18px; border-radius: 29px; }
	.row { width: 100%; display: flex; justify-content: space-between; }
</style>
