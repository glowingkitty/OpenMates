/**
 * What may be added to a message, for the plus menu and the call's file button: the app's own
 * limit for one message (the same as in its current input, fileHandlers.ts) and no videos.
 */
const LIMIT_MB = 100;

/** Files the app can read, without pictures. */
export const FILE_TYPES =
	'.pdf,application/pdf,.docx,.xlsx,.csv,.tsv,.eml,.txt,.md,.mdx,.json,.jsonl,.xml,.yaml,.yml,.toml,.ini,.cfg,.conf,.log,.py,.js,.mjs,.cjs,.ts,.jsx,.tsx,.html,.css,.scss,.less,.sass,.svelte,.vue,.java,.cpp,.cc,.cxx,.c,.h,.hpp,.hh,.hxx,.rs,.go,.rb,.php,.swift,.kt,.kts,.cs,.scala,.r,.pl,.pm,.lua,.dart,.sh,.bash,.zsh,.fish,.ps1,.bat,.cmd,.sql';

/** Splits a choice into what fits and one line that names what does not. */
export function choose(files: File[], usedBytes = 0): { taken: File[]; refused: string | null } {
	let used = usedBytes;
	const taken: File[] = [];
	const refused: string[] = [];
	for (const f of files) {
		if (f.type.startsWith('video/')) {
			refused.push(`${f.name} was not added: videos cannot be sent`);
		} else if (used + f.size > LIMIT_MB * 1024 * 1024) {
			refused.push(`${f.name} was not added: a message holds up to ${LIMIT_MB} MB`);
		} else {
			used += f.size;
			taken.push(f);
		}
	}
	const rest = refused.length - 1;
	return { taken, refused: rest < 0 ? null : rest > 0 ? `${refused[0]} (and ${rest} more)` : refused[0] };
}
