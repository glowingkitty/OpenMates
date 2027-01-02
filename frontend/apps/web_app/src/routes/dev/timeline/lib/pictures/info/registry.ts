/**
 * All templates of the answer pictures. A new one is only its own files in `templates/`:
 * `<name>.ts` (data, colours, filling), `<Name>.svelte` (drawing) and `<name>.examples.ts`.
 */
import type { Template } from './template';

const files = import.meta.glob<{ default: Template }>(['./templates/*.ts', '!./templates/*.*.ts'], { eager: true });

export const TEMPLATES: readonly Template[] = Object.values(files).map((file) => file.default);

const byName = new Map(TEMPLATES.map((template) => [template.name, template]));
export const templateOf = (name: string): Template | undefined => byName.get(name);
