// frontend/packages/ui/src/utils/projectFamily.ts
// spec: specifications/features/projects#projects.presentation.colour-family
// figma-visual-proof: not-required. This file returns a word; nothing on screen changes with it.
// The one place that says which colour family a Project has. The word is stored encrypted with the
// Project (`encrypted_color`); a Project without one takes the family nearest to the gradient of its
// category, so that nothing changes for Projects from before. The colours themselves belong to the view.

export const PROJECT_FAMILIES = ["blue", "berry", "green", "amber", "violet", "teal", "orange", "slate"] as const;
export type ProjectFamily = (typeof PROJECT_FAMILIES)[number];

const FAMILY_OF_CATEGORY: Readonly<Record<string, ProjectFamily>> = {
  software_development: "blue", electrical_engineering: "blue", legal_law: "blue", history: "blue",
  business_development: "teal", movies_tv: "teal",
  finance: "green",
  medical_health: "berry", general_knowledge: "berry",
  marketing_sales: "amber", life_coach_psychology: "amber",
  maker_prototyping: "orange", science: "orange", cooking_food: "orange", activism: "orange",
  design: "slate",
};

/** The stored family; any other stored text (none, "default", a # colour) means the one of the category. */
export function projectFamily(project: { color?: string | null; category?: string | null }): ProjectFamily {
  return PROJECT_FAMILIES.find((family) => family === project.color) ?? FAMILY_OF_CATEGORY[project.category ?? ""] ?? "blue";
}
